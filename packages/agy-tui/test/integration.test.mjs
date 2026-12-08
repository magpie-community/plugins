import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { AgyTuiPlugin, handle, modelEntry, settled, tokenFile } from "../index.mjs"
import { officeToText } from "../office.mjs"
import { SCRIPTS } from "./fixtures/step-source.mjs"

const fixture = (name) => JSON.parse(fs.readFileSync(new URL("./fixtures/messages/" + name + ".json", import.meta.url)))
const droppedMarker = "[attachment application/pdf: appendix.pdf]"
const droppedToolNote = '[The tool\'s result contained a PDF "appendix.pdf", but its content did not reach this session. If it is in the workspace, read it with your tools; otherwise ask the user to paste it or give its path.]'
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-wire-test-")))
const home = path.join(root, "account")
const record = path.join(root, "helper")
const read = (suffix = "") => JSON.parse(fs.readFileSync(record + suffix))
const starts = () => fs.existsSync(record + ".starts") ? fs.readFileSync(record + ".starts", "utf8").trim().split("\n").length : 0
const helper = new URL("./fake-tui-helper.mjs", import.meta.url).href
const inspectHook = 'require("node:fs").writeFileSync(process.env.FAKE_TUI_RECORD + ".gate", JSON.stringify(Object.entries(process.env).filter(([key]) => key.startsWith("MAGPIE_AGY_HOOK_ALLOWED_")).map(([,value]) => value)))'
const runtime = { agyPath: Bun.which("git"), helper: [process.execPath, "-e", inspectHook + "; await import(" + JSON.stringify(helper) + ")"], fetchEnabled: false }
const saved = new Map()
function env(key, value) {
  if (!saved.has(key)) saved.set(key, process.env[key])
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
const ask = (body, route = "/messages", init = {}) => handle(home, "agy-tui://local" + route, { method: "POST", body: JSON.stringify(body), ...init }, runtime)
const whole = async (body) => {
  const response = await ask({ ...body, stream: false })
  const result = await response.json()
  if (response.status !== 200) throw Error(JSON.stringify(result))
  return result
}

beforeAll(() => {
  if (!runtime.agyPath) throw Error("git is required only as an offline --version/--help stand-in")
  fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
  fs.writeFileSync(tokenFile(home), "fake")
  env("FAKE_TUI_RECORD", record)
  env("AGY_TUI_SPARES", "1")
  env("AGY_TUI_REQUIRE_CALLER", "0")
  env("AGY_TUI_KEEP", undefined)
  env("FAKE_TUI_CALL", undefined)
})
afterAll(async () => {
  await settled()
  for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

test("both wire routes authenticate and reject shapes before making a terminal", async () => {
  const before = starts()
  for (const name of ["audio", "hosted-tool"]) {
    const res = await ask(fixture(name))
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Shape-Refused")).toBe("1")
    expect((await res.json()).type).toBe("error")
  }
  const chat = await ask(fixture("hosted-tool"), "/v1/chat/completions")
  expect(chat.status).toBe(400)
  expect(chat.headers.get("X-Magpie-Shape-Refused")).toBe("1")
  for (const route of ["/messages", "/chat/completions"]) {
    const res = await handle(null, "agy-tui://local" + route, { body: "not-json" })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  }
  expect((await ask({}, "/other/messages")).status).toBe(404)
  expect((await ask({}, "/other/chat/completions")).status).toBe(404)
  expect((await ask({}, "/messages", { method: "GET" })).status).toBe(405)
  expect(starts()).toBe(before)
})

test("JSON and live SSE carry the same answer without Chat chunks", async () => {
  const pieces = SCRIPTS.text.filter((event) => event.kind === "text").map((event) => event.delta)
  env("FAKE_TUI_STREAM", JSON.stringify(pieces))
  const json = await whole(fixture("text-json"))
  expect(json.type).toBe("message")
  expect(json.stop_reason).toBe("end_turn")
  expect(json.content).toEqual([{ type: "text", text: pieces.join("") }])
  const res = await ask(fixture("text-stream"), "/v1/messages?beta=true")
  expect(res.headers.get("content-type")).toContain("text/event-stream")
  const raw = await res.text()
  const events = raw.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)))
  expect(events[0].type).toBe("message_start")
  expect(events.at(-1).type).toBe("message_stop")
  expect(events.filter((event) => event.delta?.type === "text_delta").map((event) => event.delta.text).join("")).toBe(json.content[0].text)
  expect(raw).not.toContain("[DONE]")
  env("FAKE_TUI_STREAM", undefined)
}, 30000)

