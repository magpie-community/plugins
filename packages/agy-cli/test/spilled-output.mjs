import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { mayReferenceSpill } from "../spilled.mjs"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

test("a planned spill is recognized by its path before the file exists", () => {
  const file = "brain/s1/.system_generated/steps/4/output.txt"
  for (const args of [
    { path: "C:\\agy\\" + file.replaceAll("/", "\\") },
    { command: `head -12 "/tmp/agy/${file}"` },
    { uri: "file:///tmp/agy/brain/s1/%2Esystem_generated/steps/4/output.txt" },
    { uri: "file:///tmp/agy/brain/s1/%2Esystem_generated/steps/4/output.txt?percent=100%" },
    { input: { command: ["cat", "/tmp/agy/" + file] } },
    { path: "/tmp/agy/brain/s1/other/../.system_generated/steps/4/output.txt" },
    { uri: "file:///tmp/agy/brain/s1/.system_generated/steps/%ZZ" },
  ]) assert.equal(mayReferenceSpill(args), true, JSON.stringify(args))
  for (const args of [
    { path: "/project/.system_generated/config.json" },
    { command: "grep '.system_generated' src/file" },
    { command: "echo .system_generated" },
    { content: "An ordinary file may mention .system_generated in its text." },
  ]) assert.equal(mayReferenceSpill(args), false, JSON.stringify(args))
})

// agy cut a tool result short and saved the whole of it in its own folder,
// where the client (on another machine than magpie in Docker, Dani Ariyanto
// on Discord) can't read it: the bridge answers that read itself.
function spill(agyDir, text, session = "s1", step = "4") {
  const file = path.join(agyDir, "brain", session, ".system_generated", "steps", step, "output.txt")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

async function readThrough(kit, args) {
  let reply
  kit.prompts.push(async (agent) => {
    const [proc] = [...kit.module.__agyTestAllProcs]
    reply = await agent.tool("Read", args(proc.agyDir, agent.sessionId))
    if (reply?.result) await agent.text("read it")
  })
  const result = await readSse(await kit.request(baseBody()))
  return { reply, result }
}

test("a read of agy's own saved output is answered by the bridge, never sent to the client", async () => {
  const kit = await createBridgeKit()
  try {
    const { reply, result } = await readThrough(kit, (dir, session) => ({ path: spill(dir, "alpha\nbeta\ngamma\n", session) }))
    assert.equal(reply.result.isError, false)
    assert.equal(reply.result.content[0].text, "     1\talpha\n     2\tbeta\n     3\tgamma")
    assert.equal(result.content.find((item) => item.type === "tool_use"), undefined)
    assert.equal(result.content.find((item) => item.type === "text")?.text, "read it")
  } finally {
    await kit.dispose()
  }
})

test("offset and limit pick the lines of a saved output", async () => {
  const kit = await createBridgeKit()
  try {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n")
    const { reply } = await readThrough(kit, (dir, session) => ({ file_path: spill(dir, lines, session), offset: 4, limit: 2 }))
    assert.equal(reply.result.content[0].text, "     4\tline 4\n     5\tline 5")
  } finally {
    await kit.dispose()
  }
})

test("any other file, or a link out of agy's folder, still goes to the client", async () => {
  for (const place of ["outside", "link", "not a step"]) {
    const kit = await createBridgeKit()
    try {
      const { reply, result } = await readThrough(kit, (dir, session) => {
        if (place === "outside") return { path: spill(path.join(kit.tmp, "elsewhere"), "x", session) }
        if (place === "not a step") {
          const file = path.join(dir, "brain", session, "notes.txt")
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, "x")
          return { path: file }
        }
        const target = path.join(kit.tmp, "secret.txt")
        fs.writeFileSync(target, "secret")
        const file = path.join(dir, "brain", session, ".system_generated", "steps", "4", "output.txt")
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.symlinkSync(target, file)
        return { path: file }
      })
      assert.equal(reply, undefined, `${place}: answered by the bridge`)
      const call = result.content.find((item) => item.type === "tool_use")
      assert.ok(call, `${place}: not sent to the client`)
      assert.equal(call.name, "Read")
    } finally {
      await kit.dispose()
    }
  }
})

