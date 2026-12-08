import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { SPILLED_MAX_BYTES, spilledForTurn, spilledOutput } from "../spilled.mjs"

// A temp account HOME, a confirmed conversation id, a real output.txt under
// its brain folder and the transcript row that points to it. No agy, no
// network, no model.

const roots = []

afterEach(() => {
  while (roots.length) {
    const root = roots.pop()
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {}
  }
})

function tempRoot(label = "case") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `agy-spilled-${label}-`))
  roots.push(root)
  return root
}

const accountAgy = (home) => path.join(home, ".gemini", "antigravity-cli")
const brainOf = (home, id) => path.join(accountAgy(home), "brain", id)
const stepFile = (home, id, step = "7") => path.join(brainOf(home, id), ".system_generated", "steps", step, "output.txt")

function spill(home, id, text, step = "7") {
  const file = stepFile(home, id, step)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

function transcript(home, id, rows) {
  const file = path.join(brainOf(home, id), ".system_generated", "logs", "transcript_full.jsonl")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n")
  return file
}

const resultRow = (file, step = 7) => ({ type: "TOOL_RESULT", step_index: step, content: `The tool result was saved to ${file}` })
const genericRow = (file, step = 7) => ({ type: "GENERIC", step_index: step, content: `The tool's output was truncated. See ${file}` })
const readCall = (file, extra = {}) => ({ name: "mcp_magpie_read", arguments: { path: file, ...extra } })

function read(home, id, file, options = {}) {
  return spilledForTurn(home, [{ name: "read" }], readCall(file), { conversationId: id, transcriptLine: 0, ...options })
}

const linesOf = (count) => Array.from({ length: count }, (_, i) => `row ${i + 1} ${"x".repeat(24)}`)
const numbered = (lines) => lines.map((line, i) => `${String(i + 1).padStart(6)}\t${line}`).join("\n")

describe("spilled output of the confirmed conversation", () => {
  test("a long output.txt is read back whole", () => {
    const home = tempRoot("full")
    const id = "11111111-2222-4333-8444-555555555555"
    const lines = linesOf(30_000)
    const file = spill(home, id, lines.join("\n") + "\n")
    transcript(home, id, [resultRow(file)])

    const result = read(home, id, file)
    expect(result?.isError).toBe(false)
    expect(result.content[0].text).toBe(numbered(lines))
    expect(result.content[0].text.length).toBeGreaterThan(900_000)

    const slice = spilledForTurn(home, [{ name: "read" }], readCall(file, { offset: 20_001, limit: 3 }), { conversationId: id, transcriptLine: 0 })
    expect(slice?.isError).toBe(false)
    expect(slice.content[0].text).toBe(numbered(lines).split("\n").slice(20_000, 20_003).join("\n"))
  })

  test("selectors, offset/limit, a file URL and a read-only shell command work", () => {
    const home = tempRoot("forms")
    const id = "conv-forms"
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`)
    const file = spill(home, id, lines.join("\n") + "\n")
    transcript(home, id, [resultRow(file)])

    expect(read(home, id, `${file}:2-4`).content[0].text).toBe(numbered(lines).split("\n").slice(1, 4).join("\n"))
    expect(spilledForTurn(home, [{ name: "read" }], readCall(file, { offset: 4, limit: 2 }), { conversationId: id, transcriptLine: 0 }).content[0].text).toBe(numbered(lines).split("\n").slice(3, 5).join("\n"))
    expect(spilledForTurn(home, [{ name: "read" }], readCall(file, { view_range: [2, 4] }), { conversationId: id, transcriptLine: 0 }).content[0].text).toBe(numbered(lines).split("\n").slice(1, 4).join("\n"))
    expect(read(home, id, pathToFileURL(file).href).content[0].text).toBe(numbered(lines))
    expect(read(home, id, `${file}:raw:2-3`).content[0].text).toBe(lines.slice(1, 3).join("\n"))
    expect(read(home, id, `${file}:-3`).content[0].text).toBe(numbered(lines).split("\n").slice(-3).join("\n"))
    expect(read(home, id, `${file}:conflicts`).isError).toBe(true)

    const command = spilledForTurn(home, [{ name: "bash" }], { name: "mcp_magpie_bash", arguments: { command: `cat '${file}'` } }, { conversationId: id, transcriptLine: 0 })
    expect(command?.isError).toBe(false)
    expect(command.content[0].text).toBe(lines.join("\n"))

    const head = spilledForTurn(home, [{ name: "bash" }], { name: "mcp_magpie_bash", arguments: { command: `head -n 2 '${file}'` } }, { conversationId: id, transcriptLine: 0 })
    expect(head?.content[0].text).toBe("line 1\nline 2")
  })

  test("a path with Chinese characters and spaces is read back", () => {
    const root = tempRoot("unicode")
    const home = path.join(root, "中文 账号")
    fs.mkdirSync(home, { recursive: true })
    const id = "conv-unicode"
    const file = spill(home, id, "第一行\n第二行\n")
    transcript(home, id, [resultRow(file)])

    const result = read(home, id, file)
    expect(result?.isError).toBe(false)
    expect(result.content[0].text).toBe("     1\t第一行\n     2\t第二行")
  })

  test("a path through the turn's session HOME (a junction to the account) is read back", () => {
    const home = tempRoot("session-home")
    const id = "conv-session-home"
    const lines = ["one", "two"]
    const file = spill(home, id, lines.join("\n") + "\n")
    transcript(home, id, [resultRow(file)])
    const session = path.join(home, "session")
    fs.mkdirSync(path.join(session, ".gemini"), { recursive: true })
    const link = path.join(session, ".gemini", "antigravity-cli")
    try {
      fs.symlinkSync(accountAgy(home), link, process.platform === "win32" ? "junction" : "dir")
    } catch {
      return
    }
    const throughSession = path.join(link, "brain", id, ".system_generated", "steps", "7", "output.txt")

    const result = read(home, id, throughSession, { sessionHome: session })
    expect(result?.isError).toBe(false)
    expect(result.content[0].text).toBe(numbered(lines))
  })
})

describe("ownership and safety", () => {
  test("another conversation's output under the same account is rejected", () => {
    const home = tempRoot("other")
    const id = "the-confirmed-conversation"
    const other = "another-conversation"
    const file = spill(home, other, "OTHER SECRET\n")
    transcript(home, other, [resultRow(file)])

    const result = read(home, id, file)
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("another conversation")
    expect(result.content[0].text).toContain(other)
    expect(result.content[0].text).not.toContain("OTHER SECRET")
  })

  test("path traversal out of the conversation is rejected", () => {
    const home = tempRoot("traversal")
    const id = "conv-traversal"
    const outside = path.join(home, "outside")
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(outside, "output.txt"), "OUTSIDE SECRET\n")
    const parts = path.join(brainOf(home, id), ".system_generated", "steps", "7").replace(/\\/g, "/")
    const traversal = `${parts}/../../../../../../../outside/output.txt`

    const result = read(home, id, traversal)
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("cannot be read back")
    expect(result.content[0].text).not.toContain("OUTSIDE SECRET")
  })

  test("an absolute saved-output shape outside the account HOME is rejected", () => {
    const home = tempRoot("outside-home")
    const id = "conv-outside-home"
    const elsewhere = tempRoot("elsewhere")
    const file = spill(elsewhere, id, "ELSEWHERE SECRET\n")
    transcript(elsewhere, id, [resultRow(file)])

    const result = read(home, id, file)
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("outside this account")
    expect(result.content[0].text).not.toContain("ELSEWHERE SECRET")
  })

  test("a directory junction/symlink on the way is rejected", () => {
    const home = tempRoot("junction")
    const id = "conv-junction"
    const target = path.join(home, "link-target")
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, "output.txt"), "LINKED SECRET\n")
    const steps = path.join(brainOf(home, id), ".system_generated", "steps")
    fs.mkdirSync(steps, { recursive: true })
    const link = path.join(steps, "9")
    let made = true
    try {
      fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
    } catch {
      made = false
    }
    if (!made) return

    const result = read(home, id, path.join(link, "output.txt"))
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).not.toContain("LINKED SECRET")
  })

  test("a junction over the conversation's brain folder is rejected", () => {
    const home = tempRoot("brain-link")
    const id = "conv-brain-link"
    const target = path.join(home, "conversation-target")
    const linkedFile = path.join(target, ".system_generated", "steps", "7", "output.txt")
    fs.mkdirSync(path.dirname(linkedFile), { recursive: true })
    fs.writeFileSync(linkedFile, "BRAIN LINK SECRET\n")
    const brain = path.join(accountAgy(home), "brain")
    fs.mkdirSync(brain, { recursive: true })
    const link = path.join(brain, id)
    let made = true
    try {
      fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
    } catch {
      made = false
    }
    if (!made) return

    const result = read(home, id, path.join(link, ".system_generated", "steps", "7", "output.txt"))
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).not.toContain("BRAIN LINK SECRET")
  })

  test("a file symlink is rejected when the system lets the test create one", () => {
    const home = tempRoot("file-link")
    const id = "conv-file-link"
    const target = path.join(home, "secret.txt")
    fs.writeFileSync(target, "FILE LINK SECRET\n")
    const link = stepFile(home, id, "10")
    fs.mkdirSync(path.dirname(link), { recursive: true })
    try {
      fs.symlinkSync(target, link, "file")
    } catch {
      return
    }

    const result = read(home, id, link)
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).not.toContain("FILE LINK SECRET")
  })

  test("a file that is gone is an explicit result, not a thrown error", () => {
    const home = tempRoot("missing")
    const id = "conv-missing"
    const file = stepFile(home, id, "7")
    transcript(home, id, [resultRow(file)])

    let result
    expect(() => { result = read(home, id, file) }).not.toThrow()
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("gone or was never written")
  })

  test("a path that is not a saved output is left to the client", () => {
    const home = tempRoot("plain")
    const id = "conv-plain"
    const project = path.join(home, "project", "note.txt")
    fs.mkdirSync(path.dirname(project), { recursive: true })
    fs.writeFileSync(project, "project\n")

    expect(read(home, id, project)).toBeNull()
    expect(spilledForTurn(home, [{ name: "bash" }], { name: "mcp_magpie_bash", arguments: { command: `cat '${project}'` } }, { conversationId: id, transcriptLine: 0 })).toBeNull()
  })

  test("a read that names a saved output beside another path is not answered piecemeal", () => {
    const home = tempRoot("multi-path")
    const id = "conv-multi-path"
    const file = spill(home, id, "SPILLED SECRET\n")
    transcript(home, id, [resultRow(file)])
    const other = path.join(home, "other.txt")
    fs.writeFileSync(other, "OTHER SECRET\n")

    const result = spilledForTurn(home, [{ name: "read" }], readCall(file, { other }), { conversationId: id, transcriptLine: 0 })
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("more than one path")
    expect(result.content[0].text).not.toContain("SPILLED SECRET")
    expect(result.content[0].text).not.toContain("OTHER SECRET")
  })

  test("without a confirmed conversation id nothing is read", () => {
    const home = tempRoot("no-id")
    const id = "conv-no-id"
    const file = spill(home, id, "secret\n")
    transcript(home, id, [resultRow(file)])

    expect(spilledForTurn(home, [{ name: "read" }], readCall(file), {})).toBeNull()
    expect(spilledForTurn(home, [{ name: "read" }], readCall(file), { conversationId: ".." })).toBeNull()
    expect(spilledForTurn(home, [{ name: "read" }], readCall(file), { conversationId: id })).toBeNull()
    expect(spilledOutput(accountAgy(home), "mcp_magpie_read", { path: file }, {})).toBeNull()
  })
})

describe("this turn's transcript", () => {
  test("no transcript row, a non-result row, a row for another step and a row before the turn are all unconfirmed", () => {
    const home = tempRoot("transcript")
    const id = "conv-transcript"
    const lines = ["a", "b"]
    const file = spill(home, id, lines.join("\n") + "\n")

    expect(read(home, id, file).isError).toBe(true)
    expect(read(home, id, file).content[0].text).toContain("no tool result")

    transcript(home, id, [{ type: "USER_INPUT", content: `saved to ${file}` }])
    expect(read(home, id, file).isError).toBe(true)

    transcript(home, id, [{ type: "TOOL_RESULT", step_index: 8, content: `The tool result was saved to ${stepFile(home, id, "8")}` }])
    expect(read(home, id, file).isError).toBe(true)

    transcript(home, id, [resultRow(file), { type: "USER_INPUT", content: "another turn" }])
    expect(read(home, id, file, { transcriptLine: 2 }).isError).toBe(true)

    transcript(home, id, [{ type: "USER_INPUT", content: "another turn" }, resultRow(file)])
    const confirmed = read(home, id, file, { transcriptLine: 1 })
    expect(confirmed?.isError).toBe(false)
    expect(confirmed.content[0].text).toBe(numbered(lines))
  })

  test("a saved output larger than the read limit is an error, not an allocation", () => {
    const home = tempRoot("limit")
    const id = "conv-limit"
    const file = spill(home, id, "0123456789\n")
    transcript(home, id, [resultRow(file)])

    const result = read(home, id, file, { maxBytes: 5 })
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("too large")
    expect(SPILLED_MAX_BYTES).toBe(16 * 1024 * 1024)
  })

  test("a transcript beside the conversation cannot stand in for this turn's", () => {
    const home = tempRoot("fake-transcript")
    const id = "conv-fake-transcript"
    const file = spill(home, id, "FAKE SECRET\n")
    transcript(home, id, [{ type: "USER_INPUT", content: "this turn has no tool result" }])
    const fake = path.join(home, "fake.jsonl")
    fs.writeFileSync(fake, JSON.stringify(resultRow(file)) + "\n")

    const result = read(home, id, file, { transcriptPath: fake })
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("no tool result")
    expect(result.content[0].text).not.toContain("FAKE SECRET")
  })
})

describe("result rows and links", () => {
  test("a GENERIC result row confirms only the requested step; USER_INPUT and PLANNER_RESPONSE never do", () => {
    const home = tempRoot("generic")
    const id = "conv-generic"
    const lines = ["first", "second"]
    const file = spill(home, id, lines.join("\n") + "\n")

    transcript(home, id, [genericRow(file, 7)])
    const confirmed = read(home, id, file)
    expect(confirmed?.isError).toBe(false)
    expect(confirmed.content[0].text).toBe(numbered(lines))

    transcript(home, id, [genericRow(file, 8)])
    expect(read(home, id, file).isError).toBe(true)

    transcript(home, id, [{ type: "USER_INPUT", step_index: 7, content: `The tool's output was truncated. See ${file}` }])
    expect(read(home, id, file).isError).toBe(true)

    transcript(home, id, [{ type: "PLANNER_RESPONSE", step_index: 7, content: `The tool's output was truncated. See ${file}` }])
    expect(read(home, id, file).isError).toBe(true)
  })

  test("an empty tool_results field cannot confirm, and a non-empty one is not scanned as result content", () => {
    const home = tempRoot("tool-results")
    const id = "conv-tool-results"
    const file = spill(home, id, "TOOL_RESULTS SECRET\n")

    transcript(home, id, [{ type: "USER_INPUT", step_index: 7, content: `The tool's output was truncated. See ${file}`, tool_results: [] }])
    const empty = read(home, id, file)
    expect(empty?.isError).toBe(true)
    expect(empty.content[0].text).toContain("no tool result")
    expect(empty.content[0].text).not.toContain("TOOL_RESULTS SECRET")

    transcript(home, id, [{
      type: "GENERIC",
      step_index: 7,
      content: "the command failed",
      tool_results: [{ step_index: 7, content: `The tool's output was truncated. See ${file}` }],
    }])
    const hidden = read(home, id, file)
    expect(hidden?.isError).toBe(true)
    expect(hidden.content[0].text).not.toContain("TOOL_RESULTS SECRET")
  })

  test("a hard-linked output.txt cannot stand in for the confirmed conversation's file", () => {
    const home = tempRoot("hardlink-output")
    const id = "conv-hardlink-output"
    const secret = path.join(home, "hardlink-secret.txt")
    fs.writeFileSync(secret, "HARDLINK OUTPUT SECRET\n")
    const file = stepFile(home, id, "7")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      fs.linkSync(secret, file)
    } catch {
      return
    }
    transcript(home, id, [genericRow(file)])

    expect(fs.lstatSync(file).nlink).toBe(2)
    const result = read(home, id, file)
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("regular output file")
    expect(result.content[0].text).not.toContain("HARDLINK OUTPUT SECRET")
  })

  test("a hard-linked transcript cannot confirm this turn", () => {
    const home = tempRoot("hardlink-transcript")
    const id = "conv-hardlink-transcript"
    const file = spill(home, id, "TRANSCRIPT LINK SECRET\n")
    const log = transcript(home, id, [genericRow(file)])
    const extra = path.join(home, "extra-transcript.jsonl")
    try {
      fs.linkSync(log, extra)
    } catch {
      return
    }

    expect(fs.lstatSync(log).nlink).toBe(2)
    const result = read(home, id, file)
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("no tool result")
    expect(result.content[0].text).not.toContain("TRANSCRIPT LINK SECRET")
  })

  test("a junction at .system_generated or logs cannot confirm this turn", () => {
    const home = tempRoot("logs-link")
    const id = "conv-logs-link"
    const file = spill(home, id, "LOGS LINK SECRET\n")
    const generated = path.join(brainOf(home, id), ".system_generated")
    const logs = path.join(generated, "logs")
    const outsideLogs = path.join(home, "outside-logs")
    fs.mkdirSync(outsideLogs, { recursive: true })
    fs.writeFileSync(path.join(outsideLogs, "transcript_full.jsonl"), JSON.stringify(genericRow(file)) + "\n")
    fs.rmSync(logs, { recursive: true, force: true })
    try {
      fs.symlinkSync(outsideLogs, logs, process.platform === "win32" ? "junction" : "dir")
    } catch {
      return
    }

    const logsResult = read(home, id, file)
    expect(logsResult?.isError).toBe(true)
    expect(logsResult.content[0].text).not.toContain("LOGS LINK SECRET")

    const home2 = tempRoot("generated-link")
    const id2 = "conv-generated-link"
    const target = path.join(home2, "outside-generated")
    const outsideFile = path.join(target, "steps", "7", "output.txt")
    fs.mkdirSync(path.dirname(outsideFile), { recursive: true })
    fs.writeFileSync(outsideFile, "GENERATED LINK SECRET\n")
    const outsideLogs2 = path.join(target, "logs")
    fs.mkdirSync(outsideLogs2, { recursive: true })
    fs.writeFileSync(path.join(outsideLogs2, "transcript_full.jsonl"), JSON.stringify(genericRow(outsideFile)) + "\n")
    const conversation = brainOf(home2, id2)
    fs.mkdirSync(conversation, { recursive: true })
    const link = path.join(conversation, ".system_generated")
    try {
      fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
    } catch {
      return
    }

    const generatedResult = read(home2, id2, path.join(link, "steps", "7", "output.txt"))
    expect(generatedResult?.isError).toBe(true)
    expect(generatedResult.content[0].text).not.toContain("GENERATED LINK SECRET")
  })

  test("a bash read through the session HOME answers this conversation but rejects another", () => {
    const home = tempRoot("bash-session")
    const id = "conv-bash-session"
    const other = "conv-bash-other"
    const lines = ["own one", "own two"]
    const ownFile = spill(home, id, lines.join("\n") + "\n")
    const otherFile = spill(home, other, "BASH SESSION SECRET\n")
    transcript(home, id, [genericRow(ownFile)])
    transcript(home, other, [genericRow(otherFile)])
    const session = path.join(home, "session")
    fs.mkdirSync(path.join(session, ".gemini"), { recursive: true })
    const link = path.join(session, ".gemini", "antigravity-cli")
    try {
      fs.symlinkSync(accountAgy(home), link, process.platform === "win32" ? "junction" : "dir")
    } catch {
      return
    }
    const ownViaSession = path.join(link, "brain", id, ".system_generated", "steps", "7", "output.txt")
    const otherViaSession = path.join(link, "brain", other, ".system_generated", "steps", "7", "output.txt")
    const call = (file) => ({ name: "mcp_magpie_bash", arguments: { command: `cat '${file}'` } })

    const own = spilledForTurn(home, [{ name: "bash" }], call(ownViaSession), { conversationId: id, sessionHome: session, transcriptLine: 0 })
    expect(own?.isError).toBe(false)
    expect(own.content[0].text).toBe(lines.join("\n"))

    const rejected = spilledForTurn(home, [{ name: "bash" }], call(otherViaSession), { conversationId: id, sessionHome: session, transcriptLine: 0 })
    expect(rejected?.isError).toBe(true)
    expect(rejected.content[0].text).toContain("another conversation")
    expect(rejected.content[0].text).not.toContain("BASH SESSION SECRET")
  })

  test("on Windows paths, selectors and bash matching are case-insensitive", () => {
    if (process.platform !== "win32") return
    const home = tempRoot("windows-case")
    const id = "conv-windows-case"
    const other = "conv-windows-other"
    const lines = ["one", "two", "three", "four"]
    const ownFile = spill(home, id, lines.join("\n") + "\n")
    const otherFile = spill(home, other, "WINDOWS CASE SECRET\n")
    transcript(home, id, [genericRow(ownFile)])
    transcript(home, other, [genericRow(otherFile)])

    const lowerOwn = ownFile.toLowerCase()
    const lowerOther = otherFile.toLowerCase()
    const ownRead = read(home, id, lowerOwn)
    expect(ownRead?.isError).toBe(false)
    expect(ownRead.content[0].text).toBe(numbered(lines))

    const bashOwn = spilledForTurn(home, [{ name: "bash" }], { name: "mcp_magpie_bash", arguments: { command: `cat '${lowerOwn}'` } }, { conversationId: id, transcriptLine: 0 })
    expect(bashOwn?.isError).toBe(false)
    expect(bashOwn.content[0].text).toBe(lines.join("\n"))

    const otherRead = read(home, id, lowerOther)
    expect(otherRead?.isError).toBe(true)
    expect(otherRead.content[0].text).toContain("another conversation")
    expect(otherRead.content[0].text).not.toContain("WINDOWS CASE SECRET")

    const bashOther = spilledForTurn(home, [{ name: "bash" }], { name: "mcp_magpie_bash", arguments: { command: `cat '${lowerOther}'` } }, { conversationId: id, transcriptLine: 0 })
    expect(bashOther?.isError).toBe(true)
    expect(bashOther.content[0].text).toContain("another conversation")

    const upperSelector = read(home, id, `${ownFile.replace(/output\.txt$/, "Output.TXT")}:2-3`)
    expect(upperSelector?.isError).toBe(false)
    expect(upperSelector.content[0].text).toBe(numbered(lines).split("\n").slice(1, 3).join("\n"))
  })

  test("an unexpanded 8.3 short name is an explicit error, not a pass-through", () => {
    if (process.platform !== "win32") return
    const home = tempRoot("short-name")
    const id = "conv-short-name"
    const short = path.join(accountAgy(home), "brain", "other~1", ".system_generated", "steps", "7", "output.txt")

    const result = read(home, id, short)
    expect(result).not.toBeNull()
    expect(result?.isError).toBe(true)
    expect(result.content[0].text).toContain("8.3 short name")
  })
})