test("PDF and two client calls share only the waiting logical turn; the next turn starts clean", async () => {
  const body = fixture("pdf-new-turn")
  const batch = SCRIPTS.toolBatch.find((event) => event.kind === "tools").calls
  env("FAKE_TUI_CALL", JSON.stringify(batch.map(({ name, input }) => ({ name, arguments: input }))))
  const before = starts()
  const first = await whole(body)
  expect(first.stop_reason).toBe("tool_use")
  const calls = first.content.filter((block) => block.type === "tool_use")
  expect(calls.map(({ name, input }) => ({ name, input }))).toEqual(batch.map(({ name, input }) => ({ name, input })))
  const launch = read()
  const settings = JSON.parse(launch.args[launch.args.indexOf("--settings") + 1])
  expect(settings.agentMode).toBe("")
  expect(settings.permissions.deny).toEqual(["write_file(*)", "command(*)", "execute_url(*)"])
  expect(settings.permissions.allow).toContain("mcp(magpie/*)")
  const pdf = settings.permissions.allow.find((rule) => rule.startsWith("read_file(")).slice(10, -1)
  expect(fs.readFileSync(pdf).toString("base64")).toBe(body.messages[0].content[0].source.data)
  expect(launch.agentsMd).toContain(pdf)
  const hook = fs.readFileSync(path.join(launch.dir, ".agents", process.platform === "win32" ? "tool-gate.cmd" : "hooks.json"), "utf8")
  if (process.platform === "win32") {
    expect(hook).toContain("%MAGPIE_AGY_HOOK_ALLOWED_1%")
    expect(read(".gate").sort()).toEqual(["mcp_magpie_*", "read_file=" + pdf].sort())
  } else {
    expect(hook).toContain("read_file=")
    expect(hook).toContain("mcp_magpie_")
  }
  env("FAKE_TUI_CALL", undefined)
  const resultBlocks = calls.toReversed().map(({ id }) => ({ type: "tool_result", tool_use_id: id, content: "external result " + id }))
  resultBlocks[0].content += " " + droppedMarker
  const answer = await whole({ ...body, messages: [...body.messages, { role: "assistant", content: first.content }, { role: "user", content: resultBlocks }] })
  expect(answer.stop_reason).toBe("end_turn")
  expect(answer.content.at(-1).text).toContain("after the tool")
  expect(read(".results").map(({ id, content }) => [id, content])).toEqual(resultBlocks.map((block) => [block.tool_use_id, block.content.replace(droppedMarker, droppedToolNote)]))
  expect(starts()).toBe(before + 1)
  await settled()
  expect(fs.existsSync(launch.dir)).toBe(false)
  const next = await whole(fixture("pdf-history"))
  expect(next.stop_reason).toBe("end_turn")
  expect(next.usage).toMatchObject({ output_tokens: 1, magpie_cache_unknown: true })
  const fresh = read()
  expect(fresh.dir).not.toBe(launch.dir)
  expect(fresh.files.some((file) => file.endsWith(".pdf"))).toBe(false)
  expect(JSON.parse(fresh.args[fresh.args.indexOf("--settings") + 1]).permissions.deny).toContain("read_file(*)")
  expect(read(".turn").prompt).toContain("not readable in this turn")
  expect(starts()).toBe(before + 2)
}, 45000)


test("PDF bypasses a live spare that the next ordinary Chat request can still use", async () => {
  await settled()
  env("AGY_TUI_SPARES", "1")
  const chat = { model: "gemini-4-hydrogen", messages: [{ role: "user", content: "warm the plain terminal" }] }
  const before = starts()
  const plain = await ask(chat, "/chat/completions")
  expect(plain.status).toBe(200)
  await plain.json()
  const old = read(".turn").pid
  const deadline = Date.now() + 5000
  while (starts() < before + 2 && Date.now() < deadline) await Bun.sleep(25)
  const candidates = fs.readFileSync(record + ".starts", "utf8").trim().split("\n").slice(before).map((raw) => JSON.parse(raw).pid)
  expect(candidates).toHaveLength(2)
  const spare = candidates.find((pid) => pid !== old)
  const pdf = fixture("pdf-new-turn")
  delete pdf.tools
  await whole(pdf)
  expect(candidates).not.toContain(read(".turn").pid)
  expect(starts()).toBe(before + 3)
  env("AGY_TUI_SPARES", "0")
  expect((await ask(chat, "/chat/completions")).status).toBe(200)
  expect(read(".turn").pid).toBe(spare)
  env("AGY_TUI_SPARES", "1")
}, 30000)

