// A stand-in for `magpie tui-helper` (internal/tuihelper) in front of a fake
// agy: it speaks the helper's JSON lines, records what it was asked to start
// and the turn's folder as agy would find it (FAKE_TUI_RECORD), runs the
// folder's PreToolUse hook on a run_command call as agy would, attaches a
// paste of image and video paths as agy 1.5.19 does (FAKE_TUI_NO_MEDIA: takes it for
// text), sends nothing for an empty prompt as agy 1.5.29 does, and answers a typed message in agy's transcript the way agy 1.5
// writes it, recording the message and what was attached
// (FAKE_TUI_RECORD.turn). With FAKE_TUI_STREAM (the answer's pieces, a JSON
// array), it commits the reply to the conversation's store piece by piece
// as agy 1.5.20 does, status 8 while it comes and 3 once whole, before the
// transcript has it. Given tools first ({"tools"}), it names a tool server
// ({"mcp"}), records the HOME agy would run in and its mcp_config.json, and
// says the tools were listed; with FAKE_TUI_CALL (a call's name and
// arguments, JSON) the model writes a line and calls that tool, and the
// turn waits for its result (FAKE_TUI_RECORD.result) before it answers.
// FAKE_TUI_SPIN_MS: the model wrote its last piece and agy keeps drawing
// (its spinner) that long before it answers, as it does while it writes a
// large tool call or thinks long (plugins#2611): the screen moves, the
// store doesn't grow.
// Each start is added to FAKE_TUI_RECORD.starts (its pid and when), and the
// turn names the pid that answered it. Started with --conversation <id>, it
// carries that conversation on, as agy does: its message and answer are
// added to the transcript and the store after what they hold. Its log names
// its workspace as it starts, and says it has its experiments after
// FAKE_TUI_EXPERIMENTS_MS (never with FAKE_TUI_NO_EXPERIMENTS). That log is
// the --log-file it was given, else FAKE_TUI_LOG_NAME, the name agy makes
// from the second it starts in (plugins#3249), else one of its own; the turn
// records whether its message came after them. A message sent while a call
// waits is taken into the turn when the start's settings say Send
// Immediately (queuedMessages), as agy 1.5 does: its text and what was
// attached are added to FAKE_TUI_RECORD.steer, and the model reads it after
// the call's result; otherwise it is held (FAKE_TUI_RECORD.queued), as
// agy's default, Queue, holds it until the turn ends. FAKE_TUI_NO_SEND:
// agy takes it but draws nothing that says so.
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const READY = "? for shortcuts"
const BUSY = "esc to cancel"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n")
// a conversation's store, opened as agy 1.5 opens it (mode=rw or mode=ro,
// &_busy_timeout=5000): a store the plugin is reading at that moment is
// waited for, not a crash
const openStore = (file, opts = { create: true }) => {
  const { Database } = require("bun:sqlite")
  const db = new Database(file, opts)
  db.run("PRAGMA busy_timeout = 5000")
  return db
}
let typed = ""
let start = null
// a prompt of agy's own it waits at (trust, approval, question): the keys
// go to it, as agy's do
let dialog = null
let experiments = false
let activeConversation = null
// agy left out the conversation it was started with
let forgot = false
const media = []
// the messages sent into the turn while a call waits (steer)
const steered = []
// what the start's settings make of a message sent while agy is busy
const sendsImmediately = () => {
  const args = start?.args ?? []
  try { return JSON.parse(args[args.indexOf("--settings") + 1]).queuedMessages === "send-immediately" } catch { return false }
}

// mediaOf is the files a paste names, when it names nothing else: one path
// a line or quoted, each an image or a video that is there
function mediaOf(paste) {
  const lines = paste.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/^'(.*)'$|^"(.*)"$/, (_, a, b) => a ?? b))
  if (!lines.length || !lines.every((f) => path.isAbsolute(f) && /\.(png|jpe?g|gif|webp|bmp|tiff?|svg|mp4|mov|webm|avi)$/i.test(f) && fs.existsSync(f))) return null
  return lines
}

