import { test, expect } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { App, Page, copies, portIn, bundleOf } from "./cdp.mjs"
import { Doubao, NEW_TASK, CLOUD, MENU, LIST, SEND, READ, STOP, ACTS, local, RUNTIME, STATE, MODELS, EFFORT, fill, spentNotice, maySpend, backAt, idFor, tableFrom, listOf, lookup, effortFor, effortOf, levelOf, namesOf, rateIn, APPS, binary, choose, dataDir, installedAt, hintsWin, hintsMac, owns, isChat, usageOf, QUOTA, QUOTA_PATH, replayOf, quotaReplay, quotaOf, OWN_QUERY, rateOf, LANDING, CHECKIN, REPORT, DETAIL, CHECKIN_GROUP, signinOf, checkinOf, drawPrompt, ratioOf, IMAGES_MAX, SESSION_AGE } from "./doubao.mjs"
import { Streamer, sse, completion } from "./openai.mjs"
import { flatten, parse, heldFrom } from "./prompt.mjs"
import { _internal as I } from "./index.mjs"

let n = 0
const ids = () => "call_" + ++n

// ---- prompt ----

test("flatten writes system, tools and every turn, calls and results by name", () => {
  const p = flatten({
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: [{ type: "text", text: "How long is main.go?" }, { type: "image_url", image_url: { url: "data:," } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "Bash", arguments: '{"command":"wc -l main.go"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "412 main.go" },
    ],
    tools: [{ type: "function", function: { name: "Bash", description: "Run a command", parameters: { type: "object", properties: { command: { type: "string" } } } } }],
  })
  expect(p).toContain("Be brief.")
  expect(p).toContain("## Bash\nRun a command")
  expect(p).toContain('<tool_call>{"name":"Bash","arguments":{"command":"wc -l main.go"}}</tool_call>')
  expect(p).toContain("[tool result of Bash]\n412 main.go")
  expect(p).toContain("[image omitted")
  expect(p.indexOf("[user]")).toBeLessThan(p.indexOf("[assistant]"))
})

test("tool_choice none leaves the tools out; a named one is required", () => {
  const tools = [{ type: "function", function: { name: "Read", parameters: {} } }]
  const msgs = [{ role: "user", content: "hi" }]
  expect(flatten({ messages: msgs, tools, tool_choice: "none" })).not.toContain("<tool_call>")
  expect(flatten({ messages: msgs, tools, tool_choice: { type: "function", function: { name: "Read" } } })).toContain("You must call the tool Read now.")
  expect(flatten({ messages: msgs })).not.toContain("# Tools")
})

test("parse reads calls, keeps a block it can't read as text, and reads an unclosed last call", () => {
  const r = parse('Looking.\n<tool_call>{"name":"Read","arguments":{"path":"a"}}</tool_call>\n<tool_call>```json\n{"name":"Bash","parameters":{"command":"ls"}}\n```</tool_call>', ids)
  expect(r.calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([["Read", { path: "a" }], ["Bash", { command: "ls" }]])
  expect(r.text).toBe("Looking.")
  expect(parse("<tool_call>not json</tool_call>", ids)).toMatchObject({ calls: [], text: "<tool_call>not json</tool_call>" })
  expect(parse('<tool_call>{"name":"Read","arguments":{"path":"b"}}', ids).calls[0].function.arguments).toBe('{"path":"b"}')
  expect(parse("plain answer", ids)).toMatchObject({ calls: [], text: "plain answer" })
})

test("heldFrom holds a tail that could start a call", () => {
  expect(heldFrom("abc")).toBe(3)
  expect(heldFrom("abc <tool")).toBe(4)
  expect(heldFrom("abc <tool_call>{")).toBe(4)
  expect(heldFrom("a < b")).toBe(5)
})

// ---- openai ----

test("Streamer shows text up to a call and gives calls at the end", () => {
  const s = new Streamer()
  expect(s.update({ text: "Let me ", reasoning: "think" })).toEqual({ reasoning: "think", content: "Let me " })
  expect(s.update({ text: "Let me look.<tool", reasoning: "think more" })).toEqual({ reasoning: " more", content: "look." })
  expect(s.update({ text: 'Let me look.<tool_call>{"name":"Read","arguments":{}}</tool_call>' })).toEqual({})
  const f = s.finish({ text: 'Let me look.<tool_call>{"name":"Read","arguments":{}}</tool_call>\n' }, ids)
  expect(f.content).toBe("")
  expect(f.calls[0].function.name).toBe("Read")
})

test("Streamer: a '<' that isn't a call is shown at the end", () => {
  const s = new Streamer()
  expect(s.update({ text: "1 <" })).toEqual({ content: "1 " })
  expect(s.finish({ text: "1 <" }, ids)).toEqual({ content: "<", calls: [] })
})

const events = async (res) =>
  (await res.text())
    .split("\n\n")
    .filter(Boolean)
    .map((l) => l.replace(/^data: /, ""))
    .map((l) => (l === "[DONE]" ? l : JSON.parse(l)))

test("sse streams reasoning, content, tool_calls, finish and usage", async () => {
  const res = await sse({
    id: "x",
    model: "auto",
    newId: ids,
    promptTokens: () => 100,
    ask: async (on) => {
      on({ text: "", reasoning: "hmm" })
      on({ text: "Reading.", reasoning: "hmm" })
      return { text: 'Reading.<tool_call>{"name":"Read","arguments":{"path":"x"}}</tool_call>', reasoning: "hmm" }
    },
  })
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  const ev = await events(res)
  const deltas = ev.filter((e) => e !== "[DONE]" && e.choices?.length).map((e) => e.choices[0])
  expect(deltas.map((d) => d.delta.reasoning_content).filter(Boolean).join("")).toBe("hmm")
  expect(deltas.map((d) => d.delta.content).filter(Boolean).join("")).toBe("Reading.")
  expect(deltas.find((d) => d.delta.tool_calls).delta.tool_calls[0]).toMatchObject({ index: 0, type: "function", function: { name: "Read", arguments: '{"path":"x"}' } })
  expect(deltas.at(-1).finish_reason).toBe("tool_calls")
  expect(ev.find((e) => e.usage).usage.prompt_tokens).toBe(100)
  expect(ev.at(-1)).toBe("[DONE]")
})

test("sse throws a failure that comes before the reply, and streams one after it", async () => {
  const boom = Object.assign(Error("not signed in"), { code: "doubao_signed_out" })
  await expect(sse({ id: "x", model: "auto", ask: async () => { throw boom } })).rejects.toBe(boom)
  const res = await sse({ id: "x", model: "auto", ask: async (on) => { on({ text: "par" }); throw Error("cut off") } })
  const ev = await events(res)
  expect(ev.at(-1).error.message).toBe("cut off")
})

test("sse cancel aborts the ask", async () => {
  let seen
  const res = await sse({
    id: "x",
    model: "auto",
    ask: (on, signal) =>
      new Promise((_, reject) => {
        seen = signal
        on({ text: "a" })
        signal.addEventListener("abort", () => reject(signal.reason))
      }),
  })
  await res.body.cancel()
  expect(seen.aborted).toBe(true)
})

test("completion gives a whole message", () => {
  const c = completion({ id: "x", model: "auto", final: { text: '<tool_call>{"name":"Read","arguments":{"path":"y"}}</tool_call>', reasoning: "r" }, promptTokens: 5, newId: ids })
  expect(c.choices[0]).toMatchObject({ finish_reason: "tool_calls", message: { content: null, reasoning_content: "r" } })
  expect(c.usage.prompt_tokens).toBe(5)
})

// ---- doubao adapter ----

test("usageOf adds Doubao's prompt counts", () => {
  expect(usageOf('{"system_prompt":6423,"messages":111175,"skills":0,"tools":0,"total_window_size":256000}')).toBe(117598)
  expect(usageOf("")).toBe(0)
  expect(usageOf("nope")).toBe(0)
})

test("on Windows a running copy of the app never blocks: Chromium keeps one copy per profile there", async () => {
  if (process.platform === "win32") return expect(copies("C:\\x.exe")).toEqual([])
  const child = Bun.spawn(["/bin/sleep", "30"])
  try {
    let seen = []
    for (let i = 0; i < 50 && !seen.length; i++) { seen = copies("/bin/sleep"); if (!seen.length) await Bun.sleep(20) }
    expect(seen.length).toBeGreaterThan(0)
    expect(copies("/bin/sleep", "win32")).toEqual([])
  } finally {
    child.kill()
  }
})

// withEnv runs fn with the variables the app lookup reads unset.
const withEnv = (fn) => {
  const keys = ["DOUBAO_WORK_APP", "DOUBAO_WORK_HOME", "LOCALAPPDATA"]
  const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  for (const k of keys) delete process.env[k]
  try {
    return fn()
  } finally {
    for (const k of keys) {
      if (was[k] === undefined) delete process.env[k]
      else process.env[k] = was[k]
    }
  }
}
const only = (...paths) => (p) => paths.includes(p)

test("the app is found on macOS and Windows, or where DOUBAO_WORK_APP says", () =>
  withEnv(() => {
    // nothing installed: 豆包工作's own place, so the error names it
    expect(binary("darwin", "/Users/u", only())).toBe("/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork")
    // neither app has a Linux build
    expect(binary("linux", "/home/u", () => true)).toBe("")
    // Windows: the per-user install's own exe, not Application\<name>.exe's launcher
    expect(binary("win32", "C:\\Users\\u", only())).toBe("C:\\Users\\u\\AppData\\Local\\DoubaoWork\\Application\\app\\DoubaoWork.exe")
    const old = "C:\\Users\\u\\AppData\\Local\\Doubao\\Application\\app\\Doubao.exe"
    expect(binary("win32", "C:\\Users\\u", only(old))).toBe(old)
    expect(dataDir("win32", "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\magpie-doubao-work")
    process.env.LOCALAPPDATA = "D:\\Local"
    expect(binary("win32", "C:\\Users\\u", only())).toBe("D:\\Local\\DoubaoWork\\Application\\app\\DoubaoWork.exe")
    expect(choose("win32", "C:\\Users\\u", only()).dataDir).toBe("D:\\Local\\magpie-doubao-work\\doubaowork")
    expect(dataDir("win32", "C:\\Users\\u")).toBe("D:\\Local\\magpie-doubao-work")
    process.env.DOUBAO_WORK_APP = "/opt/doubao"
    expect(binary("linux")).toBe("/opt/doubao")
    expect(choose("darwin", "/Users/u").app.name).toBe("豆包")
    process.env.DOUBAO_WORK_APP = "/opt/DoubaoWork.app/Contents/MacOS/DoubaoWork"
    expect(choose("darwin", "/Users/u").app.name).toBe("豆包工作")
  }))

// ul3140773077392 on X: 豆包工作 installed in D:\Apps\DoubaoWork
test("an install outside the usual place is found from what the system knows", () =>
  withEnv(() => {
    const exe = "D:\\Apps\\DoubaoWork\\Application\\app\\DoubaoWork.exe"
    const hints = ['"D:\\Apps\\DoubaoWork\\Application\\uninstall.exe" /allusers', "D:\\Apps\\DoubaoWork\\Application\\icon.ico,0"]
    let asked = 0
    const find = () => (asked++, hints)
    expect(binary("win32", "C:\\Users\\u", only(exe), find)).toBe(exe)
    expect(choose("win32", "C:\\Users\\u", only(exe), find).app.name).toBe("豆包工作")
    // the usual place wins and the system is not asked
    const usual = "C:\\Users\\u\\AppData\\Local\\DoubaoWork\\Application\\app\\DoubaoWork.exe"
    asked = 0
    expect(binary("win32", "C:\\Users\\u", only(usual, exe), find)).toBe(usual)
    expect(asked).toBe(0)
    // a running copy's path, an InstallLocation folder with a trailing slash, an App Paths exe
    expect(installedAt(APPS[0], ["D:\\Apps\\DoubaoWork\\"], "win32")).toContain(exe)
    expect(installedAt(APPS[0], ["E:\\x\\DoubaoWork\\app\\DoubaoWork.exe"], "win32")[0]).toBe("E:\\x\\DoubaoWork\\app\\DoubaoWork.exe")
    // 豆包's hints never give 豆包工作's binary
    expect(installedAt(APPS[0], ["D:\\Apps\\Doubao\\Application\\icon.ico"], "win32").every((p) => p.endsWith("DoubaoWork.exe"))).toBe(true)
    // macOS: a bundle Spotlight or ps found
    const mac = "/Volumes/Data/Apps/DoubaoWork.app/Contents/MacOS/DoubaoWork"
    expect(binary("darwin", "/Users/u", only(mac), () => ["/Volumes/Data/Apps/DoubaoWork.app", "/Volumes/Data/Apps/Doubao.app"])).toBe(mac)
    expect(installedAt(APPS[1], ["/Volumes/Data/Apps/DoubaoWork.app"], "darwin")).toEqual([])
    // a finder that finds nothing or throws leaves the usual answer
    expect(binary("win32", "C:\\Users\\u", only(), () => [])).toBe(usual)
  }))

test("the Windows and macOS finders read the system's answer and survive its failure", () => {
  expect(hintsWin(() => '["D:\\\\Apps\\\\DoubaoWork\\\\Application\\\\icon.ico,0"]')).toEqual(["D:\\Apps\\DoubaoWork\\Application\\icon.ico,0"])
  expect(hintsWin(() => '"D:\\\\one"')).toEqual(["D:\\one"])
  expect(hintsWin(() => { throw Error("no powershell") })).toEqual([])
  expect(hintsWin(() => "not json")).toEqual([])
  const run = (cmd) => (cmd.endsWith("mdfind") ? "/Volumes/D/DoubaoWork.app\n" : "/Volumes/E/Doubao.app/Contents/MacOS/Doubao\n")
  const got = hintsMac(run)
  expect(got).toContain("/Volumes/D/DoubaoWork.app")
  expect(got).toContain("/Volumes/E/Doubao.app/Contents/MacOS/Doubao")
  expect(hintsMac(() => { throw Error("x") })).toBeInstanceOf(Array)
})

// #917 (sinoyster): only 豆包工作 at its own path, no Doubao.app
test("a Mac with only 豆包工作 drives 豆包工作 (#917)", () =>
  withEnv(() => {
    const work = "/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork"
    const c = choose("darwin", "/Users/u", only(work))
    expect(c.binary).toBe(work)
    expect(c.app.name).toBe("豆包工作")
    // its own profile, port and model list, apart from 豆包's
    expect(c.dataDir).toBe("/Users/u/Library/Application Support/magpie-doubao-work/doubaowork")
    // ~/Applications too
    const mine = "/Users/u/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork"
    expect(binary("darwin", "/Users/u", only(mine))).toBe(mine)
    // with both installed, 豆包工作 is the one, until someone signed in to 豆包 through the plugin
    const old = "/Applications/Doubao.app/Contents/MacOS/Doubao"
    expect(binary("darwin", "/Users/u", only(work, old))).toBe(work)
    expect(binary("darwin", "/Users/u", only(old))).toBe(old)
    const signedIn = "/Users/u/Library/Application Support/magpie-doubao-work/profile"
    const c2 = choose("darwin", "/Users/u", only(work, old, signedIn))
    expect(c2.binary).toBe(old)
    expect(c2.dataDir).toBe("/Users/u/Library/Application Support/magpie-doubao-work")
    // a 豆包 profile with 豆包 gone: 豆包工作
    expect(binary("darwin", "/Users/u", only(work, signedIn))).toBe(work)
  }))

test("both apps' chat pages are the plugin's", () => {
  // 豆包工作 2.36.3's DevTools list, from the real app
  expect(owns([{ url: "doubaowork://doubaowork-login/login?forceLogin=1" }, { url: "doubaowork://doubaowork-chat/chat" }])).toBe(true)
  expect(owns([{ url: "doubaowork://doubaowork-launcher/chat?viewId=101" }, { url: "doubaowork://doubaowork-background/" }])).toBe(false)
  expect(isChat("chrome://doubaowork-chat/chat")).toBe(true)
  expect(isChat("https://doubaowork-chat/chat")).toBe(false)
})

test("owns knows Doubao's chat page", () => {
  expect(owns([{ url: "doubao://doubao-chat/chat" }])).toBe(true)
  expect(owns([{ url: "chrome://newtab" }, { url: "https://doubao-chat/chat" }])).toBe(false)
})

// ---- models ----

test("idFor names a model from what its menu row says", () => {
  expect(idFor("自动")).toBe("auto")
  expect(idFor("豆包 2.1 Lite")).toBe("doubao-2.1-lite")
  expect(idFor("豆包 2.2 Turbo")).toBe("doubao-2.2-turbo")
  expect(idFor("DeepSeek V4.1 Flash")).toBe("deepseek-v4.1-flash")
  expect(idFor("Kimi K3.1 Pro")).toBe("kimi-k3.1-pro")
  expect(idFor("GLM 5.3")).toBe("glm-5.3")
  expect(idFor("星火 4.0")).toBe("model-4.0")
  expect(idFor("")).toBe("auto")
  expect(idFor("纯中文模型").startsWith("model-")).toBe(true)
})

test("Kimi K3.1 Pro and Kimi K3.1 Pro 高速 are two models, and an unspellable suffix never merges two rows", () => {
  expect(idFor("Kimi K3.1 Pro 高速")).toBe("kimi-k3.1-pro-fast")
  const t = tableFrom([{ label: "Kimi K3.1 Pro" }, { label: "Kimi K3.1 Pro 高速" }, { label: "星火 4.0 快" }, { label: "星火 4.0 慢" }])
  expect(Object.values(t).map((m) => m.label)).toEqual(["Kimi K3.1 Pro", "Kimi K3.1 Pro 高速", "星火 4.0 快", "星火 4.0 慢"])
})

test("tableFrom keeps every model row, and falls back when nothing was read", () => {
  const t = tableFrom([{ label: "自动" }, { label: "GLM 5.3" }, { label: "GLM 5.3" }, { label: "" }])
  expect(Object.keys(t)).toEqual(["auto", "glm-5.3"])
  expect(Object.keys(tableFrom([])).sort()).toEqual(Object.keys(MODELS).sort())
})

test("models.json is read first, and discover rewrites it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  const file = path.join(dir, "models.json")
  fs.writeFileSync(file, JSON.stringify({
    v: 3,
    at: Date.now(),
    models: { auto: MODELS.auto, "glm-5.3": { label: "GLM 5.3", name: "GLM 5.3" } },
  }))
  const page = fakePage([], { steps: { menu: { rows: [{ label: "自动" }, { label: "DeepSeek V4.1 Flash" }] } } })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  // the file wins over the built-in list, without opening the app
  expect(Object.keys(d.modelList())).toEqual(["auto", "glm-5.3"])
  const table = await d.discover()
  expect(Object.keys(table)).toEqual(["auto", "deepseek-v4.1-flash"])
  expect(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).models)).toEqual(["auto", "deepseek-v4.1-flash"])
  // and the rewritten file is what the next start reads
  expect(Object.keys(new Doubao({ app: { start: async () => 1, dataDir: dir } }).modelList())).toEqual(["auto", "deepseek-v4.1-flash"])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("ask picks a model that only the menu knows about", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({
    v: 3,
    at: Date.now(),
    models: { auto: MODELS.auto, "glm-5.3": { label: "GLM 5.3", name: "GLM 5.3" } },
  }))
  const page = fakePage([{ sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }])
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  await d.ask("x", { model: "glm-5.3" })
  expect(page.calls.some((c) => c.includes('"GLM 5.3"'))).toBe(true)
  fs.rmSync(dir, { recursive: true, force: true })
})

function fakePage(reads, { signedIn = true, steps = {} } = {}) {
  const calls = []
  const keys = []
  const page = {
    calls,
    keys,
    stops: 0,
    closed: false,
    async eval(expr) {
      calls.push(expr)
      if (expr === STOP) { page.stops++; return steps.stop ?? "" }
      if (expr === STATE) return { signedIn, out: !signedIn, name: "yetone", sends: 0 }
      if (expr === NEW_TASK) return steps.newTask ?? ""
      if (expr === CLOUD) return steps.cloud ?? ""
      if (expr === MENU) return steps.menu ?? { rows: [] }
      if (expr === LIST) return typeof steps.list === "function" ? steps.list() : steps.list ?? { error: "no list step" }
      if (expr === QUOTA) return steps.quota ?? { error: "no quota step" }
      if (expr === SEND) return steps.send ?? false
      if (expr === READ) return reads.length > 1 ? reads.shift() : reads[0]
      if (expr.includes("推理强度")) return steps.effort ?? ""
      if (expr.includes("chat_input_action_model")) return typeof steps.model === "function" ? steps.model(expr) : steps.model ?? ""
      if (expr.includes("insertContent")) return 10
      throw Error("unexpected eval")
    },
    async key(k) { keys.push(k) },
    async call(method, params) { calls.push(method); return steps.call?.(method, params) ?? {} },
  }
  return page
}