test("parked turn rejects a larger PDF grant even if the merged history is identical", async () => {
  const body = fixture("pdf-new-turn")
  const [pdf, question] = body.messages[0].content
  body.messages = [{ role: "user", content: [pdf] }, { role: "user", content: [pdf, question] }]
  env("FAKE_TUI_CALL", JSON.stringify({ name: "exec_command", arguments: { cmd: "fixture" } }))
  try {
    const first = await whole(body)
    const call = first.content.find((block) => block.type === "tool_use")
    expect(call.name).toBe("exec_command")
    const before = starts()
    env("FAKE_TUI_CALL", undefined)
    const reply = await whole({ ...body, messages: [
      { role: "user", content: [pdf, pdf, question] },
      { role: "assistant", content: first.content },
      { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "already ran" }] },
    ] })
    expect(starts()).toBe(before + 1)
    expect(reply.content.at(-1).text).toBe("the fake's answer")
    expect(read(".turn").prompt).toContain("already ran")
    expect(read().files.some((file) => file.endsWith(".pdf"))).toBe(false)
  } finally { env("FAKE_TUI_CALL", undefined) }
}, 15000)

test("a PDF returned to a parked call cold-replays the call and grants only the new exact file", async () => {
  const body = fixture("pdf-new-turn")
  const pdf = body.messages[0].content[0]
  body.messages = [{ role: "user", content: "Read the returned PDF." }]
  env("FAKE_TUI_CALL", JSON.stringify({ name: "exec_command", arguments: { cmd: "fixture" } }))
  try {
    const first = await whole(body)
    const call = first.content.find((block) => block.type === "tool_use")
    const old = read(), before = starts()
    env("FAKE_TUI_CALL", undefined)
    env("FAKE_TUI_CHECK_PDF", "1")
    const reply = await whole({ ...body, messages: [...body.messages, { role: "assistant", content: first.content },
      { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: [pdf, { type: "text", text: droppedMarker }] }] }] })
    const fresh = read(), turn = read(".turn")
    expect(reply.content.at(-1).text).toBe("the fake's answer")
    expect(starts()).toBe(before + 1)
    expect(fresh.dir).not.toBe(old.dir)
    expect(turn.conversation).toBeNull()
    const files = fresh.files.filter((file) => file.endsWith(".pdf"))
    expect(files).toHaveLength(1)
    const file = path.join(fresh.dir, files[0])
    const settings = JSON.parse(fresh.args[fresh.args.indexOf("--settings") + 1])
    expect(settings.agentMode).toBe("")
    expect(settings.permissions.allow).toEqual(["mcp(magpie/*)", "read_file(" + file + ")"])
    expect(fresh.pdfGate.map(([decision]) => decision.decision)).toEqual(["allow", "deny"])
    expect(turn.prompt).toContain(call.name)
    expect(turn.prompt).toContain("[PDF attachment: " + file + "]")
    expect(turn.prompt).toContain(droppedToolNote)
    expect(turn.prompt).not.toContain(droppedMarker)
  } finally {
    env("FAKE_TUI_CALL", undefined)
    env("FAKE_TUI_CHECK_PDF", undefined)
  }
}, 20000)