// list is a prompt's choices as agy draws them, the highlighted one marked
function list(options, at, numbered = true) {
  return options.map((o, i) => `${i === at ? ">" : " "} ${numbered ? `${i + 1}. ` : ""}${o}`).join("\n")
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

function hookDecision(dir, name = "run_command") {
  let hooks
  try { hooks = JSON.parse(fs.readFileSync(path.join(dir, ".agents", "hooks.json"), "utf8")) } catch { return null }
  const decisions = []
  for (const set of Object.values(hooks)) {
    for (const entry of set.PreToolUse ?? []) {
      for (const h of entry.hooks ?? []) {
        const r = spawnSync("sh", ["-c", h.command], { cwd: dir, input: JSON.stringify({ hookEventName: "PreToolUse", toolCall: { name, args: { CommandLine: "ls" } } }), encoding: "utf8" })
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
// agy 1.5.20's: 20.1 the text, 20.3 the thinking
const utf8 = (s) => [...new TextEncoder().encode(s)]
// and, as the model writes a call's arguments, a field of 20 that grows
// with them while the text and thinking stay as they are
const payload = (status, text, thinking = "", args = "") => Uint8Array.from([...varint(8), ...varint(15), ...varint(32), ...varint(status), ...field(20, [...field(1, utf8(text)), ...(thinking ? field(3, utf8(thinking)) : []), ...(args ? field(7, utf8(args)) : [])])])
// a model call's token counts, as agy writes them to gen_metadata.data
// (field 1.4: 2 input, 3 output, 4 cache write, 5 cache read, 9 thinking)
const usageRow = ({ input = 0, output = 0, write = 0, read = 0, thinking = 0 }) => Uint8Array.from(field(1, field(4, [...varint(16), ...varint(input), ...varint(24), ...varint(output), ...varint(32), ...varint(write), ...varint(40), ...varint(read), ...varint(72), ...varint(thinking)])))
const genTable = (db) => db.run("CREATE TABLE IF NOT EXISTS gen_metadata (idx integer PRIMARY KEY, data blob)")

let tools = null
let waiting = null
// agy's log, once it started
let logFile = null
// agy cleared its eligibility block (FAKE_TUI_INELIGIBLE_CLEARS_MS)
let cleared = false
const rl = readline.createInterface({ input: process.stdin })
// held stopped ({"pause": true}), as magpie's tui-helper holds agy: the
// next line of any other kind lets it run first. FAKE_TUI_RECORD.paused
// says each change, "pause" or "run"
let paused = false
const pausedSays = (what) => { if (process.env.FAKE_TUI_RECORD) fs.appendFileSync(`${process.env.FAKE_TUI_RECORD}.paused`, what + "\n") }
rl.on("line", (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  // FAKE_TUI_KEYS: what is typed outside a paste, which agy takes as keys: a
  // paste ends at its first end (FAKE_TUI_RECORD.keys)
  if (process.env.FAKE_TUI_KEYS && typeof m.write === "string") {
    const keys = m.write.replace(/\x1b\[200~[\s\S]*?\x1b\[201~/g, "")
    if (keys) fs.appendFileSync(`${process.env.FAKE_TUI_RECORD}.keys`, JSON.stringify(keys) + "\n")
  }
  if (m.pause) {
    if (!paused) { paused = true; pausedSays("pause"); out({ paused: true }) }
    return
  }
  if (paused) { paused = false; pausedSays("run"); out({ paused: false }) }
  if (m.tools) {
    if (process.env.FAKE_TUI_NO_TOOLS) {
      out({ error: 'the first line is {"start": {"path": …}}' })
      process.exit(1)
    }
    tools = m.tools
    out({ mcp: { command: "/fake/magpie", args: ["mcp-helper", "/fake/callback", "/fake/tools.json", "/fake/listed"] } })
  } else if (m.result) {
    if (process.env.FAKE_TUI_AFTER_CALL_DROP) return out({ error: `result: no call ${JSON.stringify(m.result.id)} is waiting` })
    if (!waiting?.ids.delete(m.result.id)) return out({ error: `result: no call ${JSON.stringify(m.result.id)} is waiting` })
    fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.result`, JSON.stringify(m.result))
    waiting.results.push(m.result)
    // agy 1.5.23 runs a step's calls one at a time: the next goes out once
    // the one before has its result
    if (waiting.serial?.length) {
      const next = waiting.serial.shift()
      setTimeout(() => out({ call: next }), 30)
      return
    }
    if (waiting.ids.size) return
    const w = waiting
    waiting = null
    w.go()
  } else if (m.start) {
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
      hooks: read(path.join(".agents", "hooks.json")),
      hook: hookDecision(dir),
      home: process.env.HOME,
      tools,
      mcpConfig: tools ? JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".gemini", "config", "mcp_config.json"), "utf8")) : null,
      hookMcp: tools ? hookDecision(dir, "mcp_tools_read") : null,
    }))
    fs.appendFileSync(`${process.env.FAKE_TUI_RECORD}.starts`, JSON.stringify({ pid: process.pid, at: Date.now(), args: m.start.args }) + "\n")
    const logs = path.join(process.env.HOME, ".gemini", "antigravity-cli", "log")
    const own = m.start.args.indexOf("--log-file")
    logFile = own >= 0 ? m.start.args[own + 1] : path.join(logs, process.env.FAKE_TUI_LOG_NAME || `cli-fake-${process.pid}.log`)
    fs.mkdirSync(logs, { recursive: true })
    // agy opens its log afresh, whatever another agy wrote there
    if (own >= 0 || process.env.FAKE_TUI_LOG_NAME) fs.writeFileSync(logFile, "")
    fs.appendFileSync(logFile, `I Creating CLI server backend: product=antigravity workspaceDirs=[${dir}]\n`)
    // FAKE_TUI_LOG: more of agy's log, as it writes it while starting (its
    // renewal of the sign-in, plugins#2305)
    if (process.env.FAKE_TUI_LOG) fs.appendFileSync(logFile, process.env.FAKE_TUI_LOG.replace(/\n?$/, "\n"))
    // FAKE_TUI_LOG_LATER: what it logs 2 s after that (the model it settles
    // on once it has the account's models, plugins#2926)
    if (process.env.FAKE_TUI_LOG_LATER) setTimeout(() => fs.appendFileSync(logFile, process.env.FAKE_TUI_LOG_LATER.replace(/\n?$/, "\n")), 2_000)
    const fetched = () => { fs.appendFileSync(logFile, "I Experiments refreshed after login\n"); experiments = true }
    const after = Number(process.env.FAKE_TUI_EXPERIMENTS_MS) || 0
    if (!process.env.FAKE_TUI_NO_EXPERIMENTS) after ? setTimeout(fetched, after) : fetched()
    // what agy's log says of a conversation it is started with: one laid
    // out as agy's own store (a trajectory_meta) is taken only at
    // user_version 1, as agy 1.5.20 to 1.5.23 do, and none is with
    // FAKE_TUI_FORGETS; it is then left out, and the turn's conversation
    // is one of its own
    const given = m.start.args.includes("--conversation") ? m.start.args[m.start.args.indexOf("--conversation") + 1] : null
    if (given) {
      const ac = path.join(process.env.HOME, ".gemini", "antigravity-cli")
      const file = path.join(ac, "conversations", `${given}.db`)
      let takes = !process.env.FAKE_TUI_FORGETS && given !== process.env.FAKE_TUI_FORGETS_ID
      if (takes && fs.existsSync(file)) {
        const { Database, constants } = require("bun:sqlite")
        const noSidecars = !fs.existsSync(`${file}-wal`) && !fs.existsSync(`${file}-shm`)
        const db = noSidecars
          ? new Database(`${pathToFileURL(path.resolve(file)).href}?immutable=1`, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI)
          : openStore(file, { readonly: true })
        const seeded = db.query("SELECT name FROM sqlite_master WHERE name = 'trajectory_meta'").get()
        if (seeded && db.query("PRAGMA user_version").get().user_version !== 1) takes = false
        db.close()
      }
      fs.mkdirSync(path.join(ac, "log"), { recursive: true })
      fs.appendFileSync(logFile, takes ? `I Resuming conversation ${given}\n` : `W Conversation ${given} not found, ignoring --conversation flag\n`)
      if (!takes) forgot = true
    }
    out({ started: true })
    if (tools) out({ listed: true })
    // FAKE_TUI_TRUST: agy asks whether to trust the folder, as agy 1.5.23
    // draws it for one its settings don't trust, and waits there
    if (process.env.FAKE_TUI_TRUST) {
      dialog = {
        options: ["Yes, I trust this folder", "No, exit"],
        at: 0,
        draw: (d) => `Accessing workspace:\n${dir}\nDo you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n${list(d.options, d.at, false)}\n  ↑/↓ Navigate · enter Confirm`,
        enter: (d) => {
          fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.trust`, d.options[d.at])
          if (d.at) {
            out({ exit: { code: 0 } })
            process.exit(0)
          }
          dialog = null
          out({ screen: `agy\n────\n>\n────\n  ${READY}` })
        },
      }
      out({ screen: dialog.draw(dialog) })
      return
    }
    // FAKE_TUI_STARTUP_MODAL: a startup announcement modal (mayne_wong on X:
    // "Auto is now the default agent mode") drawn over the prompt, hiding
    // READY until Esc closes it; FAKE_TUI_STARTUP_MODAL_DROP ignores the
    // first N Esc presses before dismissing.
    if (process.env.FAKE_TUI_STARTUP_MODAL) {
      let drop = Number(process.env.FAKE_TUI_STARTUP_MODAL_DROP) || 0
      let escs = 0
      dialog = {
        options: [],
        at: 0,
        draw: () => `agy\n\n${process.env.FAKE_TUI_STARTUP_MODAL}\n  esc dismiss`,
        enter: () => {},
        esc: () => {
          escs++
          fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.modal_esc`, String(escs))
          if (drop > 0) {
            drop--
            out({ screen: dialog.draw(dialog) })
            return
          }
          dialog = null
          out({ screen: `agy\n────\n>\n────\n  ${READY}` })
        },
      }
      out({ screen: dialog.draw(dialog) })
      return
    }
    // FAKE_TUI_INELIGIBLE: Google's eligibility check refused the account
    // as agy started, and agy 1.5.29 draws the variable's text (its
    // "⚠ Eligibility Check" block) above its prompt; with
    // FAKE_TUI_INELIGIBLE_LATE only once a message is typed
    if (process.env.FAKE_TUI_INELIGIBLE && !process.env.FAKE_TUI_INELIGIBLE_LATE) {
      // FAKE_TUI_INELIGIBLE_NO_PROMPT: the block alone, agy never at its
      // prompt; with FAKE_TUI_INELIGIBLE_EXIT_MS agy exits that long after
      if (process.env.FAKE_TUI_INELIGIBLE_NO_PROMPT) {
        out({ screen: `agy\n\n${process.env.FAKE_TUI_INELIGIBLE}\n` })
        const exit = Number(process.env.FAKE_TUI_INELIGIBLE_EXIT_MS)
        if (exit > 0) setTimeout(() => { out({ exit: { code: 1 } }); process.exit(1) }, exit)
        return
      }
      out({ screen: `agy\n\n${process.env.FAKE_TUI_INELIGIBLE}\n\n────\n>\n────\n  ${READY}` })
      // FAKE_TUI_INELIGIBLE_CLEARS_MS: agy 1.5.30 for an account it serves
      // (slideslide, plugins#2483) draws the block briefly, then clears it
      // and goes on to its prompt with the model named, and a message
      // typed then is a turn as any other
      const clears = Number(process.env.FAKE_TUI_INELIGIBLE_CLEARS_MS)
      if (clears > 0) {
        setTimeout(() => {
          cleared = true
          out({ screen: `agy\n────\n>\n────\n  ${READY}                                   Gemini 4 Neon (High)` })
        }, clears)
      }
      return
    }
    // FAKE_TUI_BOOT_NOTICE: what agy 1.6.1 draws above its prompt as it
    // starts, its notice for a --model it doesn't know ("  ⎿  model X is
    // not recognized … Using "Y" instead."), and goes on to its prompt; a
    // message typed then is answered (by the other model) as any other
    if (process.env.FAKE_TUI_BOOT_NOTICE) {
      out({ screen: `agy\n${process.env.FAKE_TUI_BOOT_NOTICE}\n────\n>\n────\n  ${READY}` })
      return
    }
    out({ screen: `agy\n────\n>\n────\n  ${READY}` })
  } else if (typeof m.write === "string" && dialog) {
    // agy's own prompt takes the keys: arrows move, enter picks; a
    // question's write-in takes a paste first
    const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(m.write)?.[1]
    if (m.write === "\x1b[B") dialog.at = Math.min(dialog.options.length - 1, dialog.at + 1)
    else if (m.write === "\x1b[A") dialog.at = Math.max(0, dialog.at - 1)
    else if (m.write === "\x1b" && dialog.esc) return dialog.esc(dialog)
    else if (paste != null && dialog.writing) dialog.written = (dialog.written ?? "") + paste
    else if (m.write === "\r") return dialog.enter(dialog)
    out({ screen: dialog.draw(dialog) })
  } else if (typeof m.write === "string") {
    if (m.write !== "\r") {
      const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(m.write)?.[1]
      // agy 1.5.24 folds a paste of more than 20 lines into a placeholder,
      // which is text: paths in it attach nothing (#2002)
      const folded = paste != null && paste.split("\n").length > 20
      const files = paste != null && !folded && !process.env.FAKE_TUI_NO_MEDIA ? mediaOf(paste) : null
      if (files) {
        for (const f of files) media.push({ name: path.basename(f), base64: fs.readFileSync(f).toString("base64") })
        out({ screen: `agy\n  ▸ 📎 ${media.length} media attached  (ctrl+o to expand)\n────\n>\n────\n  ${waiting ? BUSY : READY}` })
        return
      }
      typed += m.write
      if (waiting) out({ screen: `agy\n${media.length ? `  ▸ 📎 ${media.length} media attached  (ctrl+o to expand)\n` : ""}────\n> ${typed.replace(/\x1b\[20[01]~/g, "")}\n────\n  ${BUSY}` })
      else if (folded) out({ screen: `agy\n────\n> [Pasted text #1 +${paste.split("\n").length} lines]\n────\n  ${READY}` })
      else if (paste != null) out({ screen: `agy\n────\n> ${typed.replace(/\x1b\[20[01]~/g, "")}\n────\n  ${READY}` })
      return
    }
    // pastes in a row are one message, as agy types them
    const prompt = typed.replace(/\x1b\[20[01]~/g, "")
    typed = ""
    // agy 1.5.29 sends nothing for an empty prompt, files attached or not
    if (!prompt.trim()) {
      out({ screen: `agy\n${media.length ? `  ▸ 📎 ${media.length} media attached  (ctrl+o to expand)\n` : ""}────\n>\n────\n  ${waiting ? BUSY : READY}` })
      return
    }
    if (waiting) {
      // a message while the call waits: into the turn, or held
      const attachments = media.splice(0)
      const into = sendsImmediately()
      fs.appendFileSync(`${process.env.FAKE_TUI_RECORD}.${into ? "steer" : "queued"}`, JSON.stringify({ prompt, media: attachments, pid: process.pid }) + "\n")
      if (into) steered.push({ prompt, attachments })
      const shown = into ? (process.env.FAKE_TUI_NO_SEND ? "" : "\n  ⎿  Sending to agent...") : ""
      const queued = (into && steered.length ? steered.map((m) => m.prompt) : [prompt]).map((p) => `▸ ${p.split("\n")[0]}`).join("\n")
      out({ screen: `agy\n${queued}${shown}\n  Press up to edit queued messages\n────\n>\n────\n  ${BUSY}` })
      return
    }
    // FAKE_TUI_INELIGIBLE: the message is taken to no turn, as agy 1.5.29
    // takes it: its block drawn again under the message, agy back at its
    // prompt, nothing in its transcript (FAKE_TUI_RECORD.typed records it)
    if (process.env.FAKE_TUI_INELIGIBLE && !cleared) {
      fs.appendFileSync(`${process.env.FAKE_TUI_RECORD}.typed`, JSON.stringify({ prompt, pid: process.pid }) + "\n")
      setTimeout(() => out({ screen: `> ${prompt}\n\n${process.env.FAKE_TUI_INELIGIBLE}\n────\n>\n────\n  ${READY}` }), 300)
      return
    }
    const args = start?.args ?? []
    const carried = activeConversation ?? (!forgot && args.includes("--conversation") ? args[args.indexOf("--conversation") + 1] : null)
    const attachments = media.splice(0)
    fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.turn`, JSON.stringify({ prompt, media: attachments, pid: process.pid, conversation: carried, experiments }))
    out({ screen: `> ${prompt}\n  ${BUSY}` })
    // FAKE_TUI_TURN_LOG: what agy logs once the message is typed, before
    // it answers (agy 1.6.1 settles its model when it has the account's
    // models, which can be after its prompt is drawn)
    if (process.env.FAKE_TUI_TURN_LOG) fs.appendFileSync(logFile, process.env.FAKE_TUI_TURN_LOG.replace(/\n?$/, "\n"))
    // FAKE_TUI_ASK: agy asks to approve one of its own tools, as agy 1.5.23
    // draws it when a call gets no decision, and waits there, answering nothing
    const ac = path.join(process.env.HOME, ".gemini", "antigravity-cli")
    // a conversation of its own, as agy's are (a UUID each), or the one it
    // was started with
    const conversation = carried ?? `fake-conversation-${process.pid}`
    activeConversation = conversation
    const logs = path.join(ac, "brain", conversation, ".system_generated", "logs")
    fs.mkdirSync(logs, { recursive: true })
    // what a carried conversation has already: its transcript, and its
    // store's steps and calls, which this turn's go after
    const transcript = path.join(logs, "transcript_full.jsonl")
    const prior = carried && fs.existsSync(transcript) ? fs.readFileSync(transcript, "utf8") : ""
    const writeTranscript = (rows) => fs.writeFileSync(transcript, prior + rows.map((r) => JSON.stringify(r)).join("\n") + "\n")
    let off = 0
    let genOff = 0
    const dbFile = path.join(ac, "conversations", `${conversation}.db`)
    // a new conversation's store names the folder agy runs in, as every
    // real agy's does; FAKE_TUI_NO_WORKSPACE_METADATA leaves it out
    if (!carried && !process.env.FAKE_TUI_NO_WORKSPACE_METADATA) {
      fs.mkdirSync(path.dirname(dbFile), { recursive: true })
      const db = openStore(dbFile)
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
      db.run("CREATE TABLE IF NOT EXISTS trajectory_metadata_blob (id text PRIMARY KEY, data blob)")
      db.run("INSERT OR REPLACE INTO trajectory_metadata_blob VALUES ('main', ?)", [Uint8Array.from(field(7, utf8(pathToFileURL(start.dir).href)))])
      db.close()
    }
    // FAKE_TUI_CRASH: agy exits partway through a turn after writing its
    // conversation store (with its workspace) and brain folder, before writing
    // a transcript look() could match, to test forgetOwned cleanup.
    if (process.env.FAKE_TUI_CRASH) {
      fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.crashed`, JSON.stringify({ conversation, pid: process.pid }))
      setTimeout(() => {
        out({ exit: { code: 1 } })
        process.exit(1)
      }, 100)
      return
    }
    if (carried && fs.existsSync(dbFile)) {
      const db = openStore(dbFile)
      off = (db.query("SELECT max(idx) AS n FROM steps").get()?.n ?? -1) + 1
      try { genOff = (db.query("SELECT max(idx) AS n FROM gen_metadata").get()?.n ?? -1) + 1 } catch {}
      db.close()
    }
    const asked = { type: "USER_INPUT", content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>${attachments.length ? `\n<ADDITIONAL_METADATA>\nThe user has uploaded ${attachments.length} image(s)\n</ADDITIONAL_METADATA>` : ""}` }
    // FAKE_TUI_NOTICE: the model call refused, agy draws its notice (the
    // variable's text) under the prompt and is back at it, nothing answered.
    // FAKE_TUI_NOTICE_STEP: with a message of the model's before it (its
    // text), whole in agy's store
    if (process.env.FAKE_TUI_NOTICE) {
      writeTranscript([asked])
      if (process.env.FAKE_TUI_NOTICE_STEP) {
        fs.mkdirSync(path.dirname(dbFile), { recursive: true })
        const db = openStore(dbFile)
        db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
        db.run("INSERT INTO steps VALUES (?, 15, 3, ?)", [off + 1, payload(3, process.env.FAKE_TUI_NOTICE_STEP)])
        db.close()
      }
      setTimeout(() => out({ screen: `> ${prompt}\n\n${process.env.FAKE_TUI_NOTICE}\n────\n>\n────\n  ${READY}` }), 300)
      return
    }
    // FAKE_TUI_ASK: agy asks to approve one of its own tools, as agy 1.5.23
    // draws it when a call gets no decision, and waits there. The choice
    // made is recorded (FAKE_TUI_RECORD.approval); declined, agy writes
    // the refusal and is back at its prompt, calling the model no more.
    if (process.env.FAKE_TUI_ASK) {
      const planner = { type: "PLANNER_RESPONSE", content: "Let me read it.", tool_calls: [{ name: "view_file", args: { AbsolutePath: "/notes.txt" } }] }
      writeTranscript([asked, planner])
      dialog = {
        options: ["Yes, allow access", "Yes, and always allow non-workspace access", "No, deny access"],
        at: 0,
        draw: (d) => `> ${prompt}\nLet me read it.\n● Explored  1 file (notes.txt) (ctrl+o to expand)\nAllow access to this file?\n${list(d.options, d.at)}\n  ${BUSY}`,
        enter: (d) => {
          fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.approval`, d.options[d.at])
          dialog = null
          writeTranscript([asked, planner, { type: "ERROR", content: "User declined the tool call" }])
          out({ screen: `> ${prompt}\nLet me read it.\n  User declined the tool call\n  Interrupted\n────\n>\n────\n  ${READY}` })
        },
      }
      setTimeout(() => out({ screen: dialog.draw(dialog) }), 200)
      return
    }
    // FAKE_TUI_QUESTION: the model calls agy's own ask_question tool (its
    // questions, JSON, or "1" for one), which agy 1.5.24 draws a question
    // at a time and waits on, BUSY still showing. Each answer is an
    // option or written in; once all are, agy writes them to the
    // transcript ("A1: …") and the model answers
    // (FAKE_TUI_RECORD.answers, with the pid that took them).
    if (process.env.FAKE_TUI_QUESTION) {
      const qs = process.env.FAKE_TUI_QUESTION === "1" ? [{ question: "Which one?", options: ["a", "b"] }] : JSON.parse(process.env.FAKE_TUI_QUESTION)
      const planner = { type: "PLANNER_RESPONSE", content: "Let me ask.", tool_calls: [{ name: "ask_question", args: { questions: qs } }] }
      writeTranscript([asked, planner])
      const answers = []
      const ask = (i) => ({
        options: [...qs[i].options, "Write-in..."],
        at: 0,
        draw: (d) => d.writing
          ? `> ${prompt}\nQuestion ${i + 1}/${qs.length}: ${qs[i].question}\nYour answer: ${d.written ?? ""}\n  enter Submit · esc Back\n${BUSY}`
          : `> ${prompt}\nLet me ask.\n${qs.map((q) => `? ${q.question}`).join("\n")}\nQuestion\n────────\nQuestion ${i + 1}/${qs.length}: ${qs[i].question}\n${list(d.options, d.at)}\n  ↑/↓ Navigate · enter ${i + 1 < qs.length ? "Select" : "Submit All"} · esc Skip\n${BUSY}`,
        enter: (d) => {
          if (d.at === d.options.length - 1 && !d.writing) {
            d.writing = true
            return out({ screen: d.draw(d) })
          }
          answers.push(d.writing ? d.written ?? "" : d.options[d.at])
          if (i + 1 < qs.length) {
            dialog = ask(i + 1)
            return out({ screen: dialog.draw(dialog) })
          }
          dialog = null
          fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.answers`, JSON.stringify({ answers, pid: process.pid }))
          const answer = `answered ${answers.join(" and ")}`
          writeTranscript([asked, planner, { type: "GENERIC", content: `Created At: now\nCompleted At: now\n${answers.map((a, n) => `A${n + 1}: ${a}`).join("\n")}` }, { type: "PLANNER_RESPONSE", content: answer }])
          out({ screen: `> ${prompt}\n  ${BUSY}` })
          setTimeout(() => out({ screen: `> ${prompt}\n${answer}\n  ${READY}` }), 300)
        },
      })
      dialog = ask(0)
      setTimeout(() => out({ screen: dialog.draw(dialog) }), 200)
      return
    }
    // FAKE_TUI_DRIFT: agy ends the turn as agy 1.5.27 records it (the
    // transcript's rows marked DONE, the step whole in its store), and is
    // idle at its prompt, but the screen magpie's terminal draws of it has
    // drifted (yetone/magpie#9557, plugins#2234's captures): "A" lost "?
    // for shortcuts" under a rule with a stale spinner glyph, "C" kept a
    // stale "esc to cancel…". With FAKE_TUI_DRIFT_HOLD, agy isn't idle yet
    // for FAKE_TUI_HOLD_MS: "spin" still draws its spinner, "store" has
    // its model step still coming (status 8) in the store; when the hold
    // ends, FAKE_TUI_RECORD.held says when.
    if (process.env.FAKE_TUI_DRIFT) {
      const answer = process.env.FAKE_TUI_ANSWER || "the fake's answer"
      const hold = process.env.FAKE_TUI_DRIFT_HOLD
      const holdMs = Number(process.env.FAKE_TUI_HOLD_MS || 0)
      fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
      const db = openStore(dbFile)
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
      db.run("INSERT INTO steps VALUES (?, 14, 3, ?)", [off, Uint8Array.from([8, 14])])
      const status = hold === "store" ? 8 : 3
      db.run("INSERT INTO steps VALUES (?, 15, ?, ?)", [off + 1, status, payload(status, answer)])
      writeTranscript([
        { step_index: off, source: "USER_EXPLICIT", ...asked, status: "DONE" },
        { step_index: off + 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: answer, output_tokens: 17053 },
      ])
      const line = answer.split("\n").find((l) => l.length > 20) ?? answer
      const rule = (glyph) => process.env.FAKE_TUI_DRIFT === "C"
        ? `${line.slice(0, 100)}\n> ${glyph} ${line.slice(100, 120)}\n${"─".repeat(40)} ${BUSY}… ${"─".repeat(30)}`
        : `${line.slice(0, 100)}\n${"─".repeat(75)}${glyph}${"─".repeat(9)}\n${line.slice(100, 200)}`
      const spinner = "⣾⣽⣻⢿⡿⣟⣯⣷"
      const held = () => {
        if (hold === "store") db.run("UPDATE steps SET status = 3, step_payload = ? WHERE idx = ?", [payload(3, answer), off + 1])
        db.close()
        fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.held`, String(Date.now()))
      }
      setTimeout(() => {
        out({ screen: rule(spinner.at(-1)) })
        if (!hold) return held()
        const since = Date.now()
        let n = 0
        const frame = () => {
          if (Date.now() - since >= holdMs) return held()
          if (hold === "spin") out({ screen: rule(spinner[n++ % spinner.length]) })
          setTimeout(frame, 100)
        }
        frame()
      }, 300)
      return
    }
    if (process.env.FAKE_TUI_DRIFT_NOTICE) {
      writeTranscript([asked])
      // FAKE_TUI_DRIFT_LOG: what agy logs in this turn, before it draws the
      // notice
      if (process.env.FAKE_TUI_DRIFT_LOG) fs.appendFileSync(logFile, process.env.FAKE_TUI_DRIFT_LOG.replace(/\n?$/, "\n"))
      setTimeout(() => out({ screen: `> ${prompt}\n\n${process.env.FAKE_TUI_DRIFT_NOTICE}\n${"─".repeat(40)} ${BUSY}… ${"─".repeat(30)}` }), 200)
      return
    }
    // FAKE_TUI_RETRYING: a model call Antigravity refuses, which agy
    // tries again for minutes, drawing only its countdown ("Model
    // unavailable (attempt 1/9), retrying in 17s...") and logging each try
    // that failed: FAKE_TUI_RETRY_LOG (its lines, JSON), one a second
    if (process.env.FAKE_TUI_RETRYING) {
      writeTranscript([asked])
      const spinner = "⣾⣽⣻⢿⡿⣟⣯⣷"
      const tries = process.env.FAKE_TUI_RETRY_LOG ? JSON.parse(process.env.FAKE_TUI_RETRY_LOG) : []
      let n = 0
      let logged = 0
      const spin = () => {
        const attempt = Math.min(9, 1 + Math.floor(n / 10))
        out({ screen: `> ${prompt}\n${spinner[n % spinner.length]} Model unavailable (attempt ${attempt}/9), retrying in ${17 - (n % 10)}s...\n  ${BUSY}` })
        if (n % 10 === 5 && logged < tries.length) fs.appendFileSync(logFile, tries[logged++].replace(/\n?$/, "\n"))
        n++
        setTimeout(spin, 100)
      }
      setTimeout(spin, 100)
      return
    }
    if (process.env.FAKE_TUI_HANG) {
      writeTranscript([asked])
      const spinner = "⣾⣽⣻⢿⡿⣟⣯⣷"
      let n = 0
      const spin = () => {
        out({ screen: `> ${prompt}\n${spinner[n++ % spinner.length]} Generating...\n  ${BUSY}` })
        setTimeout(spin, 100)
      }
      setTimeout(spin, 100)
      return
    }
    const preSpinMs = Number(process.env.FAKE_TUI_PRE_SPIN_MS || 0)
    if (preSpinMs > 0) {
      writeTranscript([asked])
      if (process.env.FAKE_TUI_TURN_LOG && logFile) {
        fs.appendFileSync(logFile, process.env.FAKE_TUI_TURN_LOG.replace(/\n?$/, "\n"))
      }
      const spinner = "⣾⣽⣻⢿⡿⣟⣯⣷"
      let labels = [process.env.FAKE_TUI_SPIN_TEXT || "Generating..."]
      if (process.env.FAKE_TUI_PRE_SPIN_TEXTS) {
        try {
          const parsed = JSON.parse(process.env.FAKE_TUI_PRE_SPIN_TEXTS)
          if (Array.isArray(parsed) && parsed.length) labels = parsed
        } catch {}
      }
      const recoverMs = Number(process.env.FAKE_TUI_PRE_RECOVER_MS || 0)
      const startedAt = Date.now()
      let frame = 0
      const drawPre = () => {
        const elapsed = Date.now() - startedAt
        if (recoverMs > 0 && elapsed >= preSpinMs + recoverMs) {
          const ans = process.env.FAKE_TUI_ANSWER || "recovered after brief retry"
          writeTranscript([asked, { type: "PLANNER_RESPONSE", content: ans }])
          setTimeout(() => out({ screen: `> ${prompt}\n${ans}\n  ${READY}` }), 100)
          return
        }
        if (recoverMs === 0 && elapsed >= preSpinMs) {
          const ans = process.env.FAKE_TUI_ANSWER || "finished pre-spin"
          writeTranscript([asked, { type: "PLANNER_RESPONSE", content: ans }])
          setTimeout(() => out({ screen: `> ${prompt}\n${ans}\n  ${READY}` }), 100)
          return
        }
        const label = recoverMs > 0 && elapsed >= preSpinMs ? "Thinking..." : labels[frame % labels.length]
        out({ screen: `> ${prompt}\n${spinner[frame++ % spinner.length]} ${label}\n  ${BUSY}` })
        setTimeout(drawPre, 100)
      }
      setTimeout(drawPre, 100)
      return
    }
    const call = process.env.FAKE_TUI_CALL ? JSON.parse(process.env.FAKE_TUI_CALL) : null
    if (call) {
      const calls = (Array.isArray(call) ? call : [call]).map((item, i) => ({ ...item, id: `call_fake${i + 1}` }))
      const planner = { type: "PLANNER_RESPONSE", status: "DONE", step_index: off + 1, content: "Let me look.", tool_calls: calls.map((item) => ({
        name: `mcp_tools_${item.name}`,
        args: item.transcriptArgs !== undefined
          ? item.transcriptArgs
          : { ...item.arguments, ...(process.env.FAKE_TUI_NO_TRANSCRIPT_SUMMARY ? {} : { toolSummary: "looking" }) },
      })) }
      writeTranscript([asked, planner])
      fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
      const db = openStore(dbFile)
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
      db.run("INSERT INTO steps VALUES (?, 14, 3, ?)", [off, Uint8Array.from([8, 14])])
      // FAKE_TUI_CALL_REJECTED: a model step whose call agy turned down
      // before it reached the helper, then the step that calls again
      const rejected = process.env.FAKE_TUI_CALL_REJECTED ? 1 : 0
      if (rejected) db.run("INSERT INTO steps VALUES (?, 15, 3, ?)", [off + 1, payload(3, "Let me look.", "dispatching it")])
      const callStep = off + 1 + rejected
      const callThought = rejected ? "the arguments again" : ""
      // FAKE_TUI_CALL_GROW_MS: the call step comes (status 8) that long
      // before its call does, its arguments growing and nothing else;
      // FAKE_TUI_CALL_STALL_MS: as long, nothing growing
      const grow = Number(process.env.FAKE_TUI_CALL_GROW_MS || 0)
      const stall = Number(process.env.FAKE_TUI_CALL_STALL_MS || 0)
      const writing = grow || stall
      db.run("INSERT INTO steps VALUES (?, 15, ?, ?)", [callStep, writing ? 8 : 3, payload(writing ? 8 : 3, "Let me look.", callThought, writing ? "{" : "")])
      if (writing) {
        const began = Date.now()
        let args = "{"
        const tick = () => {
          if (Date.now() - began >= writing) {
            db.run("UPDATE steps SET status = 3, step_payload = ? WHERE idx = ?", [payload(3, "Let me look.", callThought, args), callStep])
            return
          }
          if (grow) {
            args += '"handoff":["' + "x".repeat(64) + '"],'
            db.run("UPDATE steps SET step_payload = ? WHERE idx = ?", [payload(8, "Let me look.", callThought, args), callStep])
          }
          setTimeout(tick, 100)
        }
        setTimeout(tick, 100)
      }
      genTable(db)
      const writeUsage = () => {
        db.run("INSERT INTO gen_metadata VALUES (?, ?)", [genOff, usageRow({ input: 1200, output: 30, thinking: 10 })])
        // for a test that waits on the late counts being in
        fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.usage`, "")
      }
      const usageDelay = Number(process.env.FAKE_TUI_USAGE_DELAY_MS || 0)
      if (usageDelay) setTimeout(writeUsage, usageDelay)
      else writeUsage()
      waiting = {
        ids: new Set(calls.map((item) => item.id)),
        results: [],
        go: () => {
          fs.writeFileSync(`${process.env.FAKE_TUI_RECORD}.results`, JSON.stringify(results))
          // FAKE_TUI_AFTER_CALL_STEP: the model step after the results
          // ({ status, text }: 8 while it comes, 3 once whole), before the
          // notice or the hang
          if (process.env.FAKE_TUI_AFTER_CALL_STEP) {
            const cut = JSON.parse(process.env.FAKE_TUI_AFTER_CALL_STEP)
            db.run("INSERT INTO steps VALUES (?, 15, ?, ?)", [callStep + 1, cut.status, payload(cut.status, cut.text)])
          }
          // FAKE_TUI_AFTER_CALL_HANG: the step after the results never ends
          if (process.env.FAKE_TUI_AFTER_CALL_HANG) {
            db.close()
            let n = 0
            const spin = () => {
              out({ screen: `> ${prompt}\nLet me look.\n${"⣾⣽⣻⢿⡿⣟⣯⣷"[n++ % 8]} Generating...\n  ${BUSY}` })
              setTimeout(spin, 100)
            }
            setTimeout(spin, 100)
            return
          }
          if (process.env.FAKE_TUI_AFTER_CALL_NOTICE) {
            if (process.env.FAKE_TUI_AFTER_CALL_LOG && logFile) {
              fs.appendFileSync(logFile, process.env.FAKE_TUI_AFTER_CALL_LOG.replace(/\n?$/, "\n"))
            }
            db.close()
            const footer = process.env.FAKE_TUI_AFTER_CALL_DRIFT ? `${"─".repeat(40)} ${BUSY}…` : `────\n>\n────\n  ${READY}`
            setTimeout(() => out({ screen: `> ${prompt}\nLet me look.\n\n${process.env.FAKE_TUI_AFTER_CALL_NOTICE}\n${footer}` }), 150)
            return
          }
          const answer = "the fake's answer after the tool"
          db.run("INSERT INTO steps VALUES (?, 15, 3, ?)", [callStep + 1, payload(3, answer)])
          db.run("INSERT INTO gen_metadata VALUES (?, ?)", [genOff + 1, usageRow({ input: 300, read: 1100, output: 50 })])
          db.close()
          const into = steered.splice(0).map((m) => ({ type: "USER_INPUT", content: `<USER_REQUEST>\n${m.prompt}\n</USER_REQUEST>${m.attachments.length ? `\n<ADDITIONAL_METADATA>\nThe user has uploaded ${m.attachments.length} image(s)\n</ADDITIONAL_METADATA>` : ""}` }))
          writeTranscript([asked, planner, ...into, { type: "PLANNER_RESPONSE", content: answer }])
          setTimeout(() => out({ screen: `> ${prompt}\n${answer}\n  ${READY}` }), 300)
        },
      }
      const { results } = waiting
      const at = 200 + writing
      if (process.env.FAKE_TUI_SERIAL_CALLS) {
        waiting.serial = calls.slice(1)
        setTimeout(() => out({ call: calls[0] }), at)
        return
      }
      calls.forEach((item, i) => setTimeout(() => out({ call: item }), at + i * 30))
      return
    }
    const pieces = process.env.FAKE_TUI_STREAM ? JSON.parse(process.env.FAKE_TUI_STREAM) : null
    // the thinking, in pieces, before the text's first
    const thoughts = process.env.FAKE_TUI_THINK ? JSON.parse(process.env.FAKE_TUI_THINK) : []
    // FAKE_TUI_ANSWER_LAST_LINE: the answer names the prompt's last line,
    // and a last line that says "after <n>ms" has agy write the request at
    // once and its answer that late, so turns typing the same first line
    // are in the transcripts together and answer in an order a test sets
    const lastLine = prompt.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? ""
    const answer = pieces ? pieces.join("") : process.env.FAKE_TUI_ANSWER_PID ? `answer from ${process.pid}` : process.env.FAKE_TUI_ANSWER_LAST_LINE ? `answer to ${lastLine}` : process.env.FAKE_TUI_ANSWER || "the fake's answer"
    const finish = () => {
      writeTranscript([asked, { type: "PLANNER_RESPONSE", content: answer }])
      setTimeout(() => out({ screen: `> ${prompt}\n${answer}\n  ${READY}` }), 300)
    }
    const late = process.env.FAKE_TUI_ANSWER_LAST_LINE ? Number(/after (\d+)ms/.exec(lastLine)?.[1] ?? 0) : 0
    if (!pieces && late) {
      writeTranscript([asked])
      return setTimeout(finish, late)
    }
    if (!pieces) return finish()
    writeTranscript([asked])
    fs.mkdirSync(path.join(ac, "conversations"), { recursive: true })
    const db = openStore(dbFile)
    db.run("PRAGMA journal_mode = WAL")
    db.run("CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)")
    db.run("INSERT INTO steps VALUES (?, 14, 3, ?)", [off, Uint8Array.from([8, 14])])
    // each commit is counted in FAKE_TUI_RECORD.commits as it is made. With
    // FAKE_TUI_STREAM_GATE, the next piece waits, in place of
    // FAKE_TUI_STREAM_MS, until the client has all that was committed
    // (FAKE_TUI_RECORD.seen: its reasoning and content so far), or 5s pass,
    // so a test reads the order of the two and not the time between them
    const commits = `${process.env.FAKE_TUI_RECORD}.commits`
    const seen = `${process.env.FAKE_TUI_RECORD}.seen`
    fs.writeFileSync(commits, "")
    fs.rmSync(seen, { force: true })
    let i = 0
    const steps = thoughts.length + pieces.length
    const next = () => {
      i++
      const thinking = thoughts.slice(0, i).join("")
      const text = pieces.slice(0, Math.max(0, i - thoughts.length)).join("")
      db.run("INSERT OR REPLACE INTO steps VALUES (?, 15, ?, ?)", [off + 1, i < steps ? 8 : 3, payload(i < steps ? 8 : 3, text, thinking)])
      fs.appendFileSync(commits, `${i}\n`)
      out({ screen: `> ${prompt}\n${text}\n  ${BUSY}` })
      if (process.env.FAKE_TUI_STREAM_STALL_AT && i === Number(process.env.FAKE_TUI_STREAM_STALL_AT)) return
      if (i < steps && !process.env.FAKE_TUI_STREAM_GATE) return setTimeout(next, Number(process.env.FAKE_TUI_STREAM_MS || 300))
      if (i < steps) {
        const want = JSON.stringify({ reasoning: thinking, content: text })
        const until = Date.now() + 5000
        const wait = () => {
          let got = ""
          try { got = fs.readFileSync(seen, "utf8") } catch {}
          if (got === want || Date.now() > until) return next()
          setTimeout(wait, 10)
        }
        return wait()
      }
      // FAKE_TUI_SPIN_MS: the model wrote its last piece and agy keeps
      // drawing (its spinner) that long before it answers, as it does
      // while it writes a large tool call or thinks long (plugins#2611):
      // the screen moves, the store doesn't grow
      const spin = Number(process.env.FAKE_TUI_SPIN_MS || 0)
      if (spin > 0) {
        const spinner = "⣾⣽⣻⢿⡿⣟⣯⣷"
        let frame = 0
        const since = Date.now()
        const draw = () => {
          if (Date.now() - since >= spin) {
            genTable(db)
            db.run("INSERT INTO gen_metadata VALUES (?, ?)", [genOff, usageRow({ input: 2000, read: 4000, write: 100, output: 70, thinking: 20 })])
            db.close()
            finish()
            return
          }
          let labels = [process.env.FAKE_TUI_SPIN_TEXT || "Generating..."]
          if (process.env.FAKE_TUI_SPIN_TEXTS) {
            try {
              const parsed = JSON.parse(process.env.FAKE_TUI_SPIN_TEXTS)
              if (Array.isArray(parsed) && parsed.length) labels = parsed
            } catch {}
          }
          const idx = frame++
          out({ screen: `> ${prompt}\n${text}\n${spinner[idx % spinner.length]} ${labels[idx % labels.length]}\n  ${BUSY}` })
          setTimeout(draw, 100)
        }
        return draw()
      }
      genTable(db)
      db.run("INSERT INTO gen_metadata VALUES (?, ?)", [genOff, usageRow({ input: 2000, read: 4000, write: 100, output: 70, thinking: 20 })])
      db.close()
      finish()
    }
    setTimeout(next, 100)
  } else if (m.stop) {
    // agy's way out can take a while: it flushes its telemetry first
    setTimeout(() => {
      out({ exit: { code: 0 } })
      process.exit(0)
    }, Number(process.env.FAKE_TUI_EXIT_MS || 0))
  }
})
rl.on("close", () => setTimeout(() => process.exit(0), Number(process.env.FAKE_TUI_EXIT_MS || 0)))