describe("text boundaries", () => {
  test("a non-positive limit is rejected; an empty file reads back empty", () => {
    const home = tempRoot("limit-empty")
    const id = "conv-limit-empty"
    const lines = ["one", "two"]
    const file = spill(home, id, lines.join("\n") + "\n")
    const empty = spill(home, id, "", "8")
    transcript(home, id, [genericRow(file, 7), genericRow(empty, 8)])

    for (const limit of [0, -1]) {
      const result = spilledForTurn(home, [{ name: "read" }], readCall(file, { limit }), { conversationId: id, transcriptLine: 0 })
      expect(result?.isError).toBe(true)
      expect(result.content[0].text).toContain("limit must be a positive number")
    }

    const result = read(home, id, empty)
    expect(result?.isError).toBe(false)
    expect(result.content[0].text).toBe("")
  })

  test("NUL bytes and invalid UTF-8 are explicit errors, not replacement text", () => {
    const home = tempRoot("encoding")
    const id = "conv-encoding"
    const binary = stepFile(home, id, "9")
    const gbk = stepFile(home, id, "10")
    fs.mkdirSync(path.dirname(binary), { recursive: true })
    fs.mkdirSync(path.dirname(gbk), { recursive: true })
    fs.writeFileSync(binary, Buffer.from([0x41, 0x00, 0x42, 0xff, 0xfe]))
    fs.writeFileSync(gbk, Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]))
    transcript(home, id, [genericRow(binary, 9), genericRow(gbk, 10)])

    const binaryResult = read(home, id, binary)
    expect(binaryResult?.isError).toBe(true)
    expect(binaryResult.content[0].text).toContain("NUL")
    expect(binaryResult.content[0].text).not.toContain("\uFFFD")

    const gbkResult = read(home, id, gbk)
    expect(gbkResult?.isError).toBe(true)
    expect(gbkResult.content[0].text).toContain("UTF-8")
    expect(gbkResult.content[0].text).not.toContain("\uFFFD")

    const bashBinary = spilledForTurn(home, [{ name: "bash" }], { name: "mcp_magpie_bash", arguments: { command: `cat '${binary}'` } }, { conversationId: id, transcriptLine: 0 })
    expect(bashBinary?.isError).toBe(true)
    expect(bashBinary.content[0].text).toContain("NUL")
  })
})