test("forced choice and JSON format add a prompt, not a retry or a rewritten answer", async () => {
  const before = starts()
  const base = fixture("text-stream")
  const tools = ["alpha", "beta"].map((name) => ({ name, input_schema: { type: "object" } }))
  const schema = { type: "object", properties: { ok: { type: "boolean" } } }
  const body = { ...base, tools, tool_choice: { type: "tool", name: "beta" }, output_config: { format: { type: "json_schema", schema } } }
  const gate = record + ".forced-stream"
  env("FAKE_TUI_STREAM", JSON.stringify(["first words", " then the rest"]))
  env("FAKE_TUI_RELEASE", gate)
  try {
    const res = await handle(home, "agy-tui://local/messages", { body: JSON.stringify(body), signal: AbortSignal.timeout(12000) }, { ...runtime, fetchEnabled: true })
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    let answer = "", finish
    for await (const bytes of res.body) {
      const events = new TextDecoder().decode(bytes).split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)))
      for (const event of events) {
        if (event.delta?.type === "text_delta") {
          answer += event.delta.text
          if (answer === "first words") fs.writeFileSync(gate, "")
        }
        if (event.type === "message_delta") finish = event.delta.stop_reason
      }
    }
    expect(answer).toBe("first words then the rest")
    expect(finish).toBe("end_turn")
    expect(read().tools.map((tool) => tool.name)).toEqual(["beta"])
    expect(read().agentsMd).toContain("zipfile")
    expect(read(".turn").prompt).toContain("Call the declared tool beta before answering.")
    expect(read(".turn").prompt.endsWith(JSON.stringify(schema))).toBe(true)
    expect(starts()).toBe(before + 1)
  } finally {
    fs.writeFileSync(gate, "")
    env("FAKE_TUI_STREAM", undefined)
    env("FAKE_TUI_RELEASE", undefined)
  }
}, 15000)

test("a visible stop before a tool call ends the response rather than parking the helper", async () => {
  const body = { ...fixture("text-json"), tools: fixture("pdf-new-turn").tools, stop_sequences: ["look."] }
  env("FAKE_TUI_CALL", JSON.stringify({ name: "exec_command", arguments: { cmd: "fixture" } }))
  try {
    const reply = await whole(body)
    expect(reply).toMatchObject({ stop_reason: "stop_sequence", stop_sequence: "look." })
    expect(reply.content).toEqual([{ type: "text", text: "Let me " }])
    const { dir } = read(), before = starts()
    const deadline = Date.now() + 5000
    while (fs.existsSync(dir) && Date.now() < deadline) await Bun.sleep(25)
    expect(fs.existsSync(dir)).toBe(false)
    env("FAKE_TUI_CALL", undefined)
    const next = await whole({ ...body, messages: [...body.messages, { role: "assistant", content: reply.content }, { role: "user", content: "continue" }] })
    expect(next.stop_reason).toBe("end_turn")
    expect(starts()).toBe(before + 1)
    expect(read(".turn").conversation).toBeNull()
    expect(read(".turn").prompt).toContain("Let me")
  } finally { env("FAKE_TUI_CALL", undefined) }
}, 20000)

test("required Chat and declared hosted fetch offer only tools eligible for that choice", async () => {
  const base = fixture("text-json")
  const rt = { ...runtime, fetchEnabled: true }
  env("AGY_TUI_SPARES", "0")
  env("FAKE_TUI_WORKSPACE_METADATA", "1")
  try {
    const tools = ["alpha", "beta"].map((name) => ({ type: "function", function: { name } }))
    for (const [choice, names, hint] of [
      ["required", ["alpha", "beta"], "Call one of the declared tools"],
      [{ type: "required" }, ["alpha", "beta"], "Call one of the declared tools"],
      [{ type: "function", function: { name: "beta" } }, ["beta"], "Call the declared tool beta"],
    ]) {
      const res = await handle(home, "agy-tui://local/chat/completions", { body: JSON.stringify({ ...base, tools, tool_choice: choice }) }, rt)
      const reply = await res.json()
      if (res.status !== 200) throw Error(JSON.stringify({ choice, reply }))
      expect(reply.choices[0].message.content).toBe("the fake's answer")
      expect(read().tools.map((tool) => tool.name)).toEqual(names)
      expect(read(".turn").prompt).toContain(hint)
    }
    const hosted = { type: "web_fetch_20250910", name: "web_fetch", max_uses: 1 }
    const body = { ...base, tools: [hosted], tool_choice: { type: "any" } }
    const off = await ask(body)
    expect(off.status).toBe(400)
    expect(off.headers.get("X-Magpie-Shape-Refused")).toBe("1")
    const on = await handle(home, "agy-tui://local/messages", { body: JSON.stringify(body) }, rt)
    expect(on.status).toBe(200)
    expect((await on.json()).stop_reason).toBe("end_turn")
    expect(read().tools.map((tool) => tool.name)).toEqual(["agy_tui_web_fetch"])
    expect(read().agentsMd).not.toContain("pdftotext")
  } finally {
    env("AGY_TUI_SPARES", "1")
    env("FAKE_TUI_WORKSPACE_METADATA", undefined)
  }
}, 25000)