const fakeApp = { start: async () => 1 }

test("ask opens a task on 云电脑, sends, and follows the reply to its end", async () => {
  const page = fakePage([
    { sends: 0, reply: false },
    { sends: 1, reply: false },
    { sends: 1, reply: true, text: "Hel", reasoning: "", finished: false },
    { sends: 1, reply: true, text: "Hello", reasoning: "", finished: true, status: "Success", reason: "succeed:completion", usage: '{"messages":12}' },
  ])
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  const seen = []
  const r = await d.ask("hi\nthere", { model: "doubao-2.1-lite", onUpdate: (x) => seen.push(x.text) })
  expect(r.text).toBe("Hello")
  expect(seen).toEqual(["Hel", "Hello"])
  expect(page.keys).toEqual(["Enter"])
  const order = page.calls.map((c) => (c === STATE ? "state" : c === NEW_TASK ? "new" : c === CLOUD ? "cloud" : c.includes("豆包 2.1 Lite") ? "model" : c.includes("insertContent") ? "fill" : "read"))
  expect(order.slice(0, 5)).toEqual(["state", "new", "cloud", "model", "fill"])
  expect(page.calls.find((c) => c.includes("insertContent"))).toContain('["hi","there"]')
})

test("ask refuses when Doubao is signed out, and a paid model with 403", async () => {
  const out = new Doubao({ app: fakeApp, openPage: async () => fakePage([], { signedIn: false }), poll: 1, pageWait: 10 })
  await expect(out.ask("x")).rejects.toMatchObject({ signIn: "expired", code: "doubao_signed_out" })
  const pro = new Doubao({ app: fakeApp, openPage: async () => fakePage([], { steps: { model: "upgrade" } }), poll: 1 })
  await expect(pro.ask("x", { model: "doubao-2.1-pro" })).rejects.toMatchObject({ status: 403, code: "doubao_upgrade" })
  const stuck = new Doubao({ app: fakeApp, openPage: async () => fakePage([], { steps: { cloud: "no 云电脑 in the mode menu" } }), poll: 1 })
  await expect(stuck.ask("x")).rejects.toMatchObject({ code: "doubao_ui" })
})

test("ask fails a reply that ended empty, and one that stopped growing", async () => {
  const empty = new Doubao({ app: fakeApp, openPage: async () => fakePage([{ sends: 1, reply: true, text: "", reasoning: "", finished: true, status: "Failed", reason: "fail:risk" }]), poll: 1 })
  await expect(empty.ask("x")).rejects.toMatchObject({ code: "doubao_failed", status: 502 })
  const idle = new Doubao({ app: fakeApp, openPage: async () => fakePage([{ sends: 1, reply: true, text: "a", reasoning: "", finished: false }]), poll: 1, idle: 20 })
  await expect(idle.ask("x")).rejects.toMatchObject({ code: "doubao_timeout" })
})

test("requests run one at a time", async () => {
  let open = 0
  let most = 0
  const page = fakePage([{ sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }])
  const ev = page.eval.bind(page)
  page.eval = async (e) => {
    if (e === NEW_TASK) { open++; most = Math.max(most, open) }
    if (e === READ) { await new Promise((r) => setTimeout(r, 5)); open-- }
    return ev(e)
  }
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  await Promise.all([d.ask("a"), d.ask("b"), d.ask("c")])
  expect(most).toBe(1)
})

test("an aborted ask stops", async () => {
  const d = new Doubao({ app: fakeApp, openPage: async () => fakePage([{ sends: 1, reply: true, text: "a", reasoning: "", finished: false }]), poll: 5 })
  const ac = new AbortController()
  const p = d.ask("x", { signal: ac.signal })
  setTimeout(() => ac.abort(), 20)
  await expect(p).rejects.toBeDefined()
})

// ---- text only: Doubao's agent never acts for the client ----

test("an agent that starts acting is stopped at once, and none of its words are the answer", async () => {
  const page = fakePage([
    { sends: 1, reply: true, acts: [], mode: "云电脑", text: "好的，我来", reasoning: "", finished: false },
    { sends: 1, reply: true, acts: ["操作文件"], mode: "云电脑", text: "好的，我来改 src/app.ts", reasoning: "", finished: false },
    { sends: 1, reply: true, acts: ["操作文件"], mode: "云电脑", text: "已改好", reasoning: "", finished: true, reason: "succeed" },
  ])
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  const err = await d.ask("x").catch((e) => e)
  expect(err).toMatchObject({ code: "doubao_acted", status: 502 })
  expect(err.message).toContain("操作文件")
  expect(page.stops).toBe(1)
  // stopped on the read that saw it, not after the task ran to its end
  expect(page.calls.filter((c) => c === READ).length).toBe(2)
})

test("a task that leaves 云电脑 for this computer is stopped too", async () => {
  // no message says where the task runs: the button's label, once it has
  // stayed off the cloud for settle
  for (const mode of ["本地电脑", "Mac"]) {
    const page = fakePage([{ sends: 1, reply: true, acts: [], mode, text: "已切回 Mac 环境", reasoning: "", finished: false }])
    const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1, idle: 200, settle: 5 })
    await expect(d.ask("x")).rejects.toMatchObject({ code: "doubao_acted" })
    expect(page.stops).toBe(1)
  }
  expect(local("云电脑")).toBe(false)
  expect(local("")).toBe(false)
})

// #1908 (CaFeeling): Seedream ran on 云电脑 (the app's log: computer_type
// "cloud", is_local_computer_on 0) while the mode button read 本地电脑 for a
// moment, and the plugin stopped the task at its first read, before the send
// was even seen: Doubao drew and charged, magpie answered 502 doubao_acted.

test("a task whose messages say 云电脑 is followed to its picture, whatever the mode button reads (#1908)", async () => {
  const url = "https://p3-flow-imagex-sign.byteimg.com/tos-cn-i-a9rns2rl98/1a2b3c.png~tplv-a9rns2rl98-image.png"
  const page = fakePage([
    // the issue's own read: before the send is seen
    { mode: "本地电脑", acts: [], images: [], sends: 0 },
    { sends: 1, reply: false, acts: [], mode: "本地电脑", runtime: "cloud", images: [], refused: 0 },
    { ...drew([], { finished: false, text: "" }), mode: "本地电脑", runtime: "cloud" },
    { ...drew([], { finished: false, text: "" }), mode: "本地电脑", runtime: "cloud" },
    { ...drew([url]), mode: "本地电脑", runtime: "cloud" },
  ])
  // settle is 1ms: the label stays 本地电脑 well past it, and the
  // messages still decide
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 2, settle: 1 })
  const r = await d.draw({ prompt: "生成点的图片" })
  expect(r.images).toEqual([url])
  expect(page.stops).toBe(0)
})

test("a message that says 本地电脑 stops the task at once, whatever the mode button reads", async () => {
  const page = fakePage([{ sends: 1, reply: true, acts: [], mode: "云电脑", runtime: "local", text: "已切回 Mac 环境", reasoning: "", finished: false }])
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1, idle: 200 })
  const err = await d.ask("x").catch((e) => e)
  expect(err).toMatchObject({ code: "doubao_acted", status: 502 })
  expect(err.message).toContain("切到了本地电脑")
  expect(page.stops).toBe(1)
  expect(page.calls.filter((c) => c === READ).length).toBe(1)
})

test("with no message saying, a mode button that reads 本地电脑 for a moment is waited out, before the send and after it", async () => {
  // before the send the label never counts: four reads, at least 80ms,
  // outlast settle's 50ms; after it, one read is less than settle
  const before = { mode: "本地电脑", acts: [], images: [], sends: 0 }
  const page = fakePage([
    before, before, before, before,
    { sends: 1, reply: false, acts: [], mode: "本地电脑", images: [] },
    { sends: 1, reply: false, acts: [], mode: "本地电脑", images: [] },
    { sends: 1, reply: true, acts: [], mode: "云电脑", text: "Hello", reasoning: "", finished: true, reason: "succeed" },
  ])
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 20, settle: 50 })
  expect((await d.ask("x")).text).toBe("Hello")
  expect(page.stops).toBe(0)
})

test("a text reply is answered and its finished task is not stopped", async () => {
  const page = fakePage([{ sends: 1, reply: true, acts: [], mode: "云电脑", text: "Hello", reasoning: "", finished: true, reason: "succeed" }])
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  expect((await d.ask("x")).text).toBe("Hello")
  expect(page.stops).toBe(0)
})

test("an ask that ends before the reply did stops Doubao's task: aborted, or timed out", async () => {
  const running = () => fakePage([{ sends: 1, reply: true, acts: [], mode: "云电脑", text: "a", reasoning: "", finished: false }])
  const page = running()
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 2 })
  const ac = new AbortController()
  const p = d.ask("x", { signal: ac.signal })
  setTimeout(() => ac.abort(), 20)
  await expect(p).rejects.toBeDefined()
  expect(page.stops).toBe(1)
  const idle = running()
  await expect(new Doubao({ app: fakeApp, openPage: async () => idle, poll: 1, idle: 20 }).ask("x")).rejects.toMatchObject({ code: "doubao_timeout" })
  expect(idle.stops).toBe(1)
})

test("the plugin answers an agent that acts with an error, whole and streamed, never a 200", async () => {
  const acting = () => fakePage([{ sends: 1, reply: true, acts: ["运行代码"], mode: "云电脑", text: "我来运行", reasoning: "", finished: false }])
  const d = new Doubao({ app: fakeApp, openPage: async () => acting(), poll: 1 })
  const p = I.createPlugin({ doubao: d, newId: ids })
  const loader = await p.auth.loader(async () => ({}))
  const whole = await loader.fetch(req({ model: "auto", messages: [{ role: "user", content: "fix the bug" }] }))
  expect(whole.status).toBe(502)
  expect((await whole.json()).error.type).toBe("doubao_acted")
  const streamed = await loader.fetch(req({ model: "auto", stream: true, messages: [{ role: "user", content: "fix the bug" }] }))
  const body = await streamed.text()
  expect(streamed.status === 502 || body.includes("doubao_acted")).toBe(true)
  expect(body).not.toContain("我来运行")
})

// fakeDom is a page's document as READ and STOP read it: receive_message
// elements carrying their message on a React fiber, and the mode button.
function fakeDom({ messages = [], mode = "云电脑", mode240 = null, sends = 1, sent = [], buttons = [], dialog = [], device = null }) {
  const pressed = []
  const el = (props) => ({ ...props, dispatchEvent(e) { if (e.type === "click") pressed.push(props.name) }, getAttribute: (k) => (k === "class" ? props.cls ?? "" : null) })
  const fiber = (m) => ({ __reactFiber$x: { memoizedProps: {}, return: { memoizedProps: { message: m } } } })
  const received = messages.map((m) => el({ name: "reply", ...fiber(m) }))
  const modeButton = mode240 == null && mode != null ? el({ name: "mode", innerText: mode }) : null
  const mode240Button = mode240 == null ? null : el({ name: "mode240", innerText: mode240 })
  // the device the task runs on, as the 147 build of 豆包工作 mentions it in
  // the editor (#2618)
  const mention = device ? { type: "inputEngineMention", attrs: { id: "environment://device?did=&app_id=0&device_class=1", label: device, mentionType: "device" } } : null
  const all = {
    ".ProseMirror": [{ editor: { getJSON: () => ({ type: "doc", content: mention ? [{ type: "paragraph", content: [mention] }] : [] }) } }],
    "[data-testid=send_message]": Array.from({ length: Math.max(sends, sent.length) }, (_, i) => el({ name: "sent", ...(sent[i] ? fiber(sent[i]) : {}) })),
    "[data-testid=receive_message]": received,
    "[data-testid=chat_input_action_mode]": modeButton ? [modeButton] : [],
    "[data-testid=config-action-toolbar] button[aria-haspopup=menu]": mode240Button ? [mode240Button] : [],
    "[data-testid=chat_input_local_break_button]": buttons.filter((b) => b.name === "break").map(el),
    "[data-testid=stop_generate]": buttons.filter((b) => b.name === "stop").map(el),
    "[role=dialog] button, [role=alertdialog] button": dialog.map((t) => el({ name: t, innerText: t })),
  }
  const document = { querySelectorAll: (s) => all[s] ?? [], querySelector: (s) => (all[s] ?? [])[0] ?? null, body: {} }
  class MouseEvent { constructor(type) { this.type = type } }
  const run = (expr) => vm.runInNewContext(expr, { document, window: {}, MouseEvent, PointerEvent: MouseEvent, setTimeout, Promise, JSON, String, Object, Set, Array, location: { href: "" }, performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null } })
  return { run, pressed }
}

const textBlock = (text, extra = {}) => ({ block_type: 10000, block_id: "t" + text, content: { text_block: { text } }, ...extra })

test("READ names what the agent did, from every reply of the task, and reads the mode", async () => {
  const quiet = fakeDom({ messages: [{ message_id: 1, content_blocks_v2: [textBlock("Hello")], ext: { is_finish: "1" } }] })
  expect(await quiet.run(READ)).toMatchObject({ text: "Hello", acts: [], mode: "云电脑", finished: true })
  const acting = fakeDom({
    mode: "本地电脑",
    messages: [
      { message_id: 1, content_blocks_v2: [{ block_type: 10019, block_id: "f", content: {} }, { block_type: 10087, block_id: "d", content: {} }], ext: {} },
      { message_id: 2, content_blocks_v2: [textBlock("已改好"), { block_type: 10024, block_id: "g", content: {} }, { block_type: 10019, block_id: "f2", content: {} }], ext: {} },
    ],
  })
  const r = await acting.run(READ)
  expect(r.acts).toEqual([ACTS[10019], ACTS[10087], ACTS[10024]])
  expect(r.mode).toBe("本地电脑")
  expect(local(r.mode)).toBe(true)
  // web search only reads, and thinking is reasoning
  const searching = fakeDom({ messages: [{ message_id: 1, content_blocks_v2: [{ block_type: 10004, block_id: "q", content: {} }, { block_type: 10040, block_id: "k", content: {} }, textBlock("hm", { parent_id: "k" })], ext: {} }] })
  expect(await searching.run(READ)).toMatchObject({ acts: [], reasoning: "hm" })
  // before any reply: still what the mode is
  expect(await fakeDom({ messages: [], mode: "本地电脑", sends: 0 }).run(READ)).toMatchObject({ reply: false, acts: [], mode: "本地电脑" })
})

// The 147 build of 豆包工作 has no mode button at all: the device the task
// runs on sits in the editor as a mention (plugins#2618).
test("READ reads the device the 147 build mentions in the editor where the mode button used to be (#2618)", async () => {
  const here = await fakeDom({ messages: [], mode: null, device: "本地电脑", sends: 0 }).run(READ)
  expect(here.mode).toBe("本地电脑")
  expect(local(here.mode)).toBe(true)
  const cloud = await fakeDom({ messages: [], mode: null, device: "云电脑", sends: 0 }).run(READ)
  expect(cloud.mode).toBe("云电脑")
  expect(local(cloud.mode)).toBe(false)
  // a build with a mode button keeps reading the button, not the mention
  const both = await fakeDom({ messages: [], mode: "本地电脑", device: "云电脑", sends: 0 }).run(READ)
  expect(both.mode).toBe("本地电脑")
})

// fakeEditor is the 147 build's new task: no mode button, the device a
// mention in the editor. devices are the labels it reads in turn (the last
// one kept, null for none); written is what insertContent put there.
function fakeEditor({ devices, drops = false }) {
  const mention = (label) => ({ type: "inputEngineMention", attrs: { id: "environment://device?did=&app_id=0&device_class=1", label, mentionType: "device" } })
  let reads = 0, written = null
  const editor = {
    getJSON() {
      if (written) return { type: "doc", content: written }
      const label = devices[Math.min(reads++, devices.length - 1)]
      return { type: "doc", content: [{ type: "paragraph", content: label ? [mention(label)] : [] }] }
    },
    getText: () => (written ?? []).map((p) => p.content.map((n) => n.text ?? "").join("")).join("\n"),
    chain() {
      const c = { clearContent: () => ((written = []), c), insertContent: (v) => ((written = JSON.parse(JSON.stringify(drops ? v.map((p) => ({ ...p, content: p.content.filter((n) => n.type === "text") })) : v))), c), focus: () => c, run: () => true }
      return c
    },
  }
  const document = { querySelectorAll: (s) => (s === ".ProseMirror" ? [{ editor }] : []), querySelector: (s) => (s === ".ProseMirror" ? { editor } : null), body: {} }
  const run = (expr) => vm.runInNewContext(expr, { document, window: {}, setTimeout: (f) => setTimeout(f, 0), Promise, JSON, String, Object, Set, Array, location: { href: "" }, performance: { getEntriesByType: () => [] } })
  return { run, written: () => written, mention }
}

test("CLOUD goes on where the 147 build's editor names 云电脑, and on nothing else (#2618)", async () => {
  expect(await fakeEditor({ devices: ["云电脑"] }).run(CLOUD)).toBe("")
  // the mention can come after the editor does, or change as the task opens
  expect(await fakeEditor({ devices: [null, null, "本地电脑", "云电脑"] }).run(CLOUD)).toBe("")
  expect(await fakeEditor({ devices: ["云电脑", "本地电脑"] }).run(CLOUD)).toBe("the editor's device is 本地电脑, not 云电脑")
  expect(await fakeEditor({ devices: ["Mac"] }).run(CLOUD)).toBe("the editor's device is Mac, not 云电脑")
  expect(await fakeEditor({ devices: [null] }).run(CLOUD)).toBe("no mode button")
})

test("a request whose device isn't the cloud is refused before anything is typed (#2618)", async () => {
  const page = fakePage([{ sends: 1, reply: true, acts: [], mode: "本地电脑", text: "好", reasoning: "", finished: true }], { steps: { cloud: "the editor's device is 本地电脑, not 云电脑" } })
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  await expect(d.ask("hi")).rejects.toThrow("the editor's device is 本地电脑, not 云电脑")
  expect(page.calls.some((c) => c.includes("insertContent"))).toBe(false)
  expect(page.calls).not.toContain(SEND)
})

test("the prompt goes in after the editor's device, which stays (#2618)", async () => {
  const cloud = fakeEditor({ devices: ["云电脑"] })
  expect(await cloud.run(fill("one\n\ntwo"))).toBe(8)
  expect(cloud.written()).toEqual([
    { type: "paragraph", content: [cloud.mention("云电脑"), { type: "text", text: "one" }] },
    { type: "paragraph", content: [] },
    { type: "paragraph", content: [{ type: "text", text: "two" }] },
  ])
  // an editor with no device in it is written as before
  const old = fakeEditor({ devices: [null] })
  expect(await old.run(fill("one"))).toBe(3)
  expect(old.written()).toEqual([{ type: "paragraph", content: [{ type: "text", text: "one" }] }])
  // a device the editor doesn't take back is said, and nothing is sent
  expect(await fakeEditor({ devices: ["云电脑"], drops: true }).run(fill("one"))).toBe(-2)
})

// The 147 build renamed the 推理强度 levels (较快 / 均衡 / 深度): the same
// levels by other names (plugins#2618).
test("a renamed 推理强度 level is the level it means (#2618)", () => {
  expect(effortOf("较快")).toBe("low")
  expect(effortOf("均衡")).toBe("medium")
  expect(effortOf("深度")).toBe("high")
  // a level a build kept keeps its own name
  expect(effortOf("低")).toBe("low")
  expect(effortOf("最高")).toBe("max")
  // the client's effort still picks one of the levels the model has, by
  // whichever name that build uses, and answers the level's own name (what
  // EFFORT / effortAt then look for, with every name it goes by)
  expect(effortFor("high", ["较快", "均衡", "深度"])).toBe("高")
  expect(effortFor("low", ["较快", "均衡", "深度"])).toBe("低")
  // a build that kept its own names answers them
  expect(effortFor("high", ["低", "高"])).toBe("高")
  // a name that is no level is none
  expect(effortOf("medium-ish")).toBe("")
});

test("READ reads Doubao 2.40's mode button, labelled 本地运行 / 云端运行 without the old testid", async () => {
  const cloud = await fakeDom({ messages: [], mode240: "云端运行", sends: 0 }).run(READ)
  expect(cloud.mode).toBe("云端运行")
  expect(local(cloud.mode)).toBe(false)
  const here = await fakeDom({ messages: [], mode240: "本地运行", sends: 0 }).run(READ)
  expect(here.mode).toBe("本地运行")
  expect(local(here.mode)).toBe(true)
})

// A task's messages carry where it runs as the app's own
// ext.general_task_param, a JSON string whose runtime_type is the app's
// RuntimeType (1 Cloud_VM, 2 Local_PC, 3 Cloud_Host); the app reports
// is_local_computer_on "1" for Local_PC alone. Shapes from Doubao 2.38.20's
// page JS (hot_update_biz.pak 1.0.11.11), not captured from a real task.
const taskParam = (runtime_type) => JSON.stringify({ runtime_type, agent_task_param: {}, client_option: {} })