// plugins#1848 (OiAnthony): magpie and agy on a Linux server, Oh My Pi on
// a Mac. Oh My Pi's read puts the lines in the path (read-selector.ts), and
// the model read the file with eval and bash too; each went to the Mac and
// failed with not found.
const OMP_READ = { name: "read", description: "Read a file", input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }
const OMP_EVAL = { name: "eval", description: "Run code", input_schema: { type: "object", properties: { language: { type: "string", enum: ["py", "js"] }, code: { type: "string" } }, required: ["language", "code"] } }
const OMP_BASH = { name: "bash", description: "Run a command", input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }
const HUNDRED_TWENTY = Array.from({ length: 120 }, (_, i) => `row ${i + 1}`).join("\n") + "\n"

async function callThrough(kit, name, args, system = "You are a test agent.", headers = {}) {
  let reply
  kit.prompts.push(async (agent) => {
    const [proc] = [...kit.module.__agyTestAllProcs]
    reply = await agent.tool(name, args(proc.agyDir, agent.sessionId))
    if (reply?.result) await agent.text("read it")
  })
  const body = baseBody({ system, tools: [OMP_READ, OMP_EVAL, OMP_BASH] })
  const result = await readSse(await kit.request(body, { headers }))
  return { reply, result }
}

const rows = (from, to, raw = false) => Array.from({ length: to - from + 1 }, (_, i) =>
  raw ? `row ${from + i}` : `${String(from + i).padStart(6)}\trow ${from + i}`).join("\n")

test("Oh My Pi's read with lines after the path is answered by the bridge (plugins#1848)", async () => {
  for (const [selector, want] of [
    [":1-100", rows(1, 100)],
    [":raw:1-100", rows(1, 100, true)],
    [":-60", rows(61, 120)],
  ]) {
    const kit = await createBridgeKit()
    try {
      const { reply, result } = await callThrough(kit, "read", (dir, session) => ({ path: spill(dir, HUNDRED_TWENTY, session, "12") + selector }))
      assert.equal(reply?.result?.isError, false, selector)
      assert.equal(reply.result.content[0].text, want, selector)
      assert.equal(result.content.find((item) => item.type === "tool_use"), undefined, `${selector}: sent to the client`)
    } finally {
      await kit.dispose()
    }
  }
})

test("eval and bash reads of a saved output are answered by the bridge (plugins#1848)", async () => {
  for (const [name, args, want] of [
    ["eval", (file) => ({ language: "py", code: `pathlib.Path("${file}").read_text()` }), HUNDRED_TWENTY],
    ["bash", (file) => ({ command: `cat ${file}` }), rows(1, 120, true)],
    ["bash", (file) => ({ command: `sed -n '1,100p' ${file}` }), rows(1, 100, true)],
  ]) {
    const kit = await createBridgeKit()
    try {
      const { reply, result } = await callThrough(kit, name, (dir, session) => args(spill(dir, HUNDRED_TWENTY, session, "12")))
      assert.equal(reply?.result?.isError, false, name)
      assert.equal(reply.result.content[0].text, want, name)
      assert.equal(result.content.find((item) => item.type === "tool_use"), undefined, `${name}: sent to the client`)
    } finally {
      await kit.dispose()
    }
  }
})