test("hosted fetch follows its declaration and named choice; Anthropic-defined tools round-trip as client calls", async () => {
  const base = fixture("text-json")
  const hosted = { type: "web_fetch_20250910", name: "fetch_page" }
  const bash = { type: "bash_20250124", name: "bash" }
  const editor = { type: "text_editor_20250728", name: "str_replace_based_edit_tool" }
  const send = async (tools, choice) => {
    const res = await handle(home, "agy-tui://local/messages", { body: JSON.stringify({ ...base, tools, tool_choice: choice }) },
      { ...runtime, fetchEnabled: true })
    const message = await res.json()
    if (res.status !== 200) throw Error(JSON.stringify(message))
    return message
  }
  for (const [tools, choice, names] of [
    [[bash], { type: "auto" }, ["bash"]],
    [[hosted, bash], { type: "none" }, []],
    [[hosted, bash], { type: "tool", name: "bash" }, ["bash"]],
    [[hosted, bash], { type: "tool", name: "fetch_page" }, ["agy_tui_web_fetch"]],
    [[{ type: "web_fetch" }, bash], { type: "tool", name: "web_fetch" }, ["agy_tui_web_fetch"]],
  ]) {
    expect((await send(tools, choice)).stop_reason).toBe("end_turn")
    expect((read().tools ?? []).map((tool) => tool.name)).toEqual(names)
    if (choice.name === hosted.name) expect(read(".turn").prompt).toContain("Call the declared tool agy_tui_web_fetch before answering.")
  }
  const input = { command: "view", path: "/example.txt" }
  env("FAKE_TUI_CALL", JSON.stringify({ name: editor.name, arguments: input }))
  try {
    const reply = await send([bash, editor], { type: "any" })
    expect(read().tools.map((tool) => tool.name)).toEqual(["bash", editor.name])
    expect(reply.stop_reason).toBe("tool_use")
    expect(reply.content.find((block) => block.type === "tool_use")).toMatchObject({ name: editor.name, input })
  } finally { env("FAKE_TUI_CALL", undefined) }
}, 30000)

test("a 32-image Office attachment reaches the TUI in two ordered batches", async () => {
  const source = fs.readFileSync(new URL("./fixtures/office/docx-32-images.docx", import.meta.url))
  const document = { type: "document", title: "pictures.docx", source: { type: "base64",
    media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: source.toString("base64") } }
  const body = { ...fixture("text-json"), messages: [{ role: "user", content: [document] }] }
  expect((await whole(body)).stop_reason).toBe("end_turn")
  const turn = read(".turn")
  expect(turn.batches).toEqual([20, 12])
  const expected = officeToText(source, "docx").images.map((image) => Buffer.from(image.bytes).toString("base64"))
  expect(expected).toHaveLength(32)
  expect(turn.media.map((image) => image.base64)).toEqual(expected)
  expect(turn.prompt).toContain("[image 32]")
  expect(turn.prompt).toContain("[Image 32]")
  const response = await handle(home, "agy-tui://local/messages", { body: JSON.stringify({ ...body, stream: false }) },
    { ...runtime, imageLimits: { perDoc: 31, perTurn: 21 } })
  expect(response.status).toBe(200)
  expect(read(".turn").batches).toEqual([20, 1])
  expect(read(".turn").prompt).toContain("image limit")
}, 20000)

test("a dropped Codex attachment and a Messages URL image become notes, not shape errors", async () => {
  const base = fixture("text-json")
  const content = "Read [attachment application/octet-stream: report.docx] and [attachment text/x-python: data.py]."
  env("AGY_TUI_SPARES", "0")
  try {
    const res = await ask({ ...base, messages: [{ role: "user", content }] }, "/chat/completions")
    expect(res.status).toBe(200)
    const prompt = read(".turn").prompt
    expect(prompt.match(/its content did not reach this session/g)).toHaveLength(2)
    expect(prompt).toContain("report.docx")
    expect(prompt).toContain("data.py")
    expect(prompt).not.toContain("[attachment")
    expect(read().agentsMd).not.toContain("pdftotext")
    expect((await whole(fixture("image-url"))).stop_reason).toBe("end_turn")
    expect(read(".turn").prompt).toContain("https://example.com/a.png")
  } finally { env("AGY_TUI_SPARES", "1") }
}, 15000)