test("READ says where the task runs from its messages, not from the mode button (#1908)", async () => {
  // the issue's case: the sent message is on 云电脑, the button reads 本地电脑
  const sent = { message_id: "", local_message_id: "l1", content_blocks_v2: [textBlock("生成点的图片")], ext: { general_task_param: taskParam(1) } }
  expect(await fakeDom({ sent: [sent], mode: "本地电脑" }).run(READ)).toMatchObject({ reply: false, mode: "本地电脑", runtime: "cloud" })
  // a reply that says this computer is this computer, even beside a cloud one
  const reply = (rt) => ({ message_id: 2, content_blocks_v2: [textBlock("已切回 Mac 环境")], ext: { general_task_param: taskParam(rt) } })
  expect(await fakeDom({ sent: [sent], messages: [reply(2)] }).run(READ)).toMatchObject({ reply: true, mode: "云电脑", runtime: "local" })
  expect(await fakeDom({ sent: [sent], messages: [reply(3)], mode: "本地电脑" }).run(READ)).toMatchObject({ runtime: "cloud" })
  // nothing says: none set, none parsed, or no message on the element
  const bare = { message_id: 3, content_blocks_v2: [textBlock("hi")], ext: { general_task_param: "{" } }
  expect(await fakeDom({ messages: [bare, { ...bare, ext: {} }, { ...bare, ext: { general_task_param: taskParam(0) } }] }).run(READ)).toMatchObject({ runtime: "" })
  expect(await fakeDom({ messages: [], sends: 1 }).run(READ)).toMatchObject({ runtime: "" })
  expect(RUNTIME).toEqual({ 1: "cloud", 2: "local", 3: "cloud" })
})

// fakeModeDom is the mode button and its menu as CLOUD presses them. The
// button reads labels in turn (the last one kept) until 云电脑 is picked in
// its menu; the first lost presses of the button open nothing, as a press
// on a button the page is replacing.
function fakeModeDom({ labels, lost = 0 }) {
  let reads = 0, open = false, presses = 0, picked = false
  const button = { get innerText() { return picked ? "云电脑" : labels[Math.min(reads++, labels.length - 1)] }, dispatchEvent(e) { if (e.type === "pointerdown" && ++presses > lost) open = true } }
  const item = (t) => ({ innerText: t, dispatchEvent(e) { if (e.type === "pointerdown" && open && t === "云电脑") { picked = true; open = false } } })
  const items = [item("本地电脑"), item("云电脑")]
  const all = { "[data-testid=chat_input_action_mode]": [button], "[role=menuitem]": items }
  const document = { querySelectorAll: (s) => (s === "[role=menuitem]" && !open ? [] : all[s] ?? []), querySelector: (s) => (s === "[role=menuitem]" && !open ? null : (all[s] ?? [])[0] ?? null), body: {} }
  class MouseEvent { constructor(type) { this.type = type } }
  const run = (expr) => vm.runInNewContext(expr, { document, window: {}, MouseEvent, PointerEvent: MouseEvent, setTimeout, Promise, JSON, String, Object, Set, Array, location: { href: "" }, performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null } })
  return { run, presses: () => presses, picked: () => picked }
}

test("CLOUD reads the mode button once it settles: a new task's stale 云电脑 is not taken for its own (#1908)", async () => {
  const stale = fakeModeDom({ labels: ["云电脑", "本地电脑"] })
  expect(await stale.run(CLOUD)).toBe("")
  expect(stale.picked()).toBe(true)
  // a task already on 云电脑 is left alone
  const there = fakeModeDom({ labels: ["云电脑"] })
  expect(await there.run(CLOUD)).toBe("")
  expect(there.presses()).toBe(0)
})

test("CLOUD presses the mode button again when its menu didn't open (#1908: no 云电脑 in the mode menu)", async () => {
  const dom = fakeModeDom({ labels: ["本地电脑"], lost: 1 })
  expect(await dom.run(CLOUD)).toBe("")
  expect(dom.presses()).toBe(2)
  expect(dom.picked()).toBe(true)
})

// fakeModeDom240 is Doubao 2.40's mode button: no chat_input_action_mode
// testid, labelled 本地运行 / 云端运行 inside the input's
// config-action-toolbar, opened on click(), with 在云端运行 / 在本地电脑运行
// as its menu items.
function fakeModeDom240({ labels, lost = 0 }) {
  let reads = 0, open = false, presses = 0, picked = false
  const shown = () => (picked ? "云端运行" : labels[Math.min(reads++, labels.length - 1)])
  const button = {
    get innerText() { return shown() },
    getAttribute: (k) => (k === "aria-label" ? shown() : null),
    click() { if (++presses > lost) open = true },
  }
  const item = (t, cloud) => ({ innerText: t, dispatchEvent(e) { if (e.type === "pointerdown" && open && cloud) { picked = true; open = false } } })
  const items = [item("在本地电脑运行", false), item("在云端运行", true)]
  const all = { "[data-testid=config-action-toolbar] button[aria-haspopup=menu]": [button], "[role=menuitem]": items }
  const document = { querySelectorAll: (s) => (s === "[role=menuitem]" && !open ? [] : all[s] ?? []), querySelector: (s) => (s === "[role=menuitem]" && !open ? null : (all[s] ?? [])[0] ?? null), body: {} }
  class MouseEvent { constructor(type) { this.type = type } }
  const run = (expr) => vm.runInNewContext(expr, { document, window: {}, MouseEvent, PointerEvent: MouseEvent, setTimeout, Promise, JSON, String, Object, Set, Array, location: { href: "" }, performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null } })
  return { run, presses: () => presses, picked: () => picked }
}

test("CLOUD switches Doubao 2.40's 本地运行 button to 云端运行 through 在云端运行", async () => {
  const here = fakeModeDom240({ labels: ["本地运行"] })
  expect(await here.run(CLOUD)).toBe("")
  expect(here.presses()).toBe(1)
  expect(here.picked()).toBe(true)
  // a task already on 云端运行 is left alone
  const cloud = fakeModeDom240({ labels: ["云端运行"] })
  expect(await cloud.run(CLOUD)).toBe("")
  expect(cloud.presses()).toBe(0)
  // a click the page lost is tried again
  const lost = fakeModeDom240({ labels: ["本地运行"], lost: 1 })
  expect(await lost.run(CLOUD)).toBe("")
  expect(lost.presses()).toBe(2)
  expect(lost.picked()).toBe(true)
})

test("STOP presses the break button a running task shows, the reply's 停止 else, and confirms", async () => {
  const running = fakeDom({ buttons: [{ name: "break", cls: "break-btn !hidden" }, { name: "break", cls: "break-btn" }], dialog: ["取消", "停止"] })
  expect(await running.run(STOP)).toBe("")
  expect(running.pressed).toEqual(["break", "停止"])
  const reply = fakeDom({ buttons: [{ name: "break", cls: "break-btn !hidden" }, { name: "stop" }] })
  expect(await reply.run(STOP)).toBe("")
  expect(reply.pressed).toEqual(["stop"])
  expect(await fakeDom({}).run(STOP)).toBe("no stop button")
})

// ---- cdp ----

// openChild is what spawn returns for /usr/bin/open in these tests: it
// reports the exit status open would, and the stderr it printed. hang is an
// open that never closes (a launch waiting on Gatekeeper's prompt).
// The copy chooses the port for its DevTools server itself and writes it
// into its profile (DevToolsActivePort): the fake copy does the same.
const COPY_PORT = 4321
const fakeCopy = (dir, port = COPY_PORT) => {
  const profile = path.join(dir, "profile")
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(profile, "DevToolsActivePort"), `${port}\n/devtools/browser/fake\n`)
}

// a copy that comes up a moment later, as a real one does: it writes the
// port it took into its profile only once it has one
const fakeCopySoon = (dir, port, ms) => {
  setTimeout(() => fakeCopy(dir, port), ms)
}

const openChild = ({ code = 0, signal = null, err = "", hang = false } = {}) => ({
  stderr: { on: (ev, cb) => { if (ev === "data" && err) queueMicrotask(() => cb(err)) } },
  once: (ev, cb) => { if (!hang && ev === "close") queueMicrotask(() => cb(code, signal)) },
  removeListener() {},
  unref() {},
})