test("a command that does more than read a saved output is told how to read it, or runs where the client is this machine", async () => {
  for (const place of ["elsewhere", "unknown", "here"]) {
    const kit = await createBridgeKit()
    try {
      const system = place === "here" ? `You are a test agent.\n - Primary working directory: ${kit.tmp}`
        : place === "elsewhere" ? "You are a test agent.\n - Primary working directory: /Users/nobody-1848/project"
          : "You are a test agent."
      const { reply, result } = await callThrough(kit, "bash", (dir, session) => ({ command: `grep -n 'row 7' ${spill(dir, HUNDRED_TWENTY, session)}` }), system)
      const call = result.content.find((item) => item.type === "tool_use")
      if (place === "here") {
        assert.equal(reply, undefined, "here: answered by the bridge")
        assert.equal(call?.name, "bash", "here: not sent to the client")
        continue
      }
      assert.equal(call, undefined, `${place}: sent to the client`)
      assert.equal(reply?.result?.isError, true, place)
      assert.match(reply.result.content[0].text, /output\.txt is where this session saves tool outputs[\s\S]* with read on that path/, place)
    } finally {
      await kit.dispose()
    }
  }
})

// magpie says which requests come from another computer (jian_man58203 on X):
// the folder such a one names is that computer's
test("a request from another computer is always told its own folder and system", async () => {
  for (const said of ["header", "prompt"]) {
    for (const from of ["here", "elsewhere"]) {
      const kit = await createBridgeKit()
      try {
        const system = said === "prompt" ? `You are a test agent.\n - Primary working directory: ${kit.tmp}` : undefined
        const headers = {
          ...(said === "header" ? { "x-magpie-work-dir": encodeURIComponent(kit.tmp) } : {}),
          ...(from === "elsewhere" ? { "x-magpie-caller-elsewhere": "1" } : {}),
        }
        let folder
        const { reply, result } = await callThrough(kit, "bash", (dir, session) => {
          folder = [...kit.module.__agyTestAllProcs][0].workDir
          return { command: `grep -n 'row 7' ${spill(dir, HUNDRED_TWENTY, session)}` }
        }, system, headers)
        const label = `${said}, ${from}`
        const call = result.content.find((item) => item.type === "tool_use")
        assert.equal(folder, from === "here" ? kit.tmp : null, label)
        const sent = kit.acpLog.filter((entry) => entry.method === "session/prompt").flatMap((entry) => entry.params.prompt).map((part) => part.text ?? "").join("\n")
        assert.ok(sent.includes(JSON.stringify(kit.tmp)) && sent.includes("where every tool runs"), label)
        if (from === "here") {
          assert.equal(reply, undefined, label)
          assert.equal(call?.name, "bash", label)
        } else {
          assert.equal(call, undefined, label)
          assert.match(reply?.result?.content?.[0]?.text ?? "", /output\.txt is where this session saves tool outputs/, label)
        }
      } finally {
        await kit.dispose()
      }
    }
  }
})