test("a new PDF cannot answer a held trust dialogue, even when its text says yes", async () => {
  const base = fixture("text-json")
  env("FAKE_TUI_TRUST", "1")
  const question = await whole(base)
  expect(question.content[0].text).toContain("trust")
  env("FAKE_TUI_TRUST", undefined)
  const prefix = [...base.messages, { role: "assistant", content: question.content }]
  const content = [fixture("pdf-new-turn").messages[0].content[0], { type: "text", text: "yes" }]
  const before = starts()
  const reply = await whole({ ...base, messages: [...prefix, { role: "user", content }] })
  expect(reply.content.at(-1).text).toBe("the fake's answer")
  expect(starts()).toBe(before + 1)
  expect(fs.existsSync(record + ".trust")).toBe(false)
  const denied = await whole({ ...base, messages: [...prefix, { role: "user", content: "no" }] })
  expect(denied.content.at(-1).text).toContain("untrusted")
  expect(starts()).toBe(before + 1)
}, 30000)

test("invalid empty/assistant-only turns fail without starting a terminal", async () => {
  const before = starts()
  for (const messages of [[{ role: "assistant", content: "old" }], [{ role: "user", content: "old" }, { role: "user", content: [] }]]) {
    const res = await ask({ ...fixture("text-json"), messages })
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Shape-Refused")).toBeNull()
  }
  expect(starts()).toBe(before)
})

test("JSON and SSE on both routes retry at most once, before delivering output", async () => {
  env("AGY_TUI_SPARES", "0")
  const tracker = record + ".retry"
  const failure = [
    "const fs = require('node:fs')",
    "const tracker = " + JSON.stringify(tracker),
    "fs.appendFileSync(tracker, 'try\\n')",
    "const attempt = fs.readFileSync(tracker,'utf8').trim().split('\\n').length",
    "if (attempt > Number(process.env.FAKE_AUTH_FAILURES)) { await import(" + JSON.stringify(helper) + ") } else {",
    "const out = (v) => console.log(JSON.stringify(v))",
    "require('node:readline').createInterface({input:process.stdin}).on('line',(line)=>{const m=JSON.parse(line);",
    "if(m.start && process.env.FAKE_AUTH_PHASE === 'start') out({error:'Authentication expired. Please log back in.',exit:{code:1}});",
    "else if(m.start) { const path=require('node:path'); const dir=path.join(process.env.HOME,'.gemini','antigravity-cli','log');",
    "fs.mkdirSync(dir,{recursive:true}); fs.writeFileSync(path.join(dir,'fake-auth-'+process.pid+'.log'),'workspaceDirs=['+m.start.dir+']\\nExperiments refreshed after login\\n'); out({screen:'? for shortcuts'}) }",
    "else if(m.write==='\\r') {out({screen:'esc to cancel'});setTimeout(()=>out({error:'Authentication expired. Please log back in.',exit:{code:1}}),250)}",
    "else if(m.stop) process.exit(0)})}",
  ].join("\n")
  const rt = { ...runtime, helper: [process.execPath, "-e", failure] }
  try {
    for (const route of ["/messages", "/chat/completions"]) {
      for (const stream of [true, false]) {
        fs.writeFileSync(tracker, "")
        env("FAKE_AUTH_PHASE", stream ? "next" : "start")
        env("FAKE_AUTH_FAILURES", stream ? "2" : "1")
        const res = await handle(home, "agy-tui://local" + route, { body: JSON.stringify({ ...fixture("text-json"), stream }) }, rt)
        expect(res.status).toBe(stream ? 401 : 200)
        if (stream) {
          expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
          expect(res.headers.get("content-type")).toContain("application/json")
        } else expect(await res.text()).toContain("the fake's answer")
        expect(fs.readFileSync(tracker, "utf8")).toBe("try\ntry\n")
      }
    }
  } finally {
    env("AGY_TUI_SPARES", "1")
    env("FAKE_AUTH_PHASE", undefined)
    env("FAKE_AUTH_FAILURES", undefined)
  }
}, 45000)