test("App reuses its own running app and never drives a port someone else took", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    fs.writeFileSync(path.join(dir, "port"), "4567")
    const bin = path.join(dir, "app")
    fs.writeFileSync(bin, "")
    const spawned = []
    const mk = (pages) =>
      new App({
        binary: bin,
        dataDir: dir,
        owns,
        spawn: (...a) => { spawned.push(a); fakeCopy(dir); return { unref() {} } },
        others: () => [],
        fetchImpl: async (url) => Response.json(String(url).includes(":4567/") ? pages : [{ type: "page", url: "doubao://doubao-chat/chat" }]),
      })
    expect(await mk([{ type: "page", url: "doubao://doubao-chat/chat" }]).start()).toBe(4567)
    expect(spawned.length).toBe(0)
    const port = await mk([{ type: "page", url: "https://example.com" }]).start({ timeout: 2000 })
    expect(port).not.toBe(4567)
    expect(spawned[0][1]).toEqual(["--remote-debugging-port=0", `--user-data-dir=${path.join(dir, "profile")}`])
    expect(fs.readFileSync(path.join(dir, "port"), "utf8")).toBe(String(port))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("bundleOf gives the innermost .app a binary lives in", () => {
  expect(bundleOf("/Applications/Doubao.app/Contents/Helpers/Doubao Browser.app/Contents/MacOS/Doubao Browser"))
    .toBe("/Applications/Doubao.app/Contents/Helpers/Doubao Browser.app")
  expect(bundleOf("/Applications/Doubao.app/Contents/MacOS/Doubao")).toBe("/Applications/Doubao.app")
  expect(bundleOf("/usr/local/bin/tool")).toBe("")
  // a folder named *.app is not a bundle unless it has Contents/MacOS
  expect(bundleOf("/tmp/not-a-bundle.app/bin/tool")).toBe("")
})

function macBundleFixture(dir) {
  // App recognizes bundles by their macOS path separators, even on a Windows test host.
  const bundle = path.join(dir, "Doubao.app").split(path.sep).join("/")
  const bin = `${bundle}/Contents/MacOS/Doubao`
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  fs.writeFileSync(bin, "")
  return { bundle, bin }
}

// Started directly, a macOS app is attributed to the process that started
// it (magpie) in TCC, so the app sees its 辅助功能 grant as missing. It is
// started through LaunchServices instead, which makes it its own subject.
test("App starts a macOS bundle through LaunchServices, with the profile and port as its arguments", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bundle, bin } = macBundleFixture(dir)
    const spawned = []
    const app = new App({
      binary: bin,
      dataDir: dir,
      owns,
      platform: "darwin",
      others: () => [],
      spawn: (...a) => { spawned.push(a); fakeCopy(dir); return openChild() },
      fetchImpl: async () => Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }]),
    })
    const port = await app.start({ timeout: 2000 })
    expect(spawned[0][0]).toBe("/usr/bin/open")
    expect(spawned[0][1]).toEqual([
      "-n", "-a", bundle,
      "--args", "--remote-debugging-port=0", `--user-data-dir=${path.join(dir, "profile")}`,
    ])
    expect(fs.readFileSync(path.join(dir, "port"), "utf8")).toBe(String(port))
    expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toBe(`open ${port}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A copy started by an older version, or by another program, is attributed
// to that program in TCC: its 辅助功能 stays off, so it is never reused.
test("App refuses a macOS copy it did not start through LaunchServices", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    fs.writeFileSync(path.join(dir, "port"), "4567")
    const spawned = []
    const mk = (launched) => {
      if (launched == null) fs.rmSync(path.join(dir, "launched"), { force: true })
      else fs.writeFileSync(path.join(dir, "launched"), launched)
      return new App({
        binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [],
        spawn: (...a) => { spawned.push(a); return { unref() {} } },
        fetchImpl: async () => Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }]),
      })
    }
    // the marker names another port: the copy answering now is another one
    await expect(mk("open 9999").start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    // a marker from before ports were kept says nothing about this copy
    await expect(mk("open").start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    await expect(mk("spawn 4567").start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    // no marker at all: not this version's copy
    await expect(mk(null).start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    expect(spawned.length).toBe(0)
    // the marker naming this copy's port: ours, reused
    expect(await mk("open 4567").start({ timeout: 2000 })).toBe(4567)
    expect(spawned.length).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// open refuses the bundle itself (damaged, quarantined, no GUI session) and
// says why; waiting on the debugging port would only report a timeout.
test("App reports open's refusal at once instead of timing out", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [],
      spawn: () => openChild({ code: 1, err: "The application cannot be opened for an unexpected reason." }),
      fetchImpl: async () => { throw Error("refused") },
    })
    const started = Date.now()
    const err = await app.start({ timeout: 5000 }).catch((e) => e)
    expect(err).toMatchObject({ code: "app_launch_failed" })
    expect(err.message).toContain("cannot be opened")
    expect(Date.now() - started).toBeLessThan(1000)
    expect(fs.existsSync(path.join(dir, "launched"))).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A copy found through ps on this profile has no port file to check: its
// marker is what says whether this version started it through
// LaunchServices.
test("App refuses its own profile's copy when the marker does not name it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const own = `${bin} --remote-debugging-port=4321 --user-data-dir=${path.join(dir, "profile")}`
    const spawned = []
    const mk = (launched) => {
      if (launched == null) fs.rmSync(path.join(dir, "launched"), { force: true })
      else fs.writeFileSync(path.join(dir, "launched"), launched)
      return new App({
        binary: bin, dataDir: dir, owns, platform: "darwin",
        others: () => [own],
        spawn: (...a) => { spawned.push(a); return openChild() },
        fetchImpl: async () => Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }]),
      })
    }
    await expect(mk(null).start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    await expect(mk("spawn 4321").start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    await expect(mk("open 9999").start({ timeout: 2000 })).rejects.toMatchObject({ code: "app_stale" })
    expect(spawned.length).toBe(0)
    // the marker naming this copy's port: ours, waited for
    expect(await mk("open 4321").start({ timeout: 2000 })).toBe(4321)
    expect(spawned.length).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("App starts a bundle's binary directly where LaunchServices is not there", async () => {
  for (const platform of ["linux", "win32"]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
    try {
      const bin = path.join(dir, "Doubao.app", "Contents", "MacOS", "Doubao")
      fs.mkdirSync(path.dirname(bin), { recursive: true })
      fs.writeFileSync(bin, "")
      fs.writeFileSync(path.join(dir, "port"), "4567")
      const spawned = []
      const mk = (pages) =>
        new App({
          binary: bin, dataDir: dir, owns, platform, others: () => [],
          spawn: (...a) => { spawned.push(a); fakeCopy(dir); return openChild() },
          fetchImpl: async () => Response.json(pages),
        })
      // a copy already up is reused, with no marker to check
      expect(await mk([{ type: "page", url: "doubao://doubao-chat/chat" }]).start({ timeout: 2000 })).toBe(4567)
      expect(spawned.length).toBe(0)
      // and a start runs the binary itself, not open
      fs.rmSync(path.join(dir, "port"), { force: true })
      const port = await mk([{ type: "page", url: "doubao://doubao-chat/chat" }]).start({ timeout: 2000 })
      expect(spawned[0][0]).toBe(bin)
      expect(spawned[0][1]).toEqual(["--remote-debugging-port=0", `--user-data-dir=${path.join(dir, "profile")}`])
      expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toBe(`spawn ${port}`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

// open may still be running when the deadline passes (a launch waiting on
// Gatekeeper's first-launch prompt). start fails within its timeout, and
// the marker stays: the copy can still come up on the port, and without it
// the next start would refuse the plugin's own window as app_stale.
test("App binds a macOS start's open by the timeout", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [],
      spawn: () => openChild({ hang: true }),
      fetchImpl: async () => { throw Error("refused") },
    })
    const started = Date.now()
    const err = await app.start({ timeout: 1000 }).catch((e) => e)
    expect(err).toMatchObject({ code: "app_start_timeout" })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toMatch(/^open \d+$/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("App stops a macOS start's open when the signal aborts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const ac = new AbortController()
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [],
      spawn: () => openChild({ hang: true }),
      fetchImpl: async () => { throw Error("refused") },
    })
    const started = Date.now()
    setTimeout(() => ac.abort(), 50)
    const err = await app.start({ timeout: 10000, signal: ac.signal }).catch((e) => e)
    expect(err?.name).toBe("AbortError")
    expect(Date.now() - started).toBeLessThan(1000)
    // still maybe on its way up: marked as this version's
    expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toMatch(/^open \d+$/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("App says at once that a copy the user opened keeps it from starting", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const bin = path.join(dir, "app")
    fs.writeFileSync(bin, "")
    const spawned = []
    // the single-instance rule is macOS's: Windows keeps a copy per profile,
    // so a copy the user opened there doesn't keep this one from starting
    // (#1117). Pinned, or this waits out the whole timeout on a Windows host.
    const mk = (others) =>
      new App({ binary: bin, dataDir: dir, owns, platform: "darwin", others: () => others, spawn: (...a) => { spawned.push(a); return { unref() {} } }, fetchImpl: async () => { throw Error("refused") } })
    await expect(mk([bin]).start({ timeout: 60000 })).rejects.toMatchObject({ code: "app_busy" })
    await expect(mk([`${bin} --type=gpu --user-data-dir=/elsewhere`]).start({ timeout: 60000 })).rejects.toMatchObject({ code: "app_busy" })
    expect(spawned.length).toBe(0)
    // its own copy, still starting, is waited for
    await expect(mk([`${bin} --user-data-dir=${path.join(dir, "profile")}`]).start({ timeout: 500 })).rejects.toMatchObject({ code: "app_start_timeout" })
    expect(spawned.length).toBe(1)
    expect(fs.existsSync(path.join(dir, "port"))).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// #1117: on Windows a second launch handed itself to the copy already up
// on the plugin's profile, and start waited on a port nothing listened on
test("App waits for its own copy on that copy's port instead of starting another", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const bin = path.join(dir, "app.exe")
    fs.writeFileSync(bin, "")
    fs.writeFileSync(path.join(dir, "port"), "1111")
    const spawned = []
    const own = `"${bin}" --remote-debugging-port=4321 --user-data-dir=${path.join(dir, "profile")}`
    let ready = false
    setTimeout(() => (ready = true), 600)
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "win32",
      // a copy the user opened on their own profile doesn't count on Windows
      others: () => [`"${bin}"`, own],
      spawn: (...a) => { spawned.push(a); return { unref() {} } },
      fetchImpl: async (url) => {
        if (!String(url).includes(":4321/") || !ready) throw Error("refused")
        return Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }])
      },
    })
    expect(await app.start({ timeout: 5000 })).toBe(4321)
    expect(spawned.length).toBe(0)
    expect(fs.readFileSync(path.join(dir, "port"), "utf8")).toBe("4321")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A copy that crashed leaves the port it took behind in the profile
// (DevToolsActivePort). That port is not the port of the copy that starts
// next, and the marker must not name it: a marker naming another port
// makes the next start refuse the plugin's own copy as app_stale (#2596).
test("App does not let a leftover DevToolsActivePort poison the copy it starts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const profile = path.join(dir, "profile")
    fs.mkdirSync(profile, { recursive: true })
    // a run that crashed: its port is still in the profile, the port file
    // names a port nothing listens on, and the marker names the old port
    fs.writeFileSync(path.join(profile, "DevToolsActivePort"), "4321\n/devtools/browser/fake\n")
    fs.writeFileSync(path.join(dir, "port"), "1111")
    fs.writeFileSync(path.join(dir, "launched"), "open 4321")
    const spawned = []
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [],
      spawn: (...a) => { spawned.push(a); fakeCopySoon(dir, 5678, 600); return openChild() },
      fetchImpl: async (url) => {
        if (!String(url).includes(":5678/")) throw Error("refused")
        return Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }])
      },
    })
    expect(await app.start({ timeout: 5000 })).toBe(5678)
    expect(spawned.length).toBe(1)
    // the marker names the port the copy took, not the one left behind
    expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toBe("open 5678")
    expect(fs.readFileSync(path.join(dir, "port"), "utf8")).toBe("5678")
    // and the next start finds that copy, instead of refusing it
    expect(await app.start({ timeout: 5000 })).toBe(5678)
    expect(spawned.length).toBe(1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A start that timed out leaves the port file behind, while the copy that
// is really up took a port of its own and wrote it into the profile. The
// copy is found on the port it took (#2596).
test("App finds the copy on the port it took, not on a port file left over", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const profile = path.join(dir, "profile")
    fs.mkdirSync(profile, { recursive: true })
    fs.writeFileSync(path.join(profile, "DevToolsActivePort"), "5678\n/devtools/browser/fake\n")
    // the port file of a run that timed out before it was updated
    fs.writeFileSync(path.join(dir, "port"), "1111")
    // this version's copy, its port not read yet
    fs.writeFileSync(path.join(dir, "launched"), "open 0")
    const spawned = []
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [],
      spawn: (...a) => { spawned.push(a); return openChild() },
      fetchImpl: async (url) => {
        if (!String(url).includes(":5678/")) throw Error("refused")
        return Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }])
      },
    })
    expect(await app.start({ timeout: 2000 })).toBe(5678)
    expect(spawned.length).toBe(0)
    // the port the copy took is the port file's too
    expect(fs.readFileSync(path.join(dir, "port"), "utf8")).toBe("5678")
    // and the marker names it
    expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toBe("open 5678")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A copy of this profile that chose the port for itself
// (--remote-debugging-port=0) and is still coming up has no port to be
// waited on yet: that copy is waited for all the same, not started a
// second time (#2596).
test("App waits for its own copy that is still coming up, instead of starting a second one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const { bin } = macBundleFixture(dir)
    const mine = `--user-data-dir=${path.join(dir, "profile")}`
    const booting = `${bin} --remote-debugging-port=0 ${mine}`
    // this version's copy, through LaunchServices, its port not read yet
    fs.writeFileSync(path.join(dir, "launched"), "open 0")
    const spawned = []
    const app = new App({
      binary: bin, dataDir: dir, owns, platform: "darwin", others: () => [booting],
      spawn: (...a) => { spawned.push(a); return openChild() },
      fetchImpl: async (url) => {
        if (!String(url).includes(":5678/")) throw Error("refused")
        return Response.json([{ type: "page", url: "doubao://doubao-chat/chat" }])
      },
    })
    // the copy comes up on a port of its own choosing, a moment later
    fakeCopySoon(dir, 5678, 300)
    expect(await app.start({ timeout: 5000 })).toBe(5678)
    expect(spawned.length).toBe(0)
    expect(fs.readFileSync(path.join(dir, "port"), "utf8")).toBe("5678")
    expect(fs.readFileSync(path.join(dir, "launched"), "utf8")).toBe("open 5678")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("copies lists the binary's own processes only", () => {
  expect(copies("/no/such/binary-" + Date.now())).toEqual([])
  const wmi = ["C:\\D\\Doubao.exe --remote-debugging-port=5 --user-data-dir=C:\\p", "C:\\D\\Doubao.exe --type=renderer --user-data-dir=C:\\p", "", "\"C:\\D\\Doubao.exe\""].join("\r\n")
  let asked
  expect(copies("C:\\D\\Doubao.exe", "win32", (cmd, args) => { asked = [cmd, args.at(-1)]; return wmi })).toEqual(["C:\\D\\Doubao.exe --remote-debugging-port=5 --user-data-dir=C:\\p", "\"C:\\D\\Doubao.exe\""])
  expect(asked[0]).toBe("powershell.exe")
  expect(asked[1]).toContain("Name='Doubao.exe'")
  expect(copies("C:\\D\\Doubao.exe", "win32", () => { throw Error("no wmi") })).toEqual([])
  expect(portIn("x --remote-debugging-port=9222 y")).toBe(9222)
  expect(portIn("x")).toBe(0)

})

test("waitSignedIn says the app not starting at once, and waits for a window still loading", async () => {
  const busy = new Doubao({ app: { start: async () => { throw Object.assign(Error("busy"), { code: "app_busy" }) } }, poll: 1 })
  await expect(busy.waitSignedIn({ timeout: 60000 })).rejects.toMatchObject({ code: "app_busy" })
  let n = 0
  const loading = new Doubao({ app: fakeApp, openPage: async () => (++n < 2 ? null : fakePage([])), poll: 1 })
  expect(await loading.waitSignedIn({ timeout: 60000 })).toMatchObject({ signedIn: true })
})

test("App says when the app is not installed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dw-"))
  try {
    const app = new App({ binary: path.join(dir, "nope"), dataDir: dir, owns, fetchImpl: async () => { throw Error("refused") } })
    await expect(app.start()).rejects.toMatchObject({ code: "app_missing" })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

class FakeWS {
  constructor(url) {
    this.url = url
    this.sent = []
    queueMicrotask(() => this.onopen?.())
  }
  send(s) {
    const m = JSON.parse(s)
    this.sent.push(m)
    queueMicrotask(() => {
      if (m.params?.expression === "throw") this.onmessage({ data: JSON.stringify({ id: m.id, result: { exceptionDetails: { exception: { description: "Error: boom\n at x" } } } }) })
      else this.onmessage({ data: JSON.stringify({ id: m.id, result: { result: { value: m.params?.expression === "1+1" ? 2 : null } } }) })
    })
  }
  close() { this.onclose?.() }
}

// SilentWS opens, and answers nothing: a renderer busy with a long task
class SilentWS {
  constructor(url) {
    this.url = url
    this.sent = []
    queueMicrotask(() => this.onopen?.())
  }
  send(s) { this.sent.push(JSON.parse(s)) }
  close() { this.onclose?.() }
}

test("Page evaluates, turns page exceptions into errors, and fails calls once closed", async () => {
  const page = await Page.open(1, (t) => t.url.includes("chat"), {
    fetchImpl: async () => Response.json([{ type: "page", url: "doubao://doubao-chat/chat", webSocketDebuggerUrl: "ws://x" }]),
    WebSocketImpl: FakeWS,
  })
  expect(await page.eval("1+1")).toBe(2)
  await expect(page.eval("throw")).rejects.toThrow("page: Error: boom")
  await page.key("Enter", { keyCode: 13, text: "\r" })
  expect(page.ws.sent.filter((m) => m.method === "Input.dispatchKeyEvent").map((m) => m.params.type)).toEqual(["keyDown", "keyUp"])
  page.ws.close()
  await expect(page.eval("1+1")).rejects.toThrow("closed")
})

// ---- plugin ----

const req = (body) => new Request(I.BASE + "/chat/completions", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })

test("the plugin serves chat completions through Doubao, whole and streamed", async () => {
  const asked = []
  const doubao = {
    ask: async (prompt, { model, onUpdate }) => {
      asked.push({ prompt, model })
      onUpdate?.({ text: "Hi", reasoning: "" })
      return { text: "Hi there", reasoning: "", usage: '{"messages":42}' }
    },
  }
  const p = I.createPlugin({ doubao, newId: ids })
  const cfg = {}
  await p.config(cfg)
  expect(Object.keys(cfg.provider["doubao-work"].models)).toEqual(["auto", "doubao-2.1-lite", "doubao-2.1-pro", "seedream"])
  for (const m of Object.values(cfg.provider["doubao-work"].models)) {
    expect(m.name).not.toContain("豆包工作")
    expect(m.modalities.input).toEqual(["text"])
  }
  const loader = await p.auth.loader(async () => ({}))
  const whole = await (await loader.fetch(req({ model: "doubao-2.1-lite", messages: [{ role: "user", content: "hello" }] }))).json()
  expect(whole.choices[0].message.content).toBe("Hi there")
  expect(whole.usage.prompt_tokens).toBe(42)
  expect(asked[0].model).toBe("doubao-2.1-lite")
  expect(asked[0].prompt).toContain("[user]\nhello")
  const streamed = await events(await loader.fetch(req({ model: "auto", stream: true, messages: [{ role: "user", content: "hello" }] })))
  expect(streamed.filter((e) => e.choices?.[0]?.delta?.content).map((e) => e.choices[0].delta.content).join("")).toBe("Hi there")
  expect((await loader.fetch(req({ model: "gpt-9", messages: [] }))).status).toBe(404)
  expect((await loader.fetch(new Request("https://elsewhere.example/v1/chat/completions", { method: "POST", body: "{}" }))).status).toBe(404)
})

test("the plugin lists the models models.json has, not only the built-in ones", async () => {
  const table = { auto: MODELS.auto, "glm-5.3": { label: "GLM 5.3", name: "GLM 5.3" } }
  const p = I.createPlugin({ doubao: { modelList: () => table, ask: async () => ({ text: "ok", reasoning: "" }) } })
  const cfg = {}
  await p.config(cfg)
  expect(Object.keys(cfg.provider["doubao-work"].models)).toEqual(["auto", "glm-5.3", "seedream"])
  // a model the user declared keeps their settings
  const own = { provider: { "doubao-work": { models: { "glm-5.3": { name: "mine", limit: { context: 1000, output: 10 } } } } } }
  await p.config(own)
  expect(own.provider["doubao-work"].models["glm-5.3"].name).toBe("mine")
  expect(own.provider["doubao-work"].models.auto.name).toBe("自动")
  expect(Object.keys(await p.provider.models({}, {}))).toEqual(["auto", "glm-5.3", "seedream"])
  const loader = await p.auth.loader(async () => ({}))
  expect((await loader.fetch(req({ model: "glm-5.3", messages: [{ role: "user", content: "hi" }] }))).status).toBe(200)
  expect((await loader.fetch(req({ model: "gpt-9", messages: [] }))).status).toBe(404)
})

test("the plugin passes a sign-out on for re-sign-in and other failures as HTTP errors", async () => {
  // a 503's words name the app, and the default picker finds that name with
  // a synchronous probe of this machine: the picker is injected here (#2461)
  const pick = () => ({ app: { name: "豆包工作（测试）" } })
  const fail = (e) => I.createPlugin({ pick, doubao: { ask: async () => { throw e } } })
  const out = await fail(Object.assign(Error("signed out"), { signIn: "expired" })).auth.loader(async () => ({}))
  await expect(out.fetch(req({ model: "auto", messages: [] }))).rejects.toMatchObject({ signIn: "expired" })
  const missing = await fail(Object.assign(Error("not installed"), { code: "app_missing" })).auth.loader(async () => ({}))
  expect((await missing.fetch(req({ model: "auto", stream: true, messages: [] }))).status).toBe(503)
  const busy = await fail(Object.assign(Error("busy"), { code: "app_busy" })).auth.loader(async () => ({}))
  const rb = await busy.fetch(req({ model: "auto", messages: [] }))
  expect(rb.status).toBe(503)
  const bm = (await rb.json()).error.message
  expect(bm).toContain("退出豆包")
  expect(bm).toContain("豆包工作（测试）")
  // a copy this version did not start: its TCC subject is unknown, so say
  // to quit it (⌘Q) instead of passing the bare message on
  const stale = await fail(Object.assign(Error("stale"), { code: "app_stale" })).auth.loader(async () => ({}))
  const rs = await stale.fetch(req({ model: "auto", messages: [] }))
  expect(rs.status).toBe(503)
  const sm = (await rs.json()).error.message
  expect(sm).toContain("不是本版本启动的")
  expect(sm).toContain("⌘Q")
  expect(sm).toContain("豆包工作（测试）")
  const paid = await fail(Object.assign(Error("upgrade"), { code: "doubao_upgrade", status: 403 })).auth.loader(async () => ({}))
  const r = await paid.fetch(req({ model: "auto", messages: [] }))
  expect(r.status).toBe(403)
  expect((await r.json()).error.type).toBe("doubao_upgrade")
})

test("sign-in waits for the Doubao window's account", async () => {
  const mac = () => ({ app: { name: "豆包工作", download: "https://www.doubao.com/work" }, binary: "/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork" })
  const ok = I.createPlugin({ pick: mac, doubao: { waitSignedIn: async () => ({ signedIn: true, name: "yetone" }) } })
  const r = await (await ok.auth.methods[0].authorize()).callback()
  expect(r).toMatchObject({ type: "success", accountId: "豆包工作 · yetone" })
  const late = I.createPlugin({ pick: mac, doubao: { waitSignedIn: async () => null } })
  expect(await (await late.auth.methods[0].authorize()).callback()).toMatchObject({ type: "failed", error: expect.stringContaining("五分钟") })
  const busy = I.createPlugin({ pick: mac, doubao: { waitSignedIn: async () => { throw Object.assign(Error("busy"), { code: "app_busy" }) } } })
  const b = await (await busy.auth.methods[0].authorize()).callback()
  expect(b.type).toBe("failed")
  expect(b.error).toContain("退出豆包工作")
  // a window this version did not start is said as such, not as a failure
  // to open the app
  const stale = I.createPlugin({ pick: mac, doubao: { waitSignedIn: async () => { throw Object.assign(Error("stale"), { code: "app_stale" }) } } })
  const st = await (await stale.auth.methods[0].authorize()).callback()
  expect(st.type).toBe("failed")
  expect(st.error).toContain("不是本版本启动的")
  expect(st.error).toContain("⌘Q")
  expect(st.error).not.toContain("打开豆包失败")
  const gone = I.createPlugin({ pick: mac, doubao: { waitSignedIn: async () => { throw Object.assign(Error("gone"), { code: "app_missing" }) } } })
  expect(await (await gone.auth.methods[0].authorize()).callback()).toMatchObject({ type: "failed", error: "没有找到豆包工作，请先安装：https://www.doubao.com/work" })
  const linux = I.createPlugin({ pick: () => ({ app: { name: "豆包工作" }, binary: "" }), doubao: { waitSignedIn: async () => ({ signedIn: true, name: "x" }) } })
  expect(await (await linux.auth.methods[0].authorize()).callback()).toMatchObject({ type: "failed", error: expect.stringContaining("没有 Linux 版") })
})

test("an abort between two polls stops the ask too", async () => {
  const ac = new AbortController()
  const page = fakePage([{ sends: 1, reply: true, text: "a", reasoning: "", finished: false }])
  const ev = page.eval.bind(page)
  page.eval = async (e) => {
    if (e === READ) ac.abort()
    return ev(e)
  }
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  await expect(d.ask("x", { signal: ac.signal })).rejects.toBeDefined()
})

test("a model the app added since the last read is found at once, and a made-up one opens the menu once a minute at most (#1048)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  // the list was read minutes ago, before Doubao added Kimi
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({
    v: 3,
    at: Date.now(),
    models: { auto: MODELS.auto, "doubao-2.1-lite": MODELS["doubao-2.1-lite"] },
  }))
  const rows = [{ label: "自动" }, { label: "豆包 2.1 Lite" }, { label: "Kimi K3.1 Pro" }, { label: "GLM 5.3 Flash" }]
  const page = fakePage([], { steps: { menu: { rows } } })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  const menus = () => page.calls.filter((c) => c === MENU).length
  expect(await d.known("doubao-2.1-lite")).toBe(true)
  expect(menus()).toBe(0)
  expect(await d.known("kimi-k3.1-pro")).toBe(true)
  expect(menus()).toBe(1)
  expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "models.json"), "utf8")).models)).toContain("glm-5.3-flash")
  // a made-up name in the same minute doesn't open the menu again
  expect(await d.known("gpt-9")).toBe(false)
  expect(menus()).toBe(1)
  d.missAt -= 61000
  expect(await d.known("gpt-9")).toBe(false)
  expect(menus()).toBe(2)
  expect(await d.known("gpt-10")).toBe(false)
  expect(menus()).toBe(2)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a menu that can't be read leaves the model unknown, not the list emptied (#1048)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 3, at: Date.now(), models: { auto: MODELS.auto } }))
  const page = fakePage([], { steps: { menu: { error: "no model menu" } } })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  expect(await d.known("kimi-k3")).toBe(false)
  expect(Object.keys(d.modelList())).toEqual(["auto"])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("the plugin asks Doubao's menu again for a model its list lacks, and names the models it has (#1048)", async () => {
  let table = { auto: MODELS.auto }
  const asked = []
  const doubao = {
    modelList: () => table,
    known: async (model) => {
      asked.push(model)
      table = { auto: MODELS.auto, "kimi-k3": { label: "Kimi K3", name: "Kimi K3" } }
      return !!table[model]
    },
    ask: async () => ({ text: "ok", reasoning: "" }),
  }
  const loader = await I.createPlugin({ doubao, newId: ids }).auth.loader(async () => ({}))
  expect((await loader.fetch(req({ model: "doubao-work/kimi-k3", messages: [{ role: "user", content: "hi" }] }))).status).toBe(200)
  const r = await loader.fetch(req({ model: "gpt-9", messages: [] }))
  expect(r.status).toBe(404)
  expect((await r.json()).error.message).toBe("没有模型 gpt-9。豆包工作的模型有：auto、kimi-k3。")
  expect(asked).toEqual(["kimi-k3", "gpt-9"])
  // a model the list has never asks the menu
  expect((await loader.fetch(req({ model: "auto", messages: [{ role: "user", content: "hi" }] }))).status).toBe(200)
  expect(asked).toEqual(["kimi-k3", "gpt-9"])
})

test("a list never read from the menu is read when the plugin lists models, once a minute at most", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  const labels = ["自动", "豆包 2.1 Lite", "豆包 2.1 Pro", "DeepSeek V4.1 Flash", "Kimi K3.1 Pro", "Kimi K3.1 Pro 高速", "Kimi K3", "GLM 5.3", "GLM 5.3 Flash", "DeepSeek V4 Pro"]
  const page = fakePage([], { steps: { menu: { rows: labels.map((label) => ({ label })) } } })
  const d = new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  const p = I.createPlugin({ doubao: d })
  const listed = await p.provider.models({}, {})
  expect(Object.values(listed).map((m) => m.name)).toEqual([...labels, "Seedream"])
  await p.provider.models({}, {})
  expect(page.calls.filter((c) => c === MENU).length).toBe(1)
  // a menu that fails is not asked again within the minute
  const bad = fakePage([], { steps: { menu: { error: "no model menu" } } })
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  const d2 = new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir: dir2 }, openPage: async () => bad, poll: 1 })
  await d2.ensureList(); await d2.ensureList()
  expect(bad.calls.filter((c) => c === MENU).length).toBe(1)
  expect(Object.keys(d2.modelList())).toEqual(Object.keys(MODELS))
  // an app never started by the plugin (no data folder) is not opened
  const d3 = new Doubao({ app: { start: async () => { throw new Error("opened") }, dataDir: path.join(dir, "none") }, openPage: async () => page })
  await d3.ensureList()
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true })
})

test("picking a model from the full list presses that row in the app", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 3, at: Date.now(), models: tableFrom([{ label: "自动" }, { label: "Kimi K3.1 Pro 高速" }, { label: "DeepSeek V4 Pro" }]) }))
  const page = fakePage([{ sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }])
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  expect(Object.keys(d.modelList())).toEqual(["auto", "kimi-k3.1-pro-fast", "deepseek-v4-pro"])
  await d.ask("x", { model: "kimi-k3.1-pro-fast" })
  expect(page.calls.some((c) => c.includes('"Kimi K3.1 Pro 高速"'))).toBe(true)
  fs.rmSync(dir, { recursive: true, force: true })
})

// quota/summary as the app's page answered it for a 标准套餐 account
const SUMMARY = { status: 200, body: { data: { current_subscription: { display: { product_name: "个人订阅", short_name: "标准套餐" } }, window_limit_section: { entitlement_count: 1, usage_exhausted: false, window_limit_groups: [{ feature_group: "general", window_limits: [{ end_time: 0, item_type: 0, less_than_one_percent: false, start_time: 0, used_percent: 0, window_type: 2 }] }] } }, code: 0 } }

test("the plugin tells the plan's allowance from quota/summary instead of 暂无额度数据", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-quota-"))
  const page = fakePage([], { steps: { quota: SUMMARY } })
  const d = new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  const p = I.createPlugin({ doubao: d })
  const u = await p.auth.usage(async () => ({}))
  expect(u).toEqual({ plan: "标准套餐", windows: [{ name: "额度", used: 0 }] })
  // a window with times is named by its span and says when it resets, on the
  // ISO clock magpie's other providers and its saved quotas use
  const w = quotaOf({ body: { data: { window_limit_section: { window_limit_groups: [{ window_limits: [
    { start_time: 1000, end_time: 1000 + 5 * 3600000, used_percent: 42.5 },
    { start_time: 1000, end_time: 1000 + 7 * 86400000, used_percent: 8 }] }] } } } })
  expect(w.windows).toEqual([
    { name: "5 小时", used: 42.5, resetsAt: new Date(1000 + 5 * 3600000).toISOString() },
    { name: "每周", used: 8, resetsAt: new Date(1000 + 7 * 86400000).toISOString() }])
  // an exhausted plan reads 100%
  expect(quotaOf({ body: { data: { window_limit_section: { usage_exhausted: true, window_limit_groups: [{ window_limits: [{ used_percent: 99 }] }] } } } }).windows[0].used).toBe(100)
  fs.rmSync(dir, { recursive: true, force: true })
})

// quota/summary as the app's page answered it for a free account: the plan's
// own window_limit_section is empty and the whole allowance is the gift quota
// of Doubao's campaigns (活动赠送额度)
const FREE = { status: 200, body: { code: 0, data: {
  current_subscription: { display: { product_name: "个人订阅", short_name: "免费体验" } },
  window_limit_section: {},
  enterprise_window_limit_section: { entitlement_count: 0, usage_exhausted: false, window_limit_groups: [] },
  incentive_quota_section: { entitlement_count: 12, usage_exhausted: false, window_limit_groups: [{
    feature_group: "doubao_activity_reward_quota", feature_group_name: "活动赠送额度",
    window_limits: [{ end_time: 1796625182986, item_type: 0, less_than_one_percent: false, start_time: 0, total_amount: "2,600", used_amount: "1,400", used_percent: 53, window_type: 3 }],
  }] },
  quota_remaining_amount: "1,200",
} } }

test("a free account's allowance is its campaigns' gift quota, not an empty plan section", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-quota-"))
  const page = fakePage([], { steps: { quota: FREE } })
  const p = I.createPlugin({ doubao: new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 }) })
  expect(await p.auth.usage(async () => ({}))).toEqual({ plan: "免费体验", windows: [{
    name: "活动赠送额度", used: 53, display: "1,400 / 2,600 额度", amount: 1400, limit: 2600, unit: "额度",
    resetsAt: new Date(1796625182986).toISOString() }] })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("every section's windows are read, and an exhausted section only tops its own up", () => {
  const w = quotaOf({ body: { data: {
    window_limit_section: { window_limit_groups: [{ window_limits: [{ start_time: 0, end_time: 0, used_percent: 10 }] }] },
    incentive_quota_section: { usage_exhausted: true, window_limit_groups: [{ feature_group_name: "活动赠送额度", window_limits: [{ start_time: 0, end_time: 0, used_percent: 99 }] }] },
    something_new_section: { window_limit_groups: [{ window_limits: [{ start_time: 0, end_time: 0, used_percent: 1.5 }] }] },
  } } })
  expect(w.windows.map((x) => [x.name, x.used])).toEqual([["额度", 10], ["活动赠送额度", 100], ["额度", 1.5]])
})

test("the allowance is asked with the app's own body and query", async () => {
  const summary = "/alice/commerce/sale/subscription/quota/summary/"
  const { seen, page } = fakeDoubao({ [summary]: { body: FREE.body } })
  const { p, dir } = checkinPlugin(page)
  expect((await p.auth.usage(async () => ({}))).windows[0].name).toBe("活动赠送额度")
  expect(seen.map((s) => s.path)).toEqual([summary])
  expect(seen[0].query).toEqual({ version_code: "20800", runtime_version: "3.47.4", aid: "497858", device_id: "7001" })
  expect(seen[0].body).toEqual({ product_line: "membership" })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("an answer to the query Doubao won't take falls back to the bare path", async () => {
  const summary = "/alice/commerce/sale/subscription/quota/summary/"
  let n = 0
  const { seen, page } = fakeDoubao({ [summary]: () => (++n === 1
    ? { body: { data: null, code: 710010702, msg: "系统错误" } }
    : { body: { code: 0, data: { window_limit_section: { window_limit_groups: [{ window_limits: [{ start_time: 0, end_time: 0, used_percent: 7 }] }] } } } }) })
  const { p, dir } = checkinPlugin(page)
  expect((await p.auth.usage(async () => ({}))).windows).toEqual([{ name: "额度", used: 7 }])
  expect(seen.map((s) => Object.keys(s.query).length > 0)).toEqual([true, false])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a quota that can't be read says why and keeps the sign-in", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-quota-"))
  const mk = (quota, dataDir = dir) => I.createPlugin({ doubao: new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir }, openPage: async () => fakePage([], { steps: { quota } }), poll: 1 }) })
  for (const [quota, want] of [[{ status: 401, body: null }, "过期"], [{ status: 200, body: {} }, "没有额度数据"], [{ error: "Failed to fetch" }, "Failed to fetch"]]) {
    const u = await mk(quota).auth.usage(async () => ({}))
    expect(u.signIn).toBe("kept")
    expect(u.error).toContain(want)
  }
  // an app the plugin never started is not opened for a usage read
  const u = await mk(SUMMARY, path.join(dir, "none")).auth.usage(async () => ({}))
  expect(u.error).toContain("还没有登录")
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a model's multiple is read from its menu row and given as rate", () => {
  expect(rateOf(["2x 额度"])).toBe(2)
  expect(rateOf(["×0.5"])).toBe(0.5)
  expect(rateOf(["消耗 1.5 倍"])).toBe(1.5)
  expect(rateOf(["256K 上下文", "V4.1"])).toBe(0)
  expect(rateOf([])).toBe(0)
  const table = tableFrom([{ label: "自动" }, { label: "Kimi K3.1 Pro", lines: ["x2"] }, { label: "GLM 5.3", lines: ["0.5倍额度"] }, { label: "DeepSeek V4 Pro", lines: ["推理强度"] }])
  expect(table.auto.rate).toBeUndefined()
  expect(table["kimi-k3.1-pro"].rate).toBe(2)
  expect(table["glm-5.3"].rate).toBe(0.5)
  const out = I.models(table)
  expect(out["kimi-k3.1-pro"].rate).toBe(2)
  expect("rate" in out["deepseek-v4-pro"]).toBe(false)
})

// ---- the model list from brief_list ----

// LIST's reply as the 豆包工作 app's page got it on 2026-11-13 (icons left
// out, as LIST leaves them out)
const BRIEF = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "testdata", "brief-list-2026-11-13.json"), "utf8"))
const WORK = ["自动", "豆包 2.1 Lite", "豆包 2.1 Pro", "DeepSeek V4.1 Flash", "Kimi K3.1 Pro", "Kimi K3.1 Pro 高速", "Kimi K3", "GLM 5.3", "GLM 5.3 Flash", "DeepSeek V4 Pro"]

test("listOf reads 工作任务's models, Doubao's ids and 推理强度 from brief_list", () => {
  const rows = listOf(BRIEF)
  expect(rows.map((r) => r.label)).toEqual(WORK)
  const flash = rows.find((r) => r.label === "DeepSeek V4.1 Flash")
  expect(flash).toMatchObject({ key: "person-deepseek-v4-1-flash-261017", efforts: ["低", "中", "高", "极高", "最高"], effort: "高" })
  expect(rows.find((r) => r.label === "GLM 5.3").efforts).toEqual(["低", "高", "最高"])
  const t = tableFrom(rows)
  expect(Object.keys(t)).toEqual(["auto", "doubao-2.1-lite", "doubao-2.1-pro", "deepseek-v4.1-flash", "kimi-k3.1-pro", "kimi-k3.1-pro-fast", "kimi-k3", "glm-5.3", "glm-5.3-flash", "deepseek-v4-pro"])
  expect(t.auto).toMatchObject({ label: "自动", key: "9" })
  // a request may name a model by the plugin's id, Doubao's own id or its name
  expect(lookup(t, "person-deepseek-v4-1-flash-261017").label).toBe("DeepSeek V4.1 Flash")
  expect(lookup(t, "Kimi K3.1 Pro 高速").key).toBe("person-kimi-k3-1-pro-highspeed-261111")
  expect(lookup(t, "gpt-9")).toBe(null)
  // a reply that failed, or has no 工作任务, is no list
  expect(listOf({ status: 200, code: 710010702, msg: "系统错误" })).toBe(null)
  expect(listOf({ conf: { mode_list: { item_list: [{ mode_id: "1", name: "快速", agent_mode: 0, conversation_mode_list: ["chat"] }] }, model_list: { item_list: [{ name: "快速", model_item_key: "1" }] } } })).toBe(null)
  // a 工作任务 that lists only the keys it supports takes them from the shared list
  const shared = { conf: { mode_list: { item_list: [{ mode_id: "3", agent_mode: 1, support_models: [{ model_item_key: "b" }] }] }, model_list: { item_list: [{ name: "A", model_item_key: "a" }, { name: "B", model_item_key: "b" }] } } }
  expect(listOf(shared).map((r) => r.label)).toEqual(["B"])
  // the 倍率 is a tag beside the model in the menu, and the list carries it:
  // no menu is opened for it, and a "小额免费" tag is no rate
  const tagged = { conf: { mode_list: { item_list: [{ mode_id: "3", agent_mode: 1, model_list: { item_list: [
    { name: "豆包 2.1 Pro", model_item_key: "5", tag_list: [{ text: "0.65x", type: 6 }] },
    { name: "DeepSeek V4.1 Flash", model_item_key: "person-deepseek-v4-1-flash-261017", tag_list: [{ text: "限时优惠 0.01x", type: 6 }] },
    { name: "GLM 5.4", model_item_key: "person-glm-5-4", tag_list: [{ text: "新上线 0.80x", type: 6 }] },
    { name: "自动", model_item_key: "9", tag_list: [{ text: "小额免费", type: 6 }] }] } }] } } }
  const taggedRows = listOf(tagged)
  expect(taggedRows.map((r) => rateOf(r.lines ?? []))).toEqual([0.65, 0.01, 0.8, 0])
  expect(tableFrom(taggedRows)).toMatchObject({
    "doubao-2.1-pro": { rate: 0.65 },
    "deepseek-v4.1-flash": { rate: 0.01 },
    "glm-5.4": { rate: 0.8 },
  })
  expect(tableFrom(taggedRows).auto.rate).toBeUndefined()
})

test("discover takes brief_list's list over the menu, so the 对话 menu's 快速 and 专家 are never the list", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  // the 豆包 app sitting on a 对话 page: its model menu is 快速 and 专家
  const page = fakePage([], { steps: { list: BRIEF, menu: { rows: [{ label: "快速" }, { label: "专家" }] } } })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  const t = await d.discover()
  expect(Object.values(t).map((m) => m.label)).toEqual(WORK)
  expect(page.calls.includes(MENU)).toBe(false)
  // brief_list failing falls back to the menu of a new work task, not the
  // page's current menu
  const p2 = fakePage([], { steps: { list: { status: 200, code: 710010702 }, menu: { rows: [{ label: "自动" }, { label: "Kimi K3" }] } } })
  const d2 = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => p2, poll: 1 })
  expect(Object.keys(await d2.discover())).toEqual(["auto", "kimi-k3"])
  expect(p2.calls.indexOf(NEW_TASK)).toBeGreaterThan(-1)
  expect(p2.calls.indexOf(NEW_TASK)).toBeLessThan(p2.calls.indexOf(MENU))
  fs.rmSync(dir, { recursive: true, force: true })
})

// #1798: brief_list sends a model's tags whole, so tags that no longer carry a
// 倍率 (小额免费) mean the model costs none: the rate it showed before is not
// kept. A model whose tags went away entirely still keeps it.
test("a model whose tags no longer carry a rate loses the rate it showed before", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 3, at: Date.now(), models: tableFrom([{ label: "GLM 5.4", rate: 0.8 }, { label: "DeepSeek V4.1 Flash", rate: 0.01 }]) }))
  const list = { status: 200, conf: { mode_list: { item_list: [{ mode_id: "3", agent_mode: 1, model_list: { item_list: [
    { name: "GLM 5.4", model_item_key: "person-glm-5-4", tag_list: [{ text: "小额免费", type: 6 }] },
    { name: "DeepSeek V4.1 Flash", model_item_key: "person-deepseek-v4-1-flash-261017" }] } }] } } }
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => fakePage([], { steps: { list } }), poll: 1 })
  const t = await d.discover()
  expect(t["glm-5.4"].rate).toBeUndefined()
  expect(t["deepseek-v4.1-flash"].rate).toBe(0.01)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a models.json 0.1.9 wrote from the 对话 menu (快速, 专家) is read again from brief_list", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ at: Date.now(), models: tableFrom([{ label: "快速" }, { label: "专家" }]) }))
  const page = fakePage([], { steps: { list: BRIEF } })
  const d = new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  const p = I.createPlugin({ doubao: d })
  const listed = await p.provider.models({}, {})
  expect(Object.values(listed).map((m) => m.name)).toEqual([...WORK, "Seedream"])
  expect(JSON.parse(fs.readFileSync(path.join(dir, "models.json"), "utf8")).v).toBe(3)
  fs.rmSync(dir, { recursive: true, force: true })
})

// #1117: listing models and reading usage brought Doubao up on Windows
// whenever magpie asked, with no request sent
test("models() and usage never start Doubao: they read from a window already open", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-closed-"))
  fs.mkdirSync(path.join(dir, "profile"))
  let started = 0
  const app = { start: async () => { started++; return 1 }, running: async () => 0, dataDir: dir }
  const page = fakePage([], { steps: { list: BRIEF, quota: SUMMARY } })
  const d = new Doubao({ app, openPage: async () => page, poll: 1 })
  const p = I.createPlugin({ doubao: d })
  const listed = await p.provider.models({}, {})
  expect(Object.keys(listed).length).toBeGreaterThan(0)
  // the built-in three aren't the account's list: magpie keeps the one it
  // had, and the models picked from it (Archivemylife on X, agy-cli's sibling)
  expect(listed[Symbol.for("magpie.fellBack")]).toBe(true)
  const u = await p.auth.usage(async () => ({}))
  expect(u.signIn).toBe("kept")
  expect(u.error).toContain("没有打开")
  expect(started).toBe(0)
  // open, the same window is read for both
  app.running = async () => 1
  d.readAt = 0
  const read = await p.provider.models({}, {})
  expect(Object.values(read).map((m) => m.name)).toEqual([...WORK, "Seedream"])
  expect(read[Symbol.for("magpie.fellBack")]).toBeUndefined()
  expect((await p.auth.usage(async () => ({}))).error).toBeUndefined()
  expect(started).toBe(0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a models.json from an older version keeps its models until the list is read again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  const table = tableFrom([{ label: "快速" }, { label: "自动" }, { label: "Kimi K3.1 Pro" }])
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 1, at: Date.now(), models: table }))
  const d = new Doubao({ app: { start: async () => 1, running: async () => 0, dataDir: dir }, poll: 1 })
  expect(Object.keys(d.modelList())).toEqual(["auto", "kimi-k3.1-pro"])
  expect(d.tableAt).toBe(0)
  expect(await d.known("kimi-k3.1-pro")).toBe(true)
})

test("effortFor takes the client's reasoning effort to the nearest 推理强度 the model has", () => {
  const five = ["低", "中", "高", "极高", "最高"]
  expect(effortFor("low", five)).toBe("低")
  expect(effortFor("medium", five)).toBe("中")
  expect(effortFor("high", five)).toBe("高")
  expect(effortFor("xhigh", five)).toBe("极高")
  expect(effortFor("max", five)).toBe("最高")
  expect(effortFor("minimal", five)).toBe("低")
  expect(effortFor("none", five)).toBe("低")
  // GLM 5.3 has 低, 高 and 最高: medium and xhigh go one up
  expect(effortFor("medium", ["低", "高", "最高"])).toBe("高")
  expect(effortFor("xhigh", ["低", "高", "最高"])).toBe("最高")
  // nothing asked, an unknown effort or a model without levels keeps Doubao's default
  expect(effortFor("", five)).toBe("")
  expect(effortFor("turbo", five)).toBe("")
  expect(effortFor("high", undefined)).toBe("")
})

test("ask picks the model and the 推理强度 the client asked for", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 3, at: Date.now(), models: tableFrom(listOf(BRIEF)) }))
  const ok = { sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }
  const page = fakePage([ok])
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  await d.ask("x", { model: "person-deepseek-v4-1-flash-261017", effort: "xhigh" })
  expect(page.calls).toContain(EFFORT("极高"))
  expect(page.calls.some((c) => c.includes('"DeepSeek V4.1 Flash"') && c.includes("chat_input_action_model") && !c.includes("推理强度"))).toBe(true)
  // the model before its effort: the effort menu is the picked model's
  const i = page.calls.findIndex((c) => c.includes('"DeepSeek V4.1 Flash"'))
  expect(i).toBeLessThan(page.calls.indexOf(EFFORT("极高")))
  // no effort asked: the model's own default (GLM 5.3's is 高), not the
  // level the last request left the app on
  const p2 = fakePage([ok])
  await new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => p2, poll: 1 }).ask("x", { model: "glm-5.3" })
  expect(p2.calls).toContain(EFFORT("高"))
  // a model without levels presses nothing
  const p4 = fakePage([ok])
  await new Doubao({ app: fakeApp, openPage: async () => p4, poll: 1 }).ask("x", { model: "auto" })
  expect(p4.calls.some((c) => c.includes("推理强度"))).toBe(false)
  // an effort that can't be set fails the request instead of running another
  const p3 = fakePage([ok], { steps: { effort: "no 推理强度 in the model menu" } })
  await expect(new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => p3, poll: 1 }).ask("x", { model: "kimi-k3", effort: "low" })).rejects.toThrow("推理强度")
  fs.rmSync(dir, { recursive: true, force: true })
})

// effortDom is the model button and its 推理强度 submenu as EFFORT presses
// them: pressing a level item moves `shows`, unless set is null (a button
// that does not take the level).
function effortDom({ shows = ["高"], levels = ["低", "高", "极高"], set = "auto" } = {}) {
  const pressed = []
  const node = (props) => {
    const el = {
      innerText: props.innerText ?? "",
      attrs: props.attrs ?? {},
      items: props.items ?? [],
      dispatchEvent(e) {
        pressed.push([props.name, e.type])
        if (e.type === "click") props.onClick?.()
      },
      getAttribute: (k) => el.attrs[k] ?? null,
      contains: (n) => el.items.includes(n),
      querySelectorAll: (s) => (s === "[role=menuitem]" ? el.items : []),
    }
    return el
  }
  const button = node({ name: "button", innerText: shows.join("\n") })
  const levels_ = levels.map((l) => node({ name: l, innerText: l, onClick: () => { if (set !== null) button.innerText = l } }))
  const row = node({ name: "推理强度", innerText: "推理强度\n" + (shows.at(-1) ?? ""), attrs: { "aria-haspopup": "menu" } })
  const menus = [node({ name: "model menu", items: [row] }), node({ name: "effort menu", items: levels_ })]
  const document = {
    querySelector: (s) => (s === "[data-testid=chat_input_action_model]" ? button : null),
    querySelectorAll: (s) => {
      if (s === "[role=menu]") return menus
      if (s === "[role=menu] [role=menuitem]") return menus.flatMap((m) => m.items)
      return []
    },
    body: node({ name: "body" }),
  }
  class Event_ { constructor(type) { this.type = type } }
  const run = (expr) =>
    vm.runInNewContext(expr, {
      document, window: {}, MouseEvent: Event_, PointerEvent: Event_, KeyboardEvent: Event_,
      setTimeout, Promise, JSON, String, Object, Set, Array,
      performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null }, location: { href: "" },
    })
  return { run, pressed, button }
}

test("EFFORT reads the level the model button shows alone, as Doubao shows it now", async () => {
  // The button used to read the model's name with the level under it; it now
  // reads the level alone (高). Reading the second line said "stayed " and
  // every request failed with 豆包设置推理强度失败.
  const alone = effortDom({ shows: ["高"], levels: ["低", "高", "极高"] })
  expect(await alone.run(EFFORT("高"))).toBe("")
  // it is already that level: nothing was pressed
  expect(alone.pressed.some(([name]) => name === "button")).toBe(false)
  // a level the button does not show is pressed, and read back from the button
  const other = effortDom({ shows: ["高"], levels: ["低", "高", "极高"] })
  expect(await other.run(EFFORT("低"))).toBe("")
  expect(other.button.innerText).toBe("低")
  // the two-line button older builds used still reads its second line
  const two = effortDom({ shows: ["自动", "中"], levels: ["低", "中", "高"] })
  expect(await two.run(EFFORT("中"))).toBe("")
  // the level is already 中, so the menu is never opened: a readback of the wrong line would press it
  expect(two.pressed.some(([name]) => name === "button")).toBe(false)
  // a button that does not take the level still fails, naming what it shows
  const stuck = effortDom({ shows: ["高"], levels: ["低", "高", "极高"], set: null })
  expect(await stuck.run(EFFORT("低"))).toBe("推理强度 stayed 高")
})

test("a model the list has and the app's menu doesn't loads the page again once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 3, at: Date.now(), models: tableFrom(listOf(BRIEF)) }))
  const ok = { sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }
  let reloaded = false
  const steps = {
    call: (m) => { if (m === "Page.reload") reloaded = true },
    model: () => (reloaded ? "" : "no DeepSeek V4.1 Flash in the model menu"),
  }
  const page = fakePage([ok], { steps })
  const ev = page.eval
  page.eval = async (e) => (e === STATE ? { signedIn: true, name: "yetone", input: true, sends: 0 } : ev(e))
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  await d.ask("x", { model: "deepseek-v4.1-flash" })
  expect(page.calls.filter((c) => c === "Page.reload").length).toBe(1)
  // still missing after the reload: said, and loaded once only
  reloaded = false
  const p2 = fakePage([ok], { steps: { call: () => {}, model: "no DeepSeek V4.1 Flash in the model menu" } })
  const ev2 = p2.eval
  p2.eval = async (e) => (e === STATE ? { signedIn: true, name: "yetone", input: true, sends: 0 } : ev2(e))
  await expect(new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => p2, poll: 1 }).ask("x", { model: "deepseek-v4.1-flash" })).rejects.toThrow("no DeepSeek V4.1 Flash in the model menu")
  expect(p2.calls.filter((c) => c === "Page.reload").length).toBe(1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("the plugin offers each model's 推理强度 as variants and passes the client's reasoning_effort on", async () => {
  const table = tableFrom(listOf(BRIEF))
  const asked = []
  const p = I.createPlugin({ doubao: { modelList: () => table, ask: async (prompt, o) => { asked.push([o.model, o.effort]); return { text: "ok", reasoning: "" } } }, newId: ids })
  const listed = await p.provider.models({}, {})
  expect(Object.keys(listed["deepseek-v4.1-flash"].variants)).toEqual(["low", "medium", "high", "xhigh", "max"])
  expect(listed["glm-5.3"].variants).toEqual({ low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } })
  const loader = await p.auth.loader(async () => ({}))
  expect((await loader.fetch(req({ model: "doubao-work/deepseek-v4.1-flash", reasoning_effort: "xhigh", messages: [{ role: "user", content: "hi" }] }))).status).toBe(200)
  expect((await loader.fetch(req({ model: "person-kimi-k3-261111", messages: [{ role: "user", content: "hi" }] }))).status).toBe(200)
  expect(asked).toEqual([["deepseek-v4.1-flash", "xhigh"], ["person-kimi-k3-261111", ""]])
})

test("a model's multiple is read from the menu of the task ask opened, and kept when the menu says none", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  const menu = { rows: [{ label: "自动", lines: [] }, { label: "Kimi K3", lines: ["0.65x"] }, { label: "Kimi K3.1 Pro 限时优惠 0.01x", lines: [] }] }
  const page = fakePage([], { steps: { list: BRIEF, menu } })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  const t = await d.discover({ inTask: true })
  expect(t["kimi-k3"].rate).toBe(0.65)
  expect(t["kimi-k3.1-pro"].rate).toBe(0.01)
  // Kimi K3.1 Pro 高速 is not Kimi K3.1 Pro's row
  expect(t["kimi-k3.1-pro-fast"].rate).toBeUndefined()
  expect(rateIn(menu.rows, "Kimi K3.1 Pro", listOf(BRIEF))).toBe(0.01)
  page.calls.length = 0
  const again = await new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => fakePage([], { steps: { list: BRIEF, menu: { rows: [] } } }), poll: 1 }).discover({ inTask: true })
  expect(again["kimi-k3"].rate).toBe(0.65)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("ask sends with the send button, and with Enter only when there is none", async () => {
  const ok = { sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }
  const page = fakePage([ok], { steps: { send: true } })
  await new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 }).ask("x")
  expect(page.calls).toContain(SEND)
  expect(page.keys).toEqual([])
  const p2 = fakePage([ok])
  await new Doubao({ app: fakeApp, openPage: async () => p2, poll: 1 }).ask("x")
  expect(p2.keys).toEqual(["Enter"])
})

// ---- a spent allowance ----

// SPENT is Doubao's reply when the month's allowance is spent, as aaron0x10
// on X quoted it (2026-11)
const SPENT = "本月额度已用完，下个月恢复为你服务。升级到标准套餐畅享更多额度。\n\n升级正式订阅"

test("spentNotice reads Doubao's spent-allowance notice, and only a reply that is that notice whole", () => {
  expect(spentNotice(SPENT)).toEqual({ words: "本月额度已用完，下个月恢复为你服务。升级到标准套餐畅享更多额度。 升级正式订阅", when: "下个月" })
  expect(spentNotice("\n" + SPENT + "\n")?.when).toBe("下个月")
  expect(spentNotice("本月额度已用完，下个月恢复为你服务。")?.when).toBe("下个月")
  expect(spentNotice("本月额度已用完，下个月恢复为你服务。升级到标准套餐畅享更多额度。")?.when).toBe("下个月")
  expect(spentNotice("今日额度已用完，明天恢复为你服务。升级到标准套餐畅享更多额度。\n\n升级正式订阅")?.when).toBe("明天")
  expect(spentNotice("本周额度已用完，下周恢复为你服务。\n\n升级正式订阅")?.when).toBe("下周")
  expect(spentNotice("本月额度已用完。\n\n升级正式订阅")).toEqual({ words: "本月额度已用完。 升级正式订阅", when: "" })
  for (const answer of [
    "",
    "ok",
    "豆包工作的额度每月 1 日恢复，本月额度已用完时可以升级到标准套餐。",
    "你的本月额度已用完，下个月恢复为你服务。",
    "本月额度已用完的话，可以升级到标准套餐。",
    SPENT + "\n\n下面是你要的代码：\n```js\nconsole.log(1)\n```",
    "本月额度已用完，下个月恢复为你服务。<tool_call>{\"name\":\"Read\",\"arguments\":{}}</tool_call>",
    "本月额度已用完，下个月恢复为你服务。" + "升级".repeat(80),
  ])
    expect(spentNotice(answer)).toBeNull()
})

test("maySpend holds a reply that could still grow into the notice, and lets an answer go", () => {
  for (const part of ["", "本", "本月额", "本月额度已用完", "本月额度已用完，下个月恢", SPENT.slice(0, 30), SPENT, "今日额度"]) expect(maySpend(part)).toBe(true)
  for (const answer of ["好", "我来", "额度", "本月的额度", "本月额度还剩 20%", "本月额度已用完" + "。".repeat(200)]) expect(maySpend(answer)).toBe(false)
})

test("backAt is the start of next month, tomorrow or next Monday on Beijing's clock", () => {
  const at = (s) => Date.parse(s)
  // 2026-11-26 18:00 in Beijing
  expect(backAt("下个月", at("2026-11-26T10:00:00Z"))).toBe(at("2026-12-01T00:00:00+08:00"))
  expect(backAt("下月", at("2026-11-26T10:00:00Z"))).toBe(at("2026-12-01T00:00:00+08:00"))
  // already 12-01 01:00 in Beijing, while UTC still says 11-30
  expect(backAt("下个月", at("2026-11-30T17:00:00Z"))).toBe(at("2027-01-01T00:00:00+08:00"))
  expect(backAt("下个月", at("2026-12-15T00:00:00Z"))).toBe(at("2027-01-01T00:00:00+08:00"))
  expect(backAt("明天", at("2026-11-26T17:00:00Z"))).toBe(at("2026-11-28T00:00:00+08:00"))
  // a Thursday: next Monday; a Monday: the Monday after
  expect(backAt("下周", at("2026-11-26T10:00:00Z"))).toBe(at("2026-11-30T00:00:00+08:00"))
  expect(backAt("下周", at("2026-11-30T01:00:00Z"))).toBe(at("2026-12-07T00:00:00+08:00"))
  expect(backAt("", at("2026-11-26T10:00:00Z"))).toBe(0)
})

// spentReads is the notice as the page renders it, a read at a time
const spentReads = (reasoning = "") => [
  { sends: 1, reply: true, text: "", reasoning, finished: false },
  { sends: 1, reply: true, text: "本月额度", reasoning, finished: false },
  { sends: 1, reply: true, text: "本月额度已用完，下个月恢复为你服务。", reasoning, finished: false },
  { sends: 1, reply: true, text: "本月额度已用完，下个月恢复为你服务。升级到标准套餐畅享更多额度。\n\n", reasoning, finished: false },
  { sends: 1, reply: true, text: SPENT, reasoning, finished: true, status: "Success", reason: "succeed" },
]

test("ask fails Doubao's spent-allowance reply as a 429 that says when it is back", async () => {
  const before = backAt("下个月")
  const d = new Doubao({ app: fakeApp, openPage: async () => fakePage(spentReads()), poll: 1 })
  const e = await d.ask("hi").catch((e) => e)
  expect(e).toMatchObject({ code: "doubao_quota", status: 429 })
  expect(e.message).toBe("豆包工作：本月额度已用完，下个月恢复为你服务。升级到标准套餐畅享更多额度。 升级正式订阅")
  expect([before, backAt("下个月")]).toContain(e.resetsAt)
  // an answer about 额度 is an answer
  const text = "本月额度已用完时，可以升级到标准套餐。"
  const ok = new Doubao({ app: fakeApp, openPage: async () => fakePage([{ sends: 1, reply: true, text, reasoning: "", finished: true, reason: "succeed" }]), poll: 1 })
  expect((await ok.ask("hi")).text).toBe(text)
})

test("the plugin answers a spent allowance with 429, resets_at and Retry-After, whole and streamed, never a 200", async () => {
  const plugin = () => I.createPlugin({ doubao: new Doubao({ app: fakeApp, openPage: async () => fakePage(spentReads()), poll: 1 }), newId: ids })
  for (const stream of [false, true]) {
    const loader = await plugin().auth.loader(async () => ({}))
    const r = await loader.fetch(req({ model: "auto", stream, messages: [{ role: "user", content: "hello" }] }))
    expect(r.status).toBe(429)
    const e = (await r.json()).error
    expect(e).toMatchObject({ type: "doubao_quota", status: 429 })
    expect(e.message).toContain("本月额度已用完，下个月恢复为你服务")
    expect([backAt("下个月") / 1000]).toContain(e.resets_at)
    const after = Number(r.headers.get("retry-after"))
    expect(Math.abs(Date.now() / 1000 + after - e.resets_at)).toBeLessThan(5)
  }
})

test("a stream holds a reply that starts like the notice until it is an answer", async () => {
  const answer = "本月额度已用完的话，可以升级到标准套餐，也可以换一个账号。"
  const page = fakePage([
    { sends: 1, reply: true, text: "本月额度", reasoning: "", finished: false },
    { sends: 1, reply: true, text: "本月额度已用完的话，", reasoning: "", finished: false },
    { sends: 1, reply: true, text: answer, reasoning: "", finished: true, reason: "succeed" },
  ])
  const loader = await I.createPlugin({ doubao: new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 }), newId: ids }).auth.loader(async () => ({}))
  const r = await loader.fetch(req({ model: "auto", stream: true, messages: [{ role: "user", content: "hello" }] }))
  expect(r.status).toBe(200)
  const ev = await events(r)
  expect(ev.filter((e) => e.choices?.[0]?.delta?.content).map((e) => e.choices[0].delta.content).join("")).toBe(answer)
  expect(ev.some((e) => e.error)).toBe(false)
})

test("a notice after a stream began with thinking ends it with a 429 frame, and none of its words as content", async () => {
  const loader = await I.createPlugin({ doubao: new Doubao({ app: fakeApp, openPage: async () => fakePage(spentReads("想一想")), poll: 1 }), newId: ids }).auth.loader(async () => ({}))
  const r = await loader.fetch(req({ model: "auto", stream: true, messages: [{ role: "user", content: "hello" }] }))
  expect(r.status).toBe(200)
  const ev = await events(r)
  expect(ev.filter((e) => e.choices?.[0]?.delta?.content).length).toBe(0)
  expect(ev.filter((e) => e.choices?.[0]?.delta?.reasoning_content).map((e) => e.choices[0].delta.reasoning_content).join("")).toBe("想一想")
  const e = ev.find((x) => x.error).error
  expect(e).toMatchObject({ type: "doubao_quota", status: 429, resets_at: backAt("下个月") / 1000 })
})

// ---- the daily check-in (签到) ----

// fakeDoubao is Doubao's /alice/ug/campaign/landing endpoints as the app's
// bundle (UgCampaignApiService, the sidebar popup host) shapes them: the
// check-in scripts run as the page runs them, in a context whose fetch is
// this fake and whose performance holds the page's own /alice/ calls.
function fakeDoubao(routes, { entries, storage, cookies } = {}) {
  const seen = []
  // the 每日签到 the check-in reads first: the campaign's detail, which offers
  // no daily_signin task unless a test gives one
  const detail = routes[DETAIL] ?? { body: { code: 0, msg: "", data: { campaign_code: CHECKIN_GROUP, tasks: [] } } }
  const fetch = async (url, init) => {
    const u = new URL(url)
    seen.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), body: JSON.parse(init.body), credentials: init.credentials, method: init.method })
    const r = u.pathname === DETAIL ? detail : routes[u.pathname]
    if (!r) throw new TypeError("Failed to fetch")
    const { status = 200, body } = typeof r === "function" ? r() : r
    return { status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) }
  }
  // the app's own call, which the plugin copies the query off — one with
  // runtime_version, as every request the app makes has it
  const performance = { getEntriesByType: () => entries ?? [{ name: "https://www.doubao.com/alice/basic/launch?version_code=20800&runtime_version=3.47.4&aid=497858&device_id=7001&msToken=tok&a_bogus=bog" }] }
  const page = {
    closed: false,
    calls: [],
    async eval(expr) {
      page.calls.push(expr)
      return vm.runInNewContext(expr, {
        fetch, performance, URL, URLSearchParams, JSON, String, Promise, setTimeout,
        navigator: { userAgent: "Doubao/3.47.4" },
        localStorage: { getItem: (k) => storage?.[k] ?? null },
      })
    },
    // the cookies the app's profile holds, as CDP hands them over
    async call(method) {
      page.calls.push(method)
      if (method !== "Network.getCookies") return {}
      return { cookies: cookies ?? [{ name: "sessionid", value: "s1", domain: ".doubao.com" }, { name: "ttwid", value: "t1", domain: ".doubao.com" }] }
    },
  }
  return { seen, page }
}

const checkinPlugin = (page, extra = {}, doubao = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-checkin-"))
  const started = []
  const d = new Doubao({ app: { start: async () => (started.push(1), 1), running: async () => (page ? 1 : 0), dataDir: dir, ...extra }, openPage: async () => page, poll: 1, ...doubao })
  return { p: I.createPlugin({ doubao: d }), started, dir }
}

// landing/get's check-in page (chosen_type 1) with a 签到 button
// (button_type 2), and the page it turns into once checked in
const MAIN = { code: 0, msg: "", data: { chosen_type: 1,
  main_page_info: { title: "每日签到领额度", content: "签到即得额外额度", buttons: [{ content: "立即签到", button_type: 2, button_style: 2 }, { content: "了解更多", button_type: 1, button_style: 1, action_link: "https://www.doubao.com/chat/" }] },
  complete_page_info: { title: "签到成功", content: "已连续签到 3 天", buttons: [{ content: "知道了", button_type: 3, button_style: 1 }] },
  extra_params: { campaign_code: "pc_incentive_task_mvp_v3" } } }
const CHECKED = { code: 0, msg: "", data: { checked_in: true, reward_status: 3, reward_code: "quota", reward_type: 1, continuous_days: 3 } }

test("the check-in presses Doubao's 签到 the way its page does, and says the streak", async () => {
  const { seen, page } = fakeDoubao({ [LANDING]: { body: MAIN }, [REPORT]: { body: { code: 0, msg: "" } }, [CHECKIN]: { body: CHECKED } })
  const { p, started, dir } = checkinPlugin(page)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({ outcome: "claimed", streak: 3, message: "签到成功，已连续签到 3 天" })
  // the 每日签到 the app itself shows is read first; it offers none here, so
  // the landing page's 签到 is pressed
  expect(seen.map((s) => s.path)).toEqual([DETAIL, LANDING, REPORT, CHECKIN])
  expect(seen[0].body).toEqual({ campaign_group_code: CHECKIN_GROUP })
  // the page's query and cookies, without its signature; the bodies the
  // page sends (no scene: the landing popup has no campaign group)
  for (const s of seen) {
    expect(s.query).toEqual({ version_code: "20800", runtime_version: "3.47.4", aid: "497858", device_id: "7001" })
    expect(s).toMatchObject({ method: "POST", credentials: "include" })
  }
  expect(seen[1].body).toEqual({})
  expect(seen[2].body).toEqual({ event_type: "user_operate", biz_event_name: "check_in" })
  expect(seen[3].body).toEqual({})
  // the window is never opened for it
  expect(started).toEqual([])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a 签到 card checks in and reports the card it was pressed on", async () => {
  const cards = { code: 0, data: { chosen_type: 3, landing_cards: [
    { card_id: "c1", card_code: "explore_task", card_style: 1, title: "完成任务", buttons: [{ button_id: "b0", content: "去完成", interaction_type: 1, button_data: "{}" }] },
    { card_id: "c2", card_code: "daily_checkin", card_style: 1, title: "每日签到", buttons: [{ button_id: "b1", content: "签到", interaction_type: "2", button_data: "{}" }] }] } }
  const { seen, page } = fakeDoubao({ [LANDING]: { body: cards }, [REPORT]: { body: { code: 0 } }, [CHECKIN]: { body: { code: "200", data: { checked_in: true, reward_status: 4, continuous_days: 1 } } } })
  const { p, dir } = checkinPlugin(page)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({ outcome: "claimed", streak: 1, message: "已签到，但豆包这次没有发放签到奖励" })
  expect(seen[2].body).toMatchObject({ event_type: "user_operate", biz_event_name: "check_in", card_event: { card_id: "c2", button_id: "b1" } })
  expect(seen[2].body.card_event.event_id).toBeString()
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a day already in, or no 签到 offered, checks nothing in", async () => {
  for (const [data, want] of [
    [{ chosen_type: 2, complete_page_info: { title: "今日已签到", buttons: [] } }, { outcome: "done", message: "今日已签到" }],
    [{ chosen_type: 0 }, { outcome: "inactive" }],
    [{ chosen_type: 3, landing_cards: [{ card_id: "c1", card_code: "t", title: "完成任务", buttons: [{ button_id: "b0", interaction_type: 1 }] }] }, { outcome: "inactive" }],
    [{ chosen_type: 1, main_page_info: { title: "下载豆包", buttons: [{ content: "去下载", button_type: 1, action_link: "https://www.doubao.com/" }] } }, { outcome: "inactive" }],
  ]) {
    const { seen, page } = fakeDoubao({ [LANDING]: { body: { code: 0, data } } })
    const { p, dir } = checkinPlugin(page)
    expect(await p.auth.checkin(async () => ({}), {})).toMatchObject(want)
    expect(seen.map((s) => s.path)).toEqual([DETAIL, LANDING])
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a check-in Doubao refuses fails with its words, and one nobody answered throws", async () => {
  const cases = [
    [{ [LANDING]: { status: 401, body: "" } }, "登录已过期"],
    [{ [LANDING]: { body: { code: 710012001, msg: "活动已结束" } } }, "活动已结束"],
    [{ [LANDING]: { body: MAIN }, [REPORT]: { body: { code: 0 } }, [CHECKIN]: { body: { code: 710022004, msg: "签到太频繁" } } }, "签到太频繁"],
    [{ [LANDING]: { body: MAIN }, [REPORT]: { body: { code: 0 } }, [CHECKIN]: { body: { code: 0, msg: "", data: { checked_in: false } } } }, "没有完成签到"],
    // the press's report failing is the page's business, not the check-in's
    [{ [LANDING]: { body: MAIN }, [CHECKIN]: { body: { code: 0, data: { checked_in: false } } } }, "没有完成签到"],
  ]
  for (const [routes, want] of cases) {
    const { page } = fakeDoubao(routes)
    const { p, dir } = checkinPlugin(page)
    const r = await p.auth.checkin(async () => ({}), {})
    expect(r.outcome).toBe("failed")
    expect(r.message).toContain(want)
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const { page } = fakeDoubao({})
  const { p, dir } = checkinPlugin(page)
  await expect(p.auth.checkin(async () => ({}), {})).rejects.toThrow("Failed to fetch")
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a 5xx reply is a failure even when its JSON says code 0, and says the status and its words", async () => {
  const call = async () => ({ status: 500, body: { code: 0, msg: "系统繁忙" }, text: JSON.stringify({ code: 0, msg: "系统繁忙" }) })
  const r = await checkinOf(call)
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("HTTP 500")
  expect(r.message).toContain("系统繁忙")
})

test("replay masks short credentials in both HTML and JSON failures", async () => {
  const session = { cookie: "sessionid=abcdefgh; csrf=abc123456==" }
  const page = replayOf(session, async () => new Response("<p>bad abc123456==</p>", { status: 502 }))
  expect((await checkinOf(page)).message).toBe("读取豆包签到的回复不是 JSON（HTTP 502）：bad …")
  const json = replayOf(session, async () => Response.json({ code: 0, msg: "bad abcdefgh" }, { status: 500 }))
  expect((await checkinOf(json)).message).toBe("读取豆包签到失败：HTTP 500：bad …")
})

test("a replayed non-JSON failure says the words of the page as well as the status", async () => {
  const page = "<html>\n<body><h1>502   Bad Gateway</h1></body>\n</html>"
  const call = replayOf({}, async () => new Response(page, { status: 502 }))
  const r = await checkinOf(call)
  expect(r.outcome).toBe("failed")
  expect(r.message).toBe("读取豆包签到的回复不是 JSON（HTTP 502）：502 Bad Gateway")
})

test("a non-JSON failure in the open app retains the response text", async () => {
  const { page } = fakeDoubao({ [LANDING]: { status: 502, body: "<h1>Gateway unavailable</h1>" } })
  const { p, dir } = checkinPlugin(page)
  try {
    expect(await p.auth.checkin(async () => ({}), {})).toEqual({
      outcome: "failed", message: "读取豆包签到的回复不是 JSON（HTTP 502）：Gateway unavailable",
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a non-JSON failure masks a Bearer value and a JWT in the page, and is cut at 200 characters", async () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhYmMifQ.sigvalue"
  const call = async () => ({ status: 503, body: null, text: `refused Bearer plainvalue with ${jwt} ${"y".repeat(300)}` })
  const r = await checkinOf(call)
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("refused Bearer … with … ")
  expect(r.message).not.toContain("plainvalue")
  expect(r.message).not.toContain("eyJzdWIiOiJhYmMifQ")
  const prefix = "refused Bearer … with … "
  expect(r.message).toBe(`读取豆包签到的回复不是 JSON（HTTP 503）：${prefix}${"y".repeat(200 - prefix.length)}…`)
})

test("a closed window is not opened to check in", async () => {
  const { p, started, dir } = checkinPlugin(null)
  const r = await p.auth.checkin(async () => ({}), {})
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("没有打开")
  expect(started).toEqual([])
  fs.rmSync(dir, { recursive: true, force: true })
  // never signed in through the plugin: said so, nothing started
  const never = checkinPlugin(null, { dataDir: path.join(os.tmpdir(), "doubao-checkin-none-" + Date.now()) })
  expect((await never.p.auth.checkin(async () => ({}), {})).message).toContain("还没有登录")
  fs.rmSync(never.dir, { recursive: true, force: true })
})

test("checkinOf leaves the reply's own code to decide, 0 and 200 alike", async () => {
  const call = async (p) => (p === LANDING ? { status: 200, body: MAIN } : p === CHECKIN ? { status: 200, body: { code: 200, data: { checked_in: true } } } : { status: 200, body: { code: 0 } })
  expect(await checkinOf(call)).toEqual({ outcome: "claimed", message: "签到成功，已连续签到 3 天" })
})

// ---- 窗口关着：额度和签到从记下的会话读 ----

// replayFetch is the plugin's own process asking Doubao (replayOf): it records
// what went out and answers from routes, as fakeDoubao does for a page's fetch
const replayFetch = (routes, seen = []) => async (url, init) => {
  const u = new URL(url)
  seen.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), body: JSON.parse(init.body), cookie: init.headers.cookie, ua: init.headers["user-agent"], method: init.method })
  const r = routes[u.pathname]
  if (!r) throw new TypeError("Failed to fetch")
  const { status = 200, body } = typeof r === "function" ? r() : r
  return { status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) }
}

// keep writes the replay.json a window that was open last time left behind.
// The cookie it holds is a whole jar's worth on purpose: what is used is the
// sign-in alone (onlySignIn), whichever file it comes from.
const keep = (dir, session = { query: "runtime_version=3.47.4&aid=497858&device_id=7001", cookie: "sessionid=s1; ttwid=t1", ua: "Doubao/3.47.4", at: Date.now() }) =>
  fs.writeFileSync(path.join(dir, "replay.json"), JSON.stringify(session))

test("窗口关着，额度用记下的会话读，不必拉起豆包", async () => {
  const seen = []
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [QUOTA_PATH]: { body: SUMMARY.body } }, seen) })
  keep(dir)
  expect(await p.auth.usage(async () => ({}))).toEqual({ plan: "标准套餐", windows: [{ name: "额度", used: 0 }] })
  // the app's own query, the sign-in cookie alone, and the page's own UA
  expect(seen).toMatchObject([{ path: QUOTA_PATH, method: "POST", cookie: "sessionid=s1", ua: "Doubao/3.47.4" }])
  expect(seen[0].query).toEqual({ runtime_version: "3.47.4", aid: "497858", device_id: "7001" })
  expect(seen[0].body).toEqual({ product_line: "membership" })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("the allowance falls back to the bare path when Doubao won't take the kept query", async () => {
  let n = 0
  const seen = []
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [QUOTA_PATH]: () => (++n === 1
    ? { body: { code: 710010702, msg: "系统错误" } }
    : { body: { code: 0, data: { window_limit_section: { window_limit_groups: [{ window_limits: [{ start_time: 0, end_time: 0, used_percent: 7 }] }] } } } }) }, seen) })
  keep(dir)
  expect((await p.auth.usage(async () => ({}))).windows).toEqual([{ name: "额度", used: 7 }])
  expect(seen.map((s) => Object.keys(s.query).length > 0)).toEqual([true, false])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a kept session with no cookies is no session: a closed window still says so", async () => {
  const seen = []
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [QUOTA_PATH]: { body: SUMMARY.body } }, seen) })
  keep(dir, { query: "runtime_version=3.47.4", cookie: "", ua: "", at: 1 })
  expect((await p.auth.usage(async () => ({}))).error).toContain("没有打开")
  expect(seen).toEqual([])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a kept session Doubao turns down says the sign-in is over, as an open window's would", async () => {
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [QUOTA_PATH]: { status: 401, body: null } }) })
  keep(dir)
  const u = await p.auth.usage(async () => ({}))
  expect(u.signIn).toBe("kept")
  expect(u.error).toContain("过期")
  // and it is not sent again on the next poll
  expect(fs.existsSync(path.join(dir, "replay.json"))).toBe(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a kept session older than the app's own was is not used", async () => {
  const seen = []
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [QUOTA_PATH]: { body: SUMMARY.body } }, seen) })
  keep(dir, { query: "runtime_version=3.47.4&aid=497858&device_id=7001", cookie: "sessionid=s1", ua: "Doubao/3.47.4", at: Date.now() - SESSION_AGE - 1 })
  expect((await p.auth.usage(async () => ({}))).error).toContain("没有打开")
  expect(seen).toEqual([])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a check-in Doubao turns down drops the session even though it raises", async () => {
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [DETAIL]: { status: 403, body: null }, [LANDING]: { status: 403, body: null } }) })
  keep(dir)
  expect((await p.auth.checkin(async () => ({}), {})).outcome).not.toBe("done")
  expect(fs.existsSync(path.join(dir, "replay.json"))).toBe(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

// what Doubao answers a replay with an empty jar (read off a real account):
// HTTP 200, and a code that is the only sign the session is not signed in
const SIGNED_OUT = { code: 710012001, msg: "登录已过期，请重新登录", message: "login invalid", data: null }

test("a 710012001 answer drops the kept session: 200 is still a refused sign-in", async () => {
  const seen = []
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [QUOTA_PATH]: { body: SIGNED_OUT } }, seen) })
  keep(dir)
  expect((await p.auth.usage(async () => ({}))).error).toBeTruthy()
  expect(fs.existsSync(path.join(dir, "replay.json"))).toBe(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a 710012001 answer to the check-in drops the kept session too", async () => {
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({ [DETAIL]: { body: SIGNED_OUT }, [LANDING]: { body: SIGNED_OUT } }) })
  keep(dir)
  expect((await p.auth.checkin(async () => ({}), {})).outcome).not.toBe("done")
  expect(fs.existsSync(path.join(dir, "replay.json"))).toBe(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a replayed call carries the app's own headers, not a copied UA and nothing else", async () => {
  const seen = []
  const fetch = async (url, init) => {
    seen.push(init.headers)
    return { status: 200, text: async () => JSON.stringify({ code: 0 }) }
  }
  const uaData = { brands: [{ brand: "Chromium", version: "147" }, { brand: "Not.A/Brand", version: "8" }], mobile: false, platform: "Windows" }
  await replayOf({ query: "", cookie: "sessionid=s1", ua: "Doubao/3.47.4", uaData }, fetch)(QUOTA_PATH, {})
  expect(seen[0]).toEqual({
    accept: "application/json, text/plain, */*",
    "content-type": "application/json",
    "agw-js-conv": "str",
    referer: "chrome://doubao-chat/",
    cookie: "sessionid=s1",
    "user-agent": "Doubao/3.47.4",
    "sec-ch-ua": '"Chromium";v="147", "Not.A/Brand";v="8"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
  })
})

test("a window that was open keeps the page's query and sign-in for the next read", async () => {
  const { page, seen } = fakeDoubao({ [QUOTA_PATH]: { body: SUMMARY.body } })
  const { p, dir } = checkinPlugin(page)
  expect((await p.auth.usage(async () => ({}))).plan).toBe("标准套餐")
  const kept = JSON.parse(fs.readFileSync(path.join(dir, "replay.json"), "utf8"))
  // the app's own query without msToken and a_bogus, and of the profile's
  // doubao.com cookies only the one /alice/ is signed by
  expect(kept.query).toBe("version_code=20800&runtime_version=3.47.4&aid=497858&device_id=7001")
  expect(kept.cookie).toBe("sessionid=s1")
  expect(kept.ua).toBe("Doubao/3.47.4")
  expect(typeof kept.at).toBe("number")
  expect(seen.map((s) => s.path)).toEqual([QUOTA_PATH])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("the kept session is written where only this user can read it", async () => {
  // a sign-in, so not the default umask — including the temp file, which a
  // crashed write can leave behind at any mode, and rename carries that mode
  // onto replay.json. Windows has no POSIX bits to set: there the file is
  // protected by the profile's own ACL
  const { page } = fakeDoubao({ [QUOTA_PATH]: { body: SUMMARY.body } })
  const { p, dir } = checkinPlugin(page)
  const posix = process.platform !== "win32"
  if (posix) {
    fs.writeFileSync(path.join(dir, "replay.json.tmp"), "{}")
    fs.chmodSync(path.join(dir, "replay.json.tmp"), 0o644)
    expect(fs.statSync(path.join(dir, "replay.json.tmp")).mode & 0o777).toBe(0o644)
  }
  await p.auth.usage(async () => ({}))
  if (posix) expect(fs.statSync(path.join(dir, "replay.json")).mode & 0o777).toBe(0o600)
  expect(fs.readdirSync(dir)).toEqual(["replay.json"])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a window that made no call of its own keeps no session: its query would be a guess", async () => {
  const { page } = fakeDoubao({ [QUOTA_PATH]: { body: SUMMARY.body } }, { entries: [] })
  const { p, dir } = checkinPlugin(page)
  await p.auth.usage(async () => ({}))
  expect(fs.existsSync(path.join(dir, "replay.json"))).toBe(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("窗口关着，签到用记下的会话按，且当作页面自己发出过请求", async () => {
  const seen = []
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({
    [DETAIL]: { body: signinDetail({ checked_in_today: false, continuous_days: 3, reward: { reward_amount: 200 } }) },
    [CHECKIN]: { body: { code: 0, msg: "", data: { checked_in: true, continuous_days: 4, idempotent: false, reward_amount: 200, reward_status: 3 } } },
  }, seen) })
  keep(dir)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({ outcome: "claimed", streak: 4, credit: 200 })
  expect(seen.map((s) => s.path)).toEqual([DETAIL, CHECKIN])
  expect(seen.every((s) => s.cookie === "sessionid=s1")).toBe(true)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a closed window's check-in is not called incomplete: its kept query is the app's own", async () => {
  const { p, dir } = checkinPlugin(null, {}, { fetch: replayFetch({
    [DETAIL]: { body: { code: 0, msg: "", data: { campaign_code: CHECKIN_GROUP, tasks: [] } } },
    [LANDING]: { body: { code: 0, data: { chosen_type: 1, main_page_info: { buttons: [] } } } },
  }) })
  keep(dir)
  expect((await p.auth.checkin(async () => ({}), {})).outcome).toBe("inactive")
  fs.rmSync(dir, { recursive: true, force: true })
})

// ---- the app's own 每日签到 (daily_signin) ----

// the PC incentive campaign's detail, with (or without) its 每日签到 task, as
// the app's bundle (UgCampaignApiService.GetCampaignV3Detail) asks for it
const signinDetail = (checkin) => ({ code: 0, msg: "", data: {
  campaign_code: CHECKIN_GROUP,
  progress: { total_amount: 2600 },
  tasks: [
    { campaign_code: "pc_task_complete_work_task_daily", campaign_group_code: CHECKIN_GROUP, task_kind: "chat_activity", task_status: 1, title: "每日完成一项工作任务" },
    { campaign_code: "daily_signin", campaign_group_code: CHECKIN_GROUP, task_kind: "daily_signin", task_status: 3, title: "每日签到", daily_checkin: checkin },
  ],
} })

test("the app's own 每日签到 is read first: a day already in is done without pressing anything", async () => {
  const { seen, page } = fakeDoubao({ [DETAIL]: { body: signinDetail({
    checked_in_today: true, continuous_days: 4, last_checkin_date: "2026-11-27",
    reward: { reward_amount: 200, reward_type: "quota_grant" }, reward_status: 3, total_days: 12 }) } })
  const { p, dir } = checkinPlugin(page)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({
    outcome: "done", streak: 4, credit: 200, message: "今日已签到（已连续 4 天，今天领 200 额度）" })
  // nothing was pressed, and no landing page was asked for
  expect(seen.map((s) => s.path)).toEqual([DETAIL])
  expect(seen[0].body).toEqual({ campaign_group_code: CHECKIN_GROUP })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a 每日签到 not in yet is pressed, and says what Doubao gave", async () => {
  const { seen, page } = fakeDoubao({
    [DETAIL]: { body: signinDetail({ checked_in_today: false, continuous_days: 3, reward: { reward_amount: 200 } }) },
    [REPORT]: { body: { code: 0 } },
    [CHECKIN]: { body: { code: 0, msg: "", data: { checked_in: true, checkin_date: "2026-11-28", continuous_days: 4, idempotent: false, reward_amount: 200, reward_code: "quota_grant", reward_status: 3 } } },
  })
  const { p, dir } = checkinPlugin(page)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({ outcome: "claimed", streak: 4, credit: 200 })
  // the campaign's own 每日签到 is not a landing page: its press is the
  // check-in alone, with no landing/report beside it
  expect(seen.map((s) => s.path)).toEqual([DETAIL, CHECKIN])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a press Doubao answers as already in is done, not claimed a second time", async () => {
  const { page } = fakeDoubao({
    [DETAIL]: { body: signinDetail({ checked_in_today: false, reward: { reward_amount: 200 } }) },
    [REPORT]: { body: { code: 0 } },
    [CHECKIN]: { body: { code: 0, msg: "", data: { checked_in: true, continuous_days: 4, idempotent: true, reward_amount: 200, reward_status: 3 } } },
  })
  const { p, dir } = checkinPlugin(page)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({
    outcome: "done", streak: 4, credit: 200, message: "今日已签到" })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a 每日签到 Doubao hands nothing new for keeps the task's own reward out of it", async () => {
  const { page } = fakeDoubao({
    [DETAIL]: { body: signinDetail({ checked_in_today: false, reward: { reward_amount: 200 }, reward_status: 4 }) },
    [REPORT]: { body: { code: 0 } },
    [CHECKIN]: { body: { code: 0, msg: "", data: { checked_in: true, continuous_days: 2, reward_status: 4 } } },
  })
  const { p, dir } = checkinPlugin(page)
  expect(await p.auth.checkin(async () => ({}), {})).toEqual({
    outcome: "claimed", streak: 2, message: "已签到，但豆包这次没有发放签到奖励" })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("Doubao's 系统错误 is said as what it is, not as this account having no 签到", async () => {
  const { page } = fakeDoubao({
    [DETAIL]: { body: { data: null, code: 710010702, msg: "系统错误", message: "system error" } },
    [LANDING]: { body: { code: 0, msg: "", data: { chosen_type: 0 } } },
  })
  const { p, dir } = checkinPlugin(page)
  const r = await p.auth.checkin(async () => ({}), {})
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("系统错误")
  expect(r.message).not.toContain("没有给这个账号")
  fs.rmSync(dir, { recursive: true, force: true })
})

test("the query is taken from a request that carries the app's parameters, not from a bare one", async () => {
  // a bare path the page signed (msToken, a_bogus only) names none of them:
  // taking one gave a query of nothing, and 系统错误 for ever after
  const entries = [
    { name: "https://www.doubao.com/alice/basic/launch?version_code=20800&runtime_version=3.47.4&aid=497858&device_id=7001&msToken=tok&a_bogus=bog" },
    { name: "https://www.doubao.com/alice/ug/campaign/landing/get?msToken=late&a_bogus=later" },
  ]
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ path: new URL(url).pathname, query: Object.fromEntries(new URL(url).searchParams), body: JSON.parse(init.body) })
    return { status: 200, text: async () => JSON.stringify({ code: 0, msg: "", data: { campaign_code: CHECKIN_GROUP, tasks: [] } }) }
  }
  const page = {
    closed: false,
    async eval(expr) {
      return vm.runInNewContext(expr, { fetch, performance: { getEntriesByType: () => entries }, URL, URLSearchParams, JSON, String, Promise, setTimeout })
    },
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-query-"))
  const p = I.createPlugin({ doubao: new Doubao({ app: { start: async () => 1, running: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 }) })
  await p.auth.checkin(async () => ({}), {})
  expect(seen[0].query).toEqual({ version_code: "20800", runtime_version: "3.47.4", aid: "497858", device_id: "7001" })
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a check-in waits for a window that has just opened to make its own call", async () => {
  // a cold launch took about 6s here from the window answering to the app's
  // first request, and until then the campaign answers a query the page built
  // alone — which is not this account's task list
  let appCall = false
  const reduced = { code: 0, msg: "", data: { campaign_code: CHECKIN_GROUP, tasks: [{ campaign_code: "c2b_guide", task_status: 0 }] } }
  const { seen, page } = fakeDoubao({
    [DETAIL]: () => ({ body: appCall ? signinDetail({ checked_in_today: true, continuous_days: 5 }) : reduced }),
    [LANDING]: { body: { code: 0, msg: "", data: { chosen_type: 0 } } },
  })
  const realEval = page.eval.bind(page)
  let looks = 0
  page.eval = async (expr) => {
    if (expr === OWN_QUERY) { if (++looks > 3) appCall = true; return appCall }
    return realEval(expr)
  }
  const { p, dir } = checkinPlugin(page, {}, { queryWait: 2000 })
  expect(await p.auth.checkin(async () => ({}), {})).toMatchObject({ outcome: "done", streak: 5 })
  expect(looks).toBeGreaterThanOrEqual(4)
  expect(seen.map((s) => s.path)).toEqual([DETAIL])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("a call the plugin made itself is not taken for the app's own", async () => {
  // the built query carries device_id and aid too, so having them cannot make
  // a request the app's: runtime_version is the mark, and a query without it
  // is the plugin's own. Reading device_id and aid alone did take it, and then
  // every later read copied the plugin's reduced query — a check-in said
  // inactive for an account Doubao does offer a 签到 to
  const pluginCall = [{ name: "https://www.doubao.com/alice/ug/campaign/v3/detail/?language=zh&aid=582478&device_id=2363275611479300&msToken=tok&a_bogus=bog" }]
  const { seen, page } = fakeDoubao({
    [DETAIL]: { body: { code: 0, msg: "", data: { campaign_code: CHECKIN_GROUP, tasks: [{ campaign_code: "c2b_guide", task_status: 0 }] } } },
    [LANDING]: { body: { code: 0, msg: "", data: { chosen_type: 0 } } },
  }, { entries: pluginCall, storage: FRESH_STORAGE })
  const { p, dir } = checkinPlugin(page, {}, { queryWait: 0 })
  const r = await p.auth.checkin(async () => ({}), {})
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("还没有发出")
  // the query it sent is the page's own build, not the call the plugin made
  expect(seen[0].query).toMatchObject({ aid: "582478", device_id: "2363275611479300", pc_version: "2.38.12" })
  expect(seen[0].query.runtime_version).toBeUndefined()
  fs.rmSync(dir, { recursive: true, force: true })
})

// a window that has made no call of its own: everything the plugin may build
// a query from is what the page keeps about this install
const FRESH_STORAGE = {
  client_device_info: JSON.stringify({ deviceId: "2363275611479300", appId: 582478, appVersion: "2.38.12", chromiumVersion: "147.0.7727.149", osName: "windows" }),
  client_brand_info: JSON.stringify({ channel: "1001", buildChannel: "win", version: "2.38.12" }),
  flow_user_country: "CN",
  s_v_web_id: "verify_mwygbqpe_fFVF52Al_aC8v_4kxO_8sIP_G2dA5Xu2XaaS",
  samantha_web_web_id: JSON.stringify({ web_id: "7712696343000696339" }),
}

test("a window that has made no call of its own builds only the query the page has, and says so instead of inactive", async () => {
  // the page keeps no version_code, runtime_version, fp, web_id or web_tab_id
  // anywhere — they are the app's own call's — so the built query leaves them
  // out, and Doubao answers it with the campaign's reduced task list, which is
  // not this account's: that is a read to try again, not "no 签到 today"
  const { seen, page } = fakeDoubao({
    [DETAIL]: { body: { code: 0, msg: "", data: { campaign_code: CHECKIN_GROUP, tasks: [{ campaign_code: "c2b_guide", task_status: 0 }] } } },
    [LANDING]: { body: { code: 0, msg: "", data: { chosen_type: 0 } } },
  }, { entries: [], storage: FRESH_STORAGE })
  const { p, dir } = checkinPlugin(page, {}, { queryWait: 0 })
  const r = await p.auth.checkin(async () => ({}), {})
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("还没有发出")
  // what went out: the page's device, its build channel, its country — and
  // nothing it does not have
  expect(seen[0].query).toEqual({
    language: "zh", device_platform: "web", doubao_device_platform: "desktop",
    aid: "582478", real_aid: "582478", pkg_type: "release_version", device_id: "2363275611479300",
    pc_version: "2.38.12", doubao_pc_version: "2.38.12", tea_uuid: "2363275611479300",
    samantha_web: "1", web_platform: "desktop", "use-olympus-account": "1", runtime: "web",
    client_platform: "pc_client", chromium_version: "147.0.7727.149", os: "windows", channel: "win",
    region: "CN", sys_region: "CN",
  })
  for (const name of ["version_code", "runtime_version", "fp", "web_id", "web_tab_id", "msToken", "a_bogus"])
    expect(seen[0].query[name]).toBeUndefined()
  fs.rmSync(dir, { recursive: true, force: true })
})

// ---- drawing (Seedream) ----

const drawReplies = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "testdata", "draw-replies.json"), "utf8")).messages

test("READ gives every picture the task drew, at full size, from every reply", async () => {
  const r = await fakeDom({ messages: drawReplies }).run(READ)
  expect(r.images).toEqual([
    // the image tool's: full_size_url, else main_site_url
    expect.stringContaining("x-signature=full1"),
    expect.stringContaining("x-signature=main2"),
    // a creation's image_ori, the one the app downloads; a video is no picture
    "https://p9-flow-imagex-sign.byteimg.com/ocean-cloud-tos/c1.jpeg~tplv-ori.jpeg?x-signature=o",
    // a rich media layout's creation (type 6); its other media are not
    "https://p26-flow-imagex-sign.byteimg.com/ocean-cloud-tos/r1.jpeg~tplv-ori.jpeg?x-signature=o",
  ])
  // one Doubao banned is counted, not kept
  expect(r.refused).toBe(1)
  expect(r).toMatchObject({ acts: [], text: "图片已生成。", finished: true })
  // a reply with no picture has none
  expect(await fakeDom({ messages: [{ message_id: 1, content_blocks_v2: [textBlock("Hello")], ext: { is_finish: "1" } }] }).run(READ)).toMatchObject({ images: [], refused: 0 })
})

test("a drawing asks for the pictures, the count and the ratio, and nothing else", () => {
  const p = drawPrompt({ prompt: " 一只橘猫在窗台上晒太阳 ", n: 2, size: "1536x1024" })
  expect(p).toContain("生成 2 张图片，画面比例 3:2")
  expect(p).toContain("不要写文件、不要运行代码")
  expect(p.endsWith("一只橘猫在窗台上晒太阳")).toBe(true)
  expect(drawPrompt({ prompt: "x", n: 99 })).toContain(`生成 ${IMAGES_MAX} 张图片。`)
  expect(drawPrompt({ prompt: "x", n: 0 })).toContain("生成 1 张图片。")
  expect(ratioOf("16:9")).toBe("16:9")
  expect(ratioOf("2048x2048")).toBe("1:1")
  expect(ratioOf("2848x1600")).toBe("89:50")
  expect(ratioOf("auto")).toBe("")
  expect(ratioOf("2K")).toBe("")
  expect(ratioOf(undefined)).toBe("")
})

const drew = (images, extra = {}) => ({ sends: 1, reply: true, acts: [], mode: "云电脑", text: "图片已生成。", reasoning: "", images, refused: 0, finished: true, reason: "succeed", ...extra })

test("draw runs a task on the default model and gives what it drew, as many as were asked", async () => {
  const page = fakePage([{ ...drew([]), finished: false, text: "" }, drew(["https://a.example/1.png", "https://a.example/2.png", "https://a.example/3.png"])])
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  const r = await d.draw({ prompt: "橘猫", n: 2, size: "16:9" })
  expect(r.images).toEqual(["https://a.example/1.png", "https://a.example/2.png"])
  expect(page.calls.find((c) => c.includes("insertContent"))).toContain("画面比例 16:9")
  expect(page.calls.find((c) => c.includes("chat_input_action_model"))).toContain(MODELS.auto.label)
  expect(page.stops).toBe(0)
})

test("a drawing whose agent goes on to act keeps its pictures and is stopped; one that acts first is refused", async () => {
  const after = fakePage([drew(["https://a.example/1.png"], { finished: false }), drew(["https://a.example/1.png"], { acts: ["操作文件"], finished: false })])
  const r = await new Doubao({ app: fakeApp, openPage: async () => after, poll: 1 }).draw({ prompt: "x" })
  expect(r.images).toEqual(["https://a.example/1.png"])
  expect(after.stops).toBe(1)
  const first = fakePage([drew([], { acts: ["运行代码"], finished: false })])
  await expect(new Doubao({ app: fakeApp, openPage: async () => first, poll: 1 }).draw({ prompt: "x" })).rejects.toMatchObject({ code: "doubao_acted" })
  expect(first.stops).toBe(1)
})

test("a drawing that ends with no picture says why, in Doubao's words", async () => {
  const none = fakePage([drew([], { text: "抱歉，这个内容我无法生成。" })])
  const err = await new Doubao({ app: fakeApp, openPage: async () => none, poll: 1 }).draw({ prompt: "x" }).catch((e) => e)
  expect(err).toMatchObject({ code: "doubao_no_image", status: 502 })
  expect(err.message).toContain("抱歉，这个内容我无法生成。")
  const banned = fakePage([drew([], { text: "", refused: 1 })])
  await expect(new Doubao({ app: fakeApp, openPage: async () => banned, poll: 1 }).draw({ prompt: "x" })).rejects.toMatchObject({ code: "doubao_no_image", status: 400 })
  // a text answer is still one when no picture was asked for
  const text = fakePage([drew([], { text: "Hello" })])
  expect((await new Doubao({ app: fakeApp, openPage: async () => text, poll: 1 }).ask("x")).text).toBe("Hello")
})

const draw = (body, p = "/images/generations") => new Request(I.BASE + p, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })

test("the plugin lists Seedream as a model that gives images, and draws with it at images/generations", async () => {
  const asked = []
  const doubao = { draw: async (o) => { asked.push(o); return { images: ["https://a.example/1.png", "https://a.example/2.png"], text: "" } }, ask: async () => ({ text: "ok", reasoning: "" }) }
  const p = I.createPlugin({ doubao, newId: ids })
  const cfg = {}
  await p.config(cfg)
  const m = cfg.provider["doubao-work"].models.seedream
  expect(m.modalities).toEqual({ input: ["text"], output: ["image"] })
  expect(cfg.provider["doubao-work"].npm).toBe("@ai-sdk/openai-compatible")
  const loader = await p.auth.loader(async () => ({}))
  // magpie's request as drawImages writes it
  const res = await loader.fetch(draw({ model: "seedream", prompt: "橘猫", n: 2, size: "2048x2048" }))
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.data).toEqual([{ url: "https://a.example/1.png" }, { url: "https://a.example/2.png" }])
  expect(body.created).toBeGreaterThan(0)
  expect(asked[0]).toMatchObject({ prompt: "橘猫", n: 2, size: "2048x2048" })
  expect((await loader.fetch(draw({ model: "doubao-work/seedream", prompt: "x" }))).status).toBe(200)
  expect((await loader.fetch(draw({ model: "auto", prompt: "x" }))).status).toBe(404)
  expect((await loader.fetch(draw({ model: "seedream", prompt: " " }))).status).toBe(400)
  expect((await loader.fetch(draw({ model: "seedream", prompt: "x" }, "/images/edits"))).status).toBe(400)
  // Seedream is not a chat model
  expect((await loader.fetch(req({ model: "seedream", messages: [{ role: "user", content: "hi" }] }))).status).toBe(400)
  expect(asked.length).toBe(2)
})

test("a drawing Doubao refused or couldn't run is an HTTP error, a sign-out passed on", async () => {
  const fail = (e) => I.createPlugin({ doubao: { draw: async () => { throw e } } }).auth.loader(async () => ({}))
  const none = await (await fail(new I.DoubaoError("豆包这次没有生成图片。", "doubao_no_image", { status: 502 }))).fetch(draw({ model: "seedream", prompt: "x" }))
  expect(none.status).toBe(502)
  expect((await none.json()).error.message).toContain("没有生成图片")
  const out = await fail(Object.assign(Error("signed out"), { signIn: "expired" }))
  await expect(out.fetch(draw({ model: "seedream", prompt: "x" }))).rejects.toMatchObject({ signIn: "expired" })
})

// ---- one check-in at a time, and the deadlines around it ----

// SIGNED is the app's own 每日签到 task, already in: the read that answers a
// check-in without pressing anything
const SIGNED = { code: 0, data: { tasks: [{ campaign_code: "daily_signin",
  daily_checkin: { checked_in_today: true, continuous_days: 4, reward: { reward_amount: 200 }, reward_status: 3 } }] } }

test("two check-ins at once press Doubao once, and the second is answered by the first", async () => {
  const { seen, page } = fakeDoubao({ [LANDING]: { body: MAIN }, [REPORT]: { body: { code: 0 } }, [CHECKIN]: { body: CHECKED } })
  const { p, dir } = checkinPlugin(page)
  try {
    const [a, b] = await Promise.all([p.auth.checkin(async () => ({}), {}), p.auth.checkin(async () => ({}), {})])
    expect(a).toEqual({ outcome: "claimed", streak: 3, message: "签到成功，已连续签到 3 天" })
    expect(b).toEqual(a)
    // one detail read, one landing read, one report, one press: not two of each
    expect(seen.map((s) => s.path)).toEqual([DETAIL, LANDING, REPORT, CHECKIN])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a day that is in is remembered for a minute: a second check-in asks Doubao nothing", async () => {
  const { seen, page } = fakeDoubao({ [DETAIL]: { body: SIGNED } })
  const { p, dir } = checkinPlugin(page)
  try {
    const first = await p.auth.checkin(async () => ({}), {})
    expect(first).toMatchObject({ outcome: "done", streak: 4, credit: 200 })
    const asked = seen.length
    expect(asked).toBeGreaterThan(0)
    expect(await p.auth.checkin(async () => ({}), {})).toEqual(first)
    expect(seen.length).toBe(asked)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a check-in that failed is not remembered: the next one asks again", async () => {
  const notIn = { code: 0, data: { tasks: [{ campaign_code: "daily_signin",
    daily_checkin: { checked_in_today: false, continuous_days: 2, reward: { reward_amount: 200 }, reward_status: 3 } }] } }
  const { seen, page } = fakeDoubao({ [DETAIL]: { body: notIn }, [CHECKIN]: { body: { code: 1, msg: "系统错误" } } })
  const { p, dir } = checkinPlugin(page)
  try {
    expect((await p.auth.checkin(async () => ({}), {})).outcome).toBe("failed")
    const asked = seen.length
    expect((await p.auth.checkin(async () => ({}), {})).outcome).toBe("failed")
    // a failure is a question still open, not a day that is in
    expect(seen.length).toBeGreaterThan(asked)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("with no memory asked for, each check-in presses again", async () => {
  const { seen, page } = fakeDoubao({ [DETAIL]: { body: SIGNED } })
  const { p, dir } = checkinPlugin(page, {}, { checkinTtl: 0 })
  try {
    await p.auth.checkin(async () => ({}), {})
    const asked = seen.length
    await p.auth.checkin(async () => ({}), {})
    expect(seen.length).toBeGreaterThan(asked)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a DevTools call gives up at its deadline instead of waiting for a page that stopped answering", async () => {
  const page = await Page.open(1, (t) => t.url.includes("chat"), {
    fetchImpl: async () => Response.json([{ type: "page", url: "doubao://doubao-chat/chat", webSocketDebuggerUrl: "ws://x" }]),
    WebSocketImpl: SilentWS,
  })
  await expect(page.eval("1+1", { timeout: 30 })).rejects.toMatchObject({ code: "cdp_timeout" })
  // a call left in the pending map would hold the next one's answer
  expect(page.pending.size).toBe(0)
})

test("a DevTools call stops waiting when its signal aborts, and the run it belongs to goes on", async () => {
  const page = await Page.open(1, (t) => t.url.includes("chat"), {
    fetchImpl: async () => Response.json([{ type: "page", url: "doubao://doubao-chat/chat", webSocketDebuggerUrl: "ws://x" }]),
    WebSocketImpl: SilentWS,
  })
  const ctl = new AbortController()
  const waiting = page.eval("1+1", { signal: ctl.signal })
  ctl.abort()
  expect(await waiting.catch((e) => e)).toBeTruthy()
  expect(page.pending.size).toBe(0)
})

test("a read the page could not answer is tried again, not the end of the reply", async () => {
  const page = fakePage([{ sends: 1, reply: true, text: "Hello", reasoning: "", finished: true, reason: "succeed" }])
  const read = page.eval.bind(page)
  // a page being navigated answers no read for a moment, then does
  let broken = 2
  page.eval = async (expr, opts) => {
    if (expr === READ && broken-- > 0) throw Error("page: Error: navigating")
    return read(expr, opts)
  }
  const d = new Doubao({ app: fakeApp, openPage: async () => page, poll: 1 })
  expect((await d.ask("hi")).text).toBe("Hello")
})

// fakeTrustedPage is Doubao 2.40's page for the node-driven parts: the model
// menu opens only on a trusted click at the button's centre, hovering a model
// row opens its card (the 推理强度 row), hovering 推理强度 opens its levels,
// and a trusted click picks a row or a level. page.eval answers the DOM
// queries those steps make from that state.
function fakeTrustedPage({ rows = [{ label: "自动" }, { label: "DeepSeek V4.1 Flash", lines: ["0.65x"] }], model = "自动", effort = "中", targetEffort = "低" } = {}) {
  const calls = [], keys = []
  let menuOpen = false, cardOpen = false, subOpen = false
  let shownModel = model, shownEffort = effort, clickedRow = model
  const near = (p, x, y) => Math.abs(p.x - x) <= 5 && Math.abs(p.y - y) <= 5
  const AT = { model: { x: 10, y: 10 }, row: { x: 20, y: 100 }, effortRow: { x: 30, y: 200 }, option: { x: 40, y: 300 } }
  const close = () => { menuOpen = false; cardOpen = false; subOpen = false }
  const only = (list) => list.find((r) => (r.label || "").trim())
  const page = {
    calls,
    keys,
    async eval(expr) {
      calls.push(expr)
      if (expr === STOP) return ""
      if (expr === STATE) return { signedIn: true, name: "yetone", sends: 0 }
      if (expr === NEW_TASK) return ""
      if (expr === CLOUD) return ""
      if (expr === MENU) return { error: "trusted" }
      if (expr === LIST) return { error: "no list step" }
      if (expr === SEND) return true
      if (expr === READ) return { sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }
      if (expr.includes('return "trusted"')) return "trusted"
      if (expr.includes("return { rows };")) return menuOpen ? { rows: rows.map((r) => ({ lines: [], upgrade: false, ...r })) } : { error: "no model menu" }
      if (expr.includes("if (!it) return { err:") && expr.includes("const label =")) {
        const m = /const label = (".*?")/.exec(expr)
        const label = m ? JSON.parse(m[1]) : ""
        if (menuOpen && only(rows.filter((r) => r.label === label))) { clickedRow = label; return AT.row }
        return { err: "no " + label + " in the model menu" }
      }
      if (expr.includes("return !!(") && expr.includes('const ms = $$("[role=menu]")')) return menuOpen
      if (expr.includes('const el = ($("[data-testid=chat_input_action_model]"))')) return AT.model
      if (expr.includes('const el = (') && expr.includes("推理强度")) return cardOpen ? AT.effortRow : null
      if (expr.includes('const el = (') && expr.includes('querySelectorAll("svg")')) return menuOpen ? AT.row : null
      if (expr.includes('const el = ((() =>') && expr.includes('const ms = $$("[role=menu]")')) return subOpen ? AT.option : null
      if (expr.includes("const LEVELS = ") && expr.includes("chat_input_action_model")) return shownEffort
      if (expr.includes("chat_input_action_model") && expr.includes('split("\\n")[0]') && !expr.includes("const el =")) return shownModel
      if (expr.includes("insertContent")) return 10
      throw Error("unexpected eval: " + expr.slice(0, 120))
    },
    async key(k) { keys.push(k); if (k === "Escape") close() },
    async call(method, params) {
      calls.push(method)
      if (method !== "Input.dispatchMouseEvent") return {}
      if (params.type === "mouseMoved") {
        if (menuOpen && near(params, AT.row.x, AT.row.y)) cardOpen = true
        if (cardOpen && near(params, AT.effortRow.x, AT.effortRow.y)) subOpen = true
      }
      if (params.type === "mousePressed" && params.button === "left") {
        if (near(params, AT.model.x, AT.model.y)) { close(); menuOpen = true }
        else if (menuOpen && subOpen && near(params, AT.option.x, AT.option.y)) { shownEffort = targetEffort; close() }
        else if (menuOpen && near(params, AT.row.x, AT.row.y)) { shownModel = clickedRow; close() }
      }
      return {}
    },
  }
  return page
}

test("ask drives Doubao 2.40's model menu and 推理强度 card with trusted pointer input", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({
    v: 3,
    at: Date.now(),
    models: {
      auto: MODELS.auto,
      "deepseek-v4.1-flash": { label: "DeepSeek V4.1 Flash", name: "DeepSeek V4.1 Flash", key: "person-deepseek-v4-1-flash-261017", efforts: ["低", "中", "高", "极高", "最高"], effort: "高" },
    },
  }))
  const page = fakeTrustedPage({ rows: [{ label: "自动" }, { label: "DeepSeek V4.1 Flash" }], model: "自动", effort: "中", targetEffort: "低" })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  try {
    expect((await d.ask("hi", { model: "deepseek-v4.1-flash", effort: "low" })).text).toBe("ok")
    expect(page.calls).toContain("Input.dispatchMouseEvent")
    expect(page.keys.filter((k) => k === "Escape").length).toBeGreaterThan(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("discover reads Doubao 2.40's model list through the trusted menu", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-models-"))
  const page = fakeTrustedPage({ rows: [{ label: "自动" }, { label: "DeepSeek V4.1 Flash", lines: ["0.65x"] }] })
  const d = new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1 })
  try {
    const table = await d.discover()
    expect(Object.keys(table)).toEqual(["auto", "deepseek-v4.1-flash"])
    expect(table["deepseek-v4.1-flash"].rate).toBe(0.65)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// plugins#2799 (AlanOpsLab): 710010702 系统错误 with a complete app query
// reports a Doubao server error with code & logId instead of falsely blaming
// a closed window; only an incomplete query keeps the window hint.
test("710010702 with complete query reports Doubao server error and logId, not closed window", async () => {
  const callComplete = async (p) => (p === DETAIL
    ? { status: 200, body: { code: 0, data: { tasks: [{ campaign_code: "daily_signin", daily_checkin: { checked_in_today: false, continuous_days: 4, reward: { reward_amount: 200 } } }] } } }
    : { status: 200, body: { code: 710010702, msg: "系统错误" }, logId: "20261220091908375B058D395F315421C4" })
  const r1 = await checkinOf(callComplete, { complete: true })
  expect(r1.outcome).toBe("failed")
  expect(r1.message).toContain("豆包服务端返回系统错误")
  expect(r1.message).toContain("710010702")
  expect(r1.message).toContain("20261220091908375B058D395F315421C4")
  expect(r1.message).not.toContain("窗口打开后重试")
  // days of it in this window alone (plugins#2935): the user's own app is the way
  expect(r1.message).toContain("请在你平时用的豆包客户端里登录同一账号签到")

  const r2 = await checkinOf(callComplete, { complete: false })
  expect(r2.outcome).toBe("failed")
  expect(r2.message).toContain("豆包没有认这次请求")
  expect(r2.message).toContain("710010702")
  expect(r2.message).toContain("窗口打开后重试")
})