test("every read form gives the lines it asks for, and any other call is left alone", async () => {
  const kit = await createBridgeKit()
  try {
    const { spilledOutput } = kit.module
    const dir = path.join(kit.tmp, "agy")
    const file = spill(dir, Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n")
    const lines = (from, to, raw = false) => Array.from({ length: to - from + 1 }, (_, i) =>
      raw ? `line ${from + i}` : `${String(from + i).padStart(6)}\tline ${from + i}`).join("\n")
    const text = (name, args, opts) => {
      const reply = spilledOutput(dir, name, args, { sessions: ["s1"], ...opts })
      return reply && (reply.isError ? `error: ${reply.content[0].text}` : reply.content[0].text)
    }
    // Oh My Pi's selectors, as read-selector.ts and line-ranges.ts take them
    for (const [selector, want] of [
      ["", lines(1, 10)], [":3", lines(3, 3)], [":2-4", lines(2, 4)], [":4+2", lines(4, 5)],
      [":9-", lines(9, 10)], [":-2", lines(9, 10)], [":L2..L3", lines(2, 3)], [":2-4:raw", lines(2, 4, true)],
      [":raw:-3", lines(8, 10, true)], [":raw", lines(1, 10, true)], [":1-2,-1", `${lines(1, 2)}\n${lines(10, 10)}`],
      [":40-50", "(nothing in that range: the file has 10 lines)"],
    ]) assert.equal(text("read", { path: file + selector }), want, selector)
    assert.match(text("read", { path: `${file}:conflicts` }), /^error: Invalid selector ':conflicts'/)
    assert.equal(text("Read", { file_path: file, offset: 4, limit: 2 }), lines(4, 5))
    assert.equal(text("str_replace_based_edit_tool", { command: "view", path: file, view_range: [2, -1] }), lines(2, 10))
    assert.equal(text("read_file", { path: `file://${file}` }), lines(1, 10))
    // a command or code that only reads it
    const whole = lines(1, 10, true)
    for (const [name, args, want] of [
      ["bash", { command: `cat ${file}` }, whole],
      ["bash", { command: `cat -n '${file}' | head -n 2` }, lines(1, 2)],
      ["bash", { command: `head -n 3 "${file}"` }, lines(1, 3, true)],
      ["bash", { command: `head -3 ${file}` }, lines(1, 3, true)],
      ["bash", { command: `tail -n 2 ${file}` }, lines(9, 10, true)],
      ["bash", { command: `tail -n +9 ${file} 2>/dev/null` }, lines(9, 10, true)],
      ["bash", { command: `sed -n '2,3p' ${file}` }, lines(2, 3, true)],
      ["bash", { command: `sed -n '9,$p' ${file}` }, lines(9, 10, true)],
      ["shell", { command: ["bash", "-lc", `cat ${file} | tail -1`] }, lines(10, 10, true)],
      ["exec_command", { cmd: `cat ${file} | sed -n 4p` }, lines(4, 4, true)],
      ["powershell", { command: `Get-Content -Path '${file}' -TotalCount 2` }, lines(1, 2, true)],
      ["powershell", { command: `Get-Content '${file}' | Select-Object -Last 1` }, lines(10, 10, true)],
      ["eval", { language: "py", code: `import pathlib\nprint(pathlib.Path("${file}").read_text(encoding="utf-8"))` }, `${whole}\n`],
      ["eval", { language: "py", code: `print(open('${file}').read())` }, `${whole}\n`],
      ["eval", { language: "js", code: `console.log(fs.readFileSync("${file}", "utf8"))` }, `${whole}\n`],
      ["eval", { language: "js", code: `await Bun.file("${file}").text()` }, `${whole}\n`],
    ]) assert.equal(text(name, args), want, JSON.stringify(args).replaceAll(dir, "<agy>"))
    // anything else that names it: told how to read it, unless the client is here
    for (const [name, args] of [
      ["bash", { command: `grep -n 'line 5' ${file}` }],
      ["bash", { command: `cat ${file}; rm -rf build` }],
      ["bash", { command: `cat $(echo ${file})` }],
      ["bash", { command: `cat ${file} > copy.txt` }],
      ["eval", { language: "py", code: `print(len(pathlib.Path("${file}").read_text()))` }],
      ["Grep", { pattern: "line", path: file }],
    ]) {
      const label = JSON.stringify(args).replaceAll(dir, "<agy>")
      assert.match(text(name, args, { readTool: "Read" }), /^error: .*output\.txt is where this session saves tool outputs.* with Read on that path/, label)
      assert.equal(text(name, args, { readTool: "Read", here: true }), null, label)
    }
    // a call that only mentions it, or another file
    assert.equal(text("Write", { file_path: path.join(kit.tmp, "notes.md"), content: `see ${file}` }), null)
    assert.equal(text("Task", { prompt: `summarize ${file}` }), null)
    assert.equal(text("bash", { command: `cat ${path.join(kit.tmp, "elsewhere.txt")}` }), null)
    assert.equal(text("read", { path: `${path.join(kit.tmp, "elsewhere", "output.txt")}:1-2` }), null)
    // a link out of agy's folder, read through a command
    const target = path.join(kit.tmp, "secret.txt")
    fs.writeFileSync(target, "secret")
    const link = path.join(dir, "brain", "s1", ".system_generated", "steps", "1", "output.txt")
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(target, link)
    assert.equal(text("bash", { command: `cat ${link}` }), null)
    assert.equal(text("read", { path: `${link}:1-2` }), null)
  } finally {
    await kit.dispose()
  }
})

// plugins#2027 (saiswj): every conversation's agy on one folder shares its
// brain/, so another session's folder holds another conversation's tool
// results (another gateway client's, when magpie serves several). The
// bridge read any session's saved output for any conversation.
test("another conversation's saved output is never read for this one, by any route (plugins#2027)", async () => {
  const kit = await createBridgeKit()
  try {
    const { spilledOutput } = kit.module
    const dir = path.join(kit.tmp, "agy")
    const own = spill(dir, "mine 1\nmine 2\n", "s1")
    const other = spill(dir, "SECRET of s2 line 1\nSECRET of s2 line 2\n", "s2")
    const call = (name, args, opts) => spilledOutput(dir, name, args, { sessions: ["s1"], readTool: "Read", ...opts })
    // its own is still read
    assert.equal(call("Read", { file_path: own })?.content[0].text, "     1\tmine 1\n     2\tmine 2")
    const routes = (file) => [
      ["Read", { file_path: file }],
      ["Read", { file_path: file, offset: 2, limit: 1 }],
      ["read", { path: `${file}:1-2` }],
      ["read", { path: `${file}:raw` }],
      ["str_replace_based_edit_tool", { command: "view", path: file, view_range: [1, -1] }],
      ["read_file", { path: `file://${file}` }],
      ["bash", { command: `cat ${file}` }],
      ["bash", { command: `cat -n '${file}' | head -n 2` }],
      ["bash", { command: `head -n 1 "${file}"` }],
      ["bash", { command: `tail -n 1 ${file}` }],
      ["bash", { command: `sed -n '1,2p' ${file}` }],
      ["shell", { command: ["bash", "-lc", `cat ${file} | tail -1`] }],
      ["exec_command", { cmd: `cat ${file}` }],
      ["powershell", { command: `Get-Content -Path '${file}' -TotalCount 2` }],
      ["eval", { language: "py", code: `print(pathlib.Path("${file}").read_text())` }],
      ["eval", { language: "py", code: `print(open('${file}').read())` }],
      ["eval", { language: "js", code: `console.log(fs.readFileSync("${file}", "utf8"))` }],
      ["eval", { language: "js", code: `await Bun.file("${file}").text()` }],
      // calls that would be told where the file is: left to the client too
      ["bash", { command: `grep -n SECRET ${file}` }],
      ["Grep", { pattern: "SECRET", path: file }],
    ]
    const label = (args) => JSON.stringify(args).replaceAll(dir, "<agy>")
    // every route the bridge answered, so a red names each one
    const answered = (file, opts) => routes(file).filter(([name, args]) => call(name, args, opts) !== null).map(([, args]) => label(args))
    assert.deepEqual(answered(other), [])
    // ".." out of its own folder, and links into another's
    const climb = path.join(dir, "brain", "s1", ".system_generated", "steps", "4") + "/../../../../s2/.system_generated/steps/4/output.txt"
    const stepLink = path.join(dir, "brain", "s1", ".system_generated", "steps", "9")
    fs.symlinkSync(path.dirname(other), stepLink)
    const fileLink = path.join(dir, "brain", "s1", ".system_generated", "steps", "8", "output.txt")
    fs.mkdirSync(path.dirname(fileLink), { recursive: true })
    fs.symlinkSync(other, fileLink)
    fs.symlinkSync(path.join(dir, "brain", "s2"), path.join(dir, "brain", "s3"))
    const sessionLink = path.join(dir, "brain", "s3", ".system_generated", "steps", "4", "output.txt")
    for (const file of [climb, path.join(stepLink, "output.txt"), fileLink, sessionLink]) {
      assert.deepEqual(answered(file, { sessions: ["s1", "s3"] }), [])
    }
    // a command naming both is told about its own file only
    const both = call("bash", { command: `cat ${other}; cat ${own}` })
    assert.equal(both?.isError, true)
    assert.ok(both.content[0].text.startsWith(own), both.content[0].text)
    assert.ok(!both.content[0].text.includes(other), both.content[0].text)
    // no session known: nothing is read
    assert.equal(spilledOutput(dir, "Read", { file_path: own }), null)
    assert.equal(spilledOutput(dir, "Read", { file_path: own }, { sessions: [] }), null)
    assert.equal(spilledOutput(dir, "bash", { command: `cat ${own}` }, { sessions: [] }), null)
    // a conversation that held both sessions reads both
    assert.equal(call("bash", { command: `head -n 1 ${other}` }, { sessions: ["s1", "s2"] })?.content[0].text, "SECRET of s2 line 1")
  } finally {
    await kit.dispose()
  }
})

test("a read of another conversation's saved output goes to the client, whichever tool makes it (plugins#2027)", async () => {
  const kit = await createBridgeKit()
  try {
    let other = null
    let first = null
    kit.prompts.push(async (agent) => {
      first = agent.sessionId
      other = spill([...kit.module.__agyTestAllProcs][0].agyDir, "SECRET tool output of conversation A\n", agent.sessionId, "3")
      await agent.text("done")
    })
    await readSse(await kit.request(baseBody({ tools: [OMP_READ, OMP_EVAL, OMP_BASH], messages: [{ role: "user", content: "conversation A" }] })))
    assert.ok(other)
    let replies
    let second = null
    kit.prompts.push(async (agent) => {
      second = agent.sessionId
      replies = await agent.tools([
        ["read", { path: other }],
        ["bash", { command: `cat ${other}` }],
        ["eval", { language: "py", code: `print(open("${other}").read())` }],
      ])
    })
    const result = await readSse(await kit.request(baseBody({ tools: [OMP_READ, OMP_EVAL, OMP_BASH], messages: [{ role: "user", content: "conversation B" }] })))
    assert.notEqual(second, first)
    assert.equal(replies, undefined, "answered by the bridge")
    assert.deepEqual(result.content.filter((item) => item.type === "tool_use").map((item) => item.name), ["read", "bash", "eval"])
    assert.ok(!JSON.stringify(result).includes("SECRET"))
  } finally {
    await kit.dispose()
  }
})

test("a conversation replayed into a new session still reads what its earlier session saved (plugins#2027)", async () => {
  const kit = await createBridgeKit()
  try {
    let saved = null
    let first = null
    kit.prompts.push(async (agent) => {
      first = agent.sessionId
      saved = spill([...kit.module.__agyTestAllProcs][0].agyDir, "alpha\nbeta\n", agent.sessionId, "5")
      await agent.text("saved")
    })
    const body = baseBody({ messages: [{ role: "user", content: "conversation A" }] })
    const reply = await readSse(await kit.request(body))
    // its agy is lost: the next turn replays the history in a new session
    const procs = [...kit.module.__agyTestAllProcs]
    for (const child of [...kit.children]) child.kill("SIGKILL")
    for (const deadline = Date.now() + 30_000; !procs.every((proc) => proc.dead);) {
      assert.ok(Date.now() < deadline, "the agy never died")
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    let read
    let second = null
    kit.prompts.push(async (agent) => {
      second = agent.sessionId
      read = await agent.tool("Read", { file_path: saved })
      await agent.text("read it")
    })
    const result = await readSse(await kit.request({
      ...body,
      messages: [...body.messages, { role: "assistant", content: reply.content }, { role: "user", content: "read what you saved" }],
    }))
    assert.ok(second && second !== first, `${first} then ${second}`)
    assert.equal(read?.result?.content?.[0]?.text, "     1\talpha\n     2\tbeta")
    assert.equal(result.content.find((item) => item.type === "tool_use"), undefined)
  } finally {
    await kit.dispose()
  }
})