test("Messages retries a 401 when only disabled thinking was generated", async () => {
  const tracker = record + ".hidden-thinking"
  const inject = [
    "const fs = require('node:fs')",
    "const tracker = " + JSON.stringify(tracker),
    "const first = !fs.existsSync(tracker); fs.appendFileSync(tracker, 'try\\n')",
    "if (first) {",
    "  process.env.FAKE_TUI_THINK = JSON.stringify(['hidden thought'])",
    "  process.env.FAKE_TUI_STREAM = JSON.stringify(['never delivered'])",
    "  process.env.FAKE_TUI_STREAM_MS = '10000'",
    "} else { process.env.FAKE_TUI_ANSWER = 'retried successfully' }",
    "await import(" + JSON.stringify(helper) + ")",
    "if (first) require('node:readline').createInterface({input:process.stdin}).on('line', line => {",
    "  if (JSON.parse(line).write === '\\r') setTimeout(() => console.log(JSON.stringify({screen:'⚠ Authentication expired. Please log back in.',exit:{code:1}})), 700)",
    "})",
  ].join("\n")
  const body = { ...fixture("text-json"), thinking: { type: "disabled" } }
  const res = await handle(home, "agy-tui://local/messages", { body: JSON.stringify(body) },
    { ...runtime, helper: [process.execPath, "-e", inject] })
  expect(res.status).toBe(200)
  const message = await res.json()
  expect(message.content).toEqual([{ type: "text", text: "retried successfully" }])
  expect(message.stop_reason).toBe("end_turn")
  expect(fs.readFileSync(tracker, "utf8")).toBe("try\ntry\n")
}, 15000)

test.each(["Messages", "Chat"])("%s late 401 ends the SSE stream with the error and does not replay", async (wire) => {
  const marker = record + "." + wire + ".late-failure"
  const inject = [
    "const fs = require('node:fs')",
    "const marker = " + JSON.stringify(marker),
    "const timer = setInterval(() => { if (!fs.existsSync(marker)) return; clearInterval(timer);",
    "console.log(JSON.stringify({screen:'⚠ Authentication expired. Please log back in.',exit:{code:1}})) }, 25)",
    "await import(" + JSON.stringify(helper) + ")",
  ].join("\n")
  const before = starts()
  const spares = process.env.AGY_TUI_SPARES
  env("AGY_TUI_SPARES", "0")
  env("FAKE_TUI_STREAM", JSON.stringify(["visible first", "not delivered"]))
  env("FAKE_TUI_STREAM_MS", "10000")
  try {
    const route = wire === "Messages" ? "/messages" : "/chat/completions"
    const res = await handle(home, "agy-tui://local" + route, { body: JSON.stringify(fixture("text-stream")) },
      { ...runtime, helper: [process.execPath, "-e", inject] })
    expect(res.status).toBe(200)
    fs.writeFileSync(marker, "")
    const raw = await res.text()
    expect(raw).not.toContain("[DONE]")
    const events = raw.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)))
    if (wire === "Messages") {
      expect(events.find((event) => event.delta?.type === "text_delta")?.delta.text).toBe("visible first")
      expect(events.at(-1)).toMatchObject({ type: "error", error: { type: "authentication_error", status: 401 } })
      expect(events.some((event) => event.type === "message_stop")).toBe(false)
    } else {
      expect(events.map((event) => event.choices?.[0]?.delta?.content ?? "").join("")).toBe("visible first")
      expect(events.at(-1)).toMatchObject({ error: { type: "agy_tui_error", kind: "authentication_error", status: 401 } })
      expect(events.some((event) => event.choices?.[0]?.finish_reason != null)).toBe(false)
    }
    expect(starts()).toBe(before + 1)
  } finally {
    env("AGY_TUI_SPARES", spares)
    env("FAKE_TUI_STREAM", undefined)
    env("FAKE_TUI_STREAM_MS", undefined)
  }
}, 15000)

test("package and provider publish Messages, Gemini-only PDF, and no stale Chat npm", async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)))
  expect(manifest.version).toBe("0.1.42")
  expect(manifest.engines.magpie).toBe(">=0.1.5604")
  for (const file of manifest.files) expect(fs.existsSync(new URL("../" + file, import.meta.url))).toBe(true)
  const plugin = await AgyTuiPlugin()
  const cfg = { provider: { "agy-tui": { npm: "@ai-sdk/openai-compatible", name: "Custom" } } }
  await plugin.config(cfg)
  expect(cfg.provider["agy-tui"]).toMatchObject({ npm: "@ai-sdk/anthropic", name: "Custom" })
  expect(plugin.provider.npm).toBe("@ai-sdk/anthropic")
  expect(modelEntry({ id: "gemini-test" }).api.npm).toBe(plugin.provider.npm)
  expect(modelEntry({ id: "gemini-test" }).capabilities.input).toMatchObject({ pdf: true, video: true })
  expect(modelEntry({ id: "claude-test" }).capabilities.input.pdf).toBe(false)
})
