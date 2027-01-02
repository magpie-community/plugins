// The Doubao CLI as a second way to Doubao (cli.mjs, cli-run.mjs, acp.mjs,
// cli-login.mjs). The CLI here is test/fake-doubao.mjs: ByteDance's own is
// never run.
import { afterEach, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { DoubaoCli, Reply, acts, readList, refusal, signedOut } from "./cli.mjs"
import { CLI_ACCOUNT, cliSignIn } from "./cli-login.mjs"
import { WORK, cliCandidates, cliEnv, cliSpawnSpec, findCli, sweep } from "./cli-run.mjs"
import { _internal as I } from "./index.mjs"
import { processAlive as alive } from "../../scripts/proc.mjs"

const HERE = import.meta.dir
const WINDOWS = process.platform === "win32"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await what()) return true
  return false
}

const rigs = []

// rig is a computer with the fake CLI on PATH: its folders, its log and a
// DoubaoCli on it.
function rig(conf = {}, { limits, installed = true, ...more } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dbcli-test-")))
  const at = (name) => path.join(root, name)
  for (const d of ["bin", "home", "tmp"]) fs.mkdirSync(at(d))
  const set = (c) => fs.writeFileSync(at("conf.json"), JSON.stringify(c))
  set(conf)
  fs.writeFileSync(at("log"), "")
  const fake = path.join(HERE, "test", "fake-doubao.mjs")
  const install = () =>
    WINDOWS
      ? fs.writeFileSync(at("bin/doubao.cmd"), `@"${process.execPath}" "${fake}" %*\r\n`)
      : fs.writeFileSync(at("bin/doubao"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 })
  if (installed) install()
  const { Path, PATH, DOUBAO_WORK_CLI, DOUBAO_WORK_HOME, ...own } = process.env
  // the proxies of the shell the tests run in aren't the test's
  const rest = Object.fromEntries(Object.entries(own).filter(([k]) => !/_proxy$/i.test(k)))
  const env = { ...rest, PATH: at("bin") + path.delimiter + (Path ?? PATH), FAKE_DOUBAO: at("conf.json"), FAKE_DOUBAO_LOG: at("log"), MAGPIE_SECRET: "x", HTTPS_PROXY: "http://127.0.0.1:9" }
  const find = () => { const f = WINDOWS ? at("bin/doubao.cmd") : at("bin/doubao"); return fs.existsSync(f) ? f : "" }
  const make = () => new DoubaoCli({ env, home: at("home"), find, dir: at("state"), tmp: at("tmp"), limits: { look: 0, list: 8000, start: 8000, cancel: 500, end: 500, ...limits }, ...more })
  const log = () => fs.readFileSync(at("log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
  const r = {
    root, at, set, install, make, log, env,
    cli: make(),
    over: new AbortController(), // the test's end
    starts: () => log().filter((l) => l.start).map((l) => l.start.join(" ")),
    sent: (method) => log().filter((l) => l.method === method).map((l) => l.params),
    pids: () => log().flatMap((l) => [l.start && l.pid, l.child]).filter(Boolean),
  }
  rigs.push(r)
  return r
}

// Whatever a test did, no process and no folder of a run is left after it,
// and the CLI was only ever started in these three ways.
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    r.over.abort()
    await r.cli.settled()
    expect(await until(() => !r.pids().some(alive))).toBe(true)
    expect(await until(() => fs.readdirSync(r.at("tmp")).length === 0)).toBe(true)
    for (const s of r.starts()) expect(["acp serve", "model list --json", "login --qr=png"]).toContain(s)
    fs.rmSync(r.root, { recursive: true, force: true })
  }
})

const thrown = async (p) => {
  try { await p } catch (e) { return e }
  throw new Error("it did not fail")
}

// ---- finding and starting it ----

test("the CLI is looked for on PATH, then where npm and others put it, then as the npm package unpacks it", () => {
  const none = () => []
  const mac = cliCandidates({ PATH: "/a/bin:rel/bin::/usr/local/bin" }, "/Users/u", "darwin", (d) => (d.endsWith("/versions/node") ? ["v9.0.0", "v22.1.0"] : []))
  expect(mac[0]).toBe("/a/bin/doubao")
  expect(mac[1]).toBe("/usr/local/bin/doubao")
  expect(mac.every((f) => f.startsWith("/"))).toBe(true)
  expect(mac.indexOf("/Users/u/.nvm/versions/node/v22.1.0/bin/doubao")).toBeLessThan(mac.indexOf("/Users/u/.nvm/versions/node/v9.0.0/bin/doubao"))
  for (const f of ["/opt/homebrew/bin/doubao", "/Users/u/.npm-global/bin/doubao", "/Users/u/.bun/bin/doubao"]) expect(mac).toContain(f)
  expect(mac.at(-1)).toBe("/Users/u/Library/Application Support/doubao_cli/app/current/doubao")
  expect(cliCandidates({}, "/home/u", "linux", none).at(-1)).toBe("/home/u/.local/share/doubao_cli/app/current/doubao")

  const env = { Path: "C:\\tools;\"C:\\with space\"", APPDATA: "C:\\Users\\u\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }
  const win = cliCandidates(env, "C:\\Users\\u", "win32", none)
  expect(win.slice(0, 4)).toEqual(["C:\\tools\\doubao.exe", "C:\\tools\\doubao.cmd", "C:\\tools\\doubao.bat", "C:\\with space\\doubao.exe"])
  expect(win).toContain("C:\\Users\\u\\AppData\\Roaming\\npm\\doubao.cmd")
  expect(win.at(-1)).toBe("C:\\Users\\u\\AppData\\Local\\doubao_cli\\app\\current\\doubao.exe")
})

test("on Windows the desktop app's Doubao.exe on PATH is not taken for the CLI", () => {
  const app = "C:\\Users\\u\\AppData\\Local\\Doubao\\Application"
  const work = "D:\\DoubaoWork\\Application\\app"
  const list = cliCandidates({ Path: `${app};${work};C:\\npm` }, "C:\\Users\\u", "win32", () => [])
  expect(list[0]).toBe("C:\\npm\\doubao.exe")
  expect(list.some((f) => /Application/.test(f))).toBe(false)
  expect(findCli({ Path: app }, "C:\\Users\\u", "win32", (f) => f.startsWith(app), () => [])).toBe("")
})

test("DOUBAO_WORK_CLI names the CLI, or turns it off", () => {
  const all = () => true
  const env = (v) => ({ PATH: "/a", DOUBAO_WORK_CLI: v })
  expect(findCli({ PATH: "/a" }, "/h", "linux", all)).toBe("/a/doubao")
  expect(findCli({ PATH: "/a" }, "/h", "linux", () => false)).toBe("")
  expect(findCli(env("/x/doubao"), "/h", "linux", all)).toBe("/x/doubao")
  expect(findCli(env("/x/doubao"), "/h", "linux", (f) => f === "/a/doubao")).toBe("")
  for (const v of ["off", "OFF", "0", "no", "false"]) expect(findCli(env(v), "/h", "linux", all)).toBe("")
})

test("the CLI is looked for again after ten seconds, not for every request", () => {
  let looked = 0
  const cli = new DoubaoCli({ find: () => (looked++, ""), dir: "/nowhere", limits: { look: 60_000 } })
  for (let i = 0; i < 5; i++) expect(cli.file).toBe("")
  expect(looked).toBe(1)
  cli.limits.look = 0
  expect([cli.file, looked]).toEqual(["", 2])
  expect(new DoubaoCli({ find: () => "" }).limits.look).toBe(10_000)
})

test("npm's doubao.cmd is started through cmd.exe, quoted; an .exe and Unix as they are", () => {
  const file = "C:\\Users\\A & B\\AppData\\Roaming\\npm\\doubao.cmd"
  const s = cliSpawnSpec(file, ["login", "--qr=png", "a \"b\" %PATH%"], "win32", { ComSpec: "C:\\W\\cmd.exe" })
  expect(s.file).toBe("C:\\W\\cmd.exe")
  expect(s.args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"])
  expect(s.args[4]).toBe('"C:\\Users\\A^ ^&^ B\\AppData\\Roaming\\npm\\doubao.cmd ^"login^" ^"--qr=png^" ^"a^ \\^"b\\^"^ ^%PATH^%^""')
  expect(s.options).toMatchObject({ windowsVerbatimArguments: true, windowsHide: true })
  expect(cliSpawnSpec("C:\\x\\doubao.exe", ["acp", "serve"], "win32", {})).toEqual({ file: "C:\\x\\doubao.exe", args: ["acp", "serve"], options: {} })
  expect(cliSpawnSpec("/a/doubao", ["acp"], "darwin", {})).toEqual({ file: "/a/doubao", args: ["acp"], options: {} })
  expect(() => cliSpawnSpec("C:\\x\ny.cmd", [], "win32", {})).toThrow()
})

test("a run gets the host's environment and proxy, without magpie's own settings", () => {
  const env = cliEnv({ PATH: "/usr/bin", HTTPS_PROXY: "http://p", MAGPIE_TOKEN: "t", DOUBAO_CLI_ACP_LOGIN: "x", LANG: "C" }, "/n/v22/bin/doubao", "linux")
  expect(env).toEqual({ PATH: "/n/v22/bin:/usr/bin", HTTPS_PROXY: "http://p", LANG: "C", DOUBAO_CLI_NO_UPDATE_CHECK: "1" })
  expect(cliEnv({ Path: "C:\\N\\;C:\\W" }, "c:\\n\\doubao.cmd", "win32").Path).toBe("C:\\N\\;C:\\W")
})

test("a folder a killed host left is deleted after an hour, nobody else's ever", async () => {
  const r = rig()
  const old = new Date(Date.now() - 2 * 3_600_000)
  const names = { [WORK + "abc123"]: false, [WORK + "new456"]: true, [WORK + "somebody-elses"]: true, "other-abc123": true }
  for (const n of Object.keys(names)) {
    fs.mkdirSync(path.join(r.at("home"), n))
    if (!n.includes("new")) fs.utimesSync(path.join(r.at("home"), n), old, old)
  }
  await sweep(r.at("home"))
  for (const [n, stays] of Object.entries(names)) expect([n, fs.existsSync(path.join(r.at("home"), n))]).toEqual([n, stays])
})

// ---- its models ----

const LIST = (models) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: { type: "model_list", models } })

test("the model list is read with its efforts and its default", () => {
  const { table } = readList({ stdout: "a notice\n" + LIST([{ id: "k1", name: "Auto", is_default: true, efforts: ["low", "max"], default_effort: "low" }, { id: "k2", name: "豆包 2.1 Pro", efforts: ["high", "ultra"] }, { name: "no id" }]) + "\n" })
  // one the desktop app has too is named as it is there
  expect(table).toEqual({ auto: { label: "自动", name: "自动", key: "k1", efforts: ["低", "最高"], effort: "低", default: true }, "doubao-2.1-pro": { label: "豆包 2.1 Pro", name: "豆包 2.1 Pro", key: "k2", efforts: ["高"] } })
})

test("not signed in is told from a list that can't be read", () => {
  const failed = (code, text) => JSON.stringify({ type: "result", is_error: true, errors: [text], error: { code } })
  expect(readList({ stdout: failed("login_required", "Sign in") })).toEqual({ out: true })
  expect(readList({ stderr: "auth_unavailable: sign in first" })).toEqual({ out: true })
  expect(readList({ code: 4 })).toEqual({ out: true })
  // its background service gone, or the key store shut, says nothing about the account
  expect(readList({ stdout: failed("auth_unavailable", "与 Doubao 服务断开连接。") }).error).toContain("断开连接")
  expect(signedOut("auth_unavailable", "secure storage is locked")).toBe(false)
  for (const stdout of ["", "{", "null", LIST([]), LIST("x"), "Segmentation fault"]) expect(readList({ stdout })).toEqual({ error: expect.any(String) })
})

test("a list that can't be read leaves the last good one", async () => {
  const r = rig()
  expect(await r.cli.refresh()).toBe(true)
  const good = r.cli.table()
  expect(Object.keys(good)).toEqual(["auto", "doubao-2.1-pro", "doubao-3.0"])
  for (const list of ["garbage", "service"]) {
    r.set({ list })
    expect(await r.cli.refresh()).toBe(null)
    expect([r.cli.table(), r.cli.state().out]).toEqual([good, false])
  }
  // and the next start has it without asking
  const next = r.make()
  expect([next.table(), next.state().out]).toEqual([good, false])
  // a cache cut short is no list, and no crash
  fs.writeFileSync(r.at("state/models.json"), '{"v":1,"models":{')
  expect(r.make().table()).toBe(null)
})

test("a list that never comes ends in its time", async () => {
  const r = rig({ list: "hang" }, { limits: { list: 300 } })
  expect(await r.cli.refresh()).toBe(null)
  expect((await r.cli.run(["model", "list", "--json"], 300)).error).toContain("没有回应")
})

test("signed out is kept, and signed in again found", async () => {
  const r = rig()
  await r.cli.refresh()
  r.set({ list: "login" })
  expect(await r.cli.refresh()).toBe(false)
  expect([r.cli.state().out, r.make().state().out]).toEqual([true, true])
  r.set({ list: "native" })
  expect(await r.make().refresh()).toBe(false)
  r.set({})
  expect(await r.cli.refresh()).toBe(true)
  expect([r.cli.state().out, r.make().state().out]).toEqual([false, false])
})

test("callers at once share one run of the list, and one that gives up ends only its own wait", async () => {
  const r = rig()
  const stop = new AbortController()
  const a = r.cli.refresh({ signal: stop.signal })
  const b = r.cli.refresh()
  stop.abort()
  expect((await thrown(a)).name).toBe("AbortError")
  expect(await b).toBe(true)
  expect(r.starts()).toEqual(["model list --json"])
})

test("a model is found by its id, the CLI's own id for it or its name", async () => {
  const r = rig()
  for (const name of ["doubao-2.1-pro", "item-pro", "豆包 2.1 Pro"]) expect((await r.cli.model(name)).key).toBe("item-pro")
  expect(r.starts()).toEqual(["model list --json"])
  // one that isn't on the list is looked for on a new one
  r.set({ models: [{ id: "x", name: "X" }, { id: "y", name: "Y", is_default: true }] })
  r.cli.askedAt = 0
  expect((await r.cli.model("x")).key).toBe("x")
  expect(await thrown(r.cli.model("z"))).toMatchObject({ code: "model_not_found", status: 404 })
  expect(r.starts().length).toBe(2)
  // no auto on it: the one the CLI uses by default
  expect((await r.cli.model("auto")).key).toBe("y")
  // the list is read again when it is old, once a minute at most
  r.cli.askedAt = 0
  await r.cli.ensure()
  expect(r.starts().length).toBe(2)
  r.cli.fresh = -1
  for (let i = 0; i < 3; i++) await r.cli.ensure()
  expect(r.starts().length).toBe(3)
})

// ---- a turn ----

const CLIENT_CAPS = { fs: { readTextFile: false, writeTextFile: false }, terminal: false }

test("a prompt is one new session: no files, no terminal, an empty folder; text and thinking apart", async () => {
  const r = rig()
  const got = await r.cli.ask("hello\n@ THINK")
  expect(got).toEqual({ text: "答案。", reasoning: "先想一想再想" })
  await r.cli.settled()
  const [start] = r.log()
  expect(start.start).toEqual(["acp", "serve"])
  expect(start.files).toEqual([])
  expect(path.basename(start.cwd).startsWith(WORK)).toBe(true)
  expect(start.env.sort()).toEqual(["DOUBAO_CLI_NO_UPDATE_CHECK", "HTTPS_PROXY"])
  expect(r.sent("initialize")[0].clientCapabilities).toEqual(CLIENT_CAPS)
  expect(JSON.stringify(r.sent("initialize")[0])).not.toMatch(/magpie/i)
  const [made] = r.sent("session/new")
  expect(made.mcpServers).toEqual([])
  expect(fs.existsSync(made.cwd)).toBe(false)
  expect(r.sent("session/prompt")[0].prompt).toEqual([{ type: "text", text: "hello\n@ THINK" }])
  expect(made.cwd).not.toMatch(/magpie/i)
})

test("the reply is told as it grows", async () => {
  const r = rig()
  const seen = []
  const p = r.cli.ask("@ STREAM", { onUpdate: (u) => seen.push(u.text) })
  expect(await until(() => seen.length > 0)).toBe(true)
  expect(seen).toEqual(["一"])
  expect(await p).toEqual({ text: "一二", reasoning: "" })
})

test("a block the CLI writes again takes the first one's place", async () => {
  const r = rig()
  expect(await r.cli.ask("@ REWRITE")).toEqual({ text: "定稿", reasoning: "" })
  const reply = new Reply()
  const chunk = (text, messageId) => ({ messageId, content: { type: "text", text } })
  reply.take("text", chunk("a"))
  reply.take("thinking", chunk("t"))
  reply.take("text", chunk("b"))
  expect(reply.take("text", { content: { type: "image" } })).toBe(false)
  expect(reply.read()).toEqual({ text: "ab", reasoning: "t" })
})

test("a character split over chunks is put together", async () => {
  const r = rig()
  expect((await r.cli.ask("@ SPLIT 你好🙂é")).text).toBe("你好🙂é")
})

test("the session is put on the model and the effort asked for", async () => {
  const r = rig()
  await r.cli.refresh()
  const t = r.cli.table()
  const sets = () => r.sent("session/set_config_option").map((p) => [p.configId, p.value])
  await r.cli.ask("@ SAY ok", { model: t["doubao-3.0"], effort: "high" })
  expect(sets()).toEqual([["model", "item-new"], ["effort", "xhigh"]])
  // nothing asked: the model's own default, which it is on
  await r.cli.ask("@ SAY ok", { model: t["doubao-2.1-pro"] })
  expect(sets().slice(2)).toEqual([["model", "item-pro"]])
  // no list was read: matched by name
  await r.cli.ask("@ SAY ok", { model: { label: "豆包 2.1 Pro" }, effort: "none" })
  expect(sets().slice(3)).toEqual([["model", "item-pro"], ["effort", "low"]])
  const e = await thrown(r.cli.ask("@ SAY ok", { model: { label: "豆包 8", key: "gone" } }))
  expect(e).toMatchObject({ code: "model_not_found", status: 404 })
  expect(r.sent("session/prompt").length).toBe(3)
})

test("prompts go one at a time, and one given up while it waits never starts", async () => {
  const r = rig()
  const stop = new AbortController()
  const a = r.cli.ask("@ STREAM")
  const b = r.cli.ask("@ SAY b", { signal: stop.signal })
  const c = r.cli.ask("@ SAY c")
  stop.abort()
  expect((await thrown(b)).name).toBe("AbortError")
  expect([(await a).text, (await c).text]).toEqual(["一二", "c"])
  expect(r.starts()).toEqual(["acp serve", "acp serve"])
  const at = r.log()
  expect(at.findIndex((l) => l.start && l.pid !== at[0].pid)).toBeGreaterThan(at.findIndex((l) => l.method === "session/prompt"))
})

// ---- it only writes ----

test("a permission is refused and the request reported", async () => {
  const r = rig()
  const e = await thrown(r.cli.ask("@ RUN"))
  expect(e).toMatchObject({ code: "doubao_acted", status: 502 })
  expect(e.message).toContain("自己动手（运行命令）")
  await r.cli.settled()
  expect(r.log().find((l) => l.chosen)).toEqual({ chosen: { outcome: { outcome: "selected", optionId: "reject_and_stop" } } })
  expect(refusal([{ optionId: "a", kind: "allow_always" }, { optionId: "n", kind: "reject_once" }])).toEqual({ outcome: { outcome: "selected", optionId: "n" } })
  for (const o of [undefined, [], [{ optionId: "a", kind: "allow_once" }]]) expect(refusal(o)).toEqual({ outcome: { outcome: "cancelled" } })
})

test("an act it doesn't ask about fails the request; searching the web doesn't", async () => {
  const r = rig()
  for (const [tool, what] of [[{ kind: "edit", title: "a.txt" }, "修改本地文件"], [{ kind: "execute", title: "ls" }, "运行命令"], [{ kind: "read", title: "x" }, "读取本地文件"], [{ kind: "other", title: "mcp.do", rawInput: {} }, "调用工具"]]) {
    const e = await thrown(r.cli.ask("@ TOOL " + JSON.stringify({ toolCallId: "c", ...tool })))
    expect([e.code, e.message.includes(`（${what}）`)]).toEqual(["doubao_acted", true])
  }
  expect((await r.cli.ask("@ SEARCH")).text).toBe("查到了")
  expect(acts({ kind: "fetch", title: "https://x" })).toBe(false)
  expect(acts({ kind: "search", title: "grep", locations: [{ path: "/a" }] })).toBe(true)
  expect(acts({ title: "Something" })).toBe(true)
})

test("a CLI set to act without asking is put back to asking for the session, or gets no prompt", async () => {
  const r = rig({ permission: "always_allow" })
  expect((await r.cli.ask("@ SAY ok")).text).toBe("ok")
  expect(r.sent("session/set_config_option")).toEqual([{ sessionId: "s1", configId: "_permissions", value: "ask_always" }])
  for (const conf of [{ permission: "always_allow", stuck: true }, { permission: "none", mode: "bypass_permissions" }]) {
    r.set(conf)
    expect((await thrown(r.cli.ask("@ SAY ok"))).message).toContain("没有发送")
  }
  r.set({ permission: "none" })
  expect((await r.cli.ask("@ SAY ok")).text).toBe("ok")
  expect(r.sent("session/prompt").length).toBe(2)
})

// ---- its end ----

test("a cancelled request cancels the turn and ends the process", async () => {
  const r = rig()
  const stop = new AbortController()
  const seen = []
  const p = r.cli.ask("@ HANG 开始", { signal: stop.signal, onUpdate: (u) => seen.push(u.text) })
  expect(await until(() => seen.length)).toBe(true)
  stop.abort()
  expect((await thrown(p)).name).toBe("AbortError")
  await r.cli.settled()
  expect(r.sent("session/cancel")).toEqual([{ sessionId: "s1" }])
  expect(r.pids().some(alive)).toBe(false)
})

test("one that won't end is killed with what it started", async () => {
  const r = rig({ stubborn: true, child: true })
  const stop = new AbortController()
  const p = r.cli.ask("@ HANG 开始", { signal: stop.signal, onUpdate: () => stop.abort() })
  expect((await thrown(p)).name).toBe("AbortError")
  const pids = r.pids()
  expect(pids.length).toBe(2)
  await r.cli.settled()
  expect(await until(() => !pids.some(alive), 3000)).toBe(true)
})

test("a CLI that dies says so with its last lines", async () => {
  const r = rig()
  const seen = []
  const e = await thrown(r.cli.ask("@ DIE", { onUpdate: (u) => seen.push(u.text) }))
  expect(e).toMatchObject({ code: "doubao_failed", status: 502, message: "豆包 CLI 退出了（7）：one / two / service lost" })
  expect(seen).toEqual(["才说一半"])
  r.set({ acp: "crash" })
  expect(await thrown(r.cli.ask("@ SAY x"))).toMatchObject({ code: "doubao_failed", message: "豆包 CLI 退出了（1）：first line / boom / at start" })
})

test("nothing waits without an end", async () => {
  const r = rig({ acp: "deaf" }, { limits: { start: 400, first: 400, idle: 400, total: 1500 } })
  expect(await thrown(r.cli.ask("@ SAY x"))).toMatchObject({ code: "doubao_timeout", status: 504 })
  r.cli.limits.start = 8000
  r.set({})
  expect(await thrown(r.cli.ask("@ HANG"))).toMatchObject({ code: "doubao_timeout", status: 504, message: "豆包两分钟没有回复。" })
  expect((await thrown(r.cli.ask("@ HANG 一"))).message).toBe("豆包的回复停了三分钟。")
  Object.assign(r.cli.limits, { first: 8000, idle: 8000, total: 400 })
  expect((await thrown(r.cli.ask("@ HANG 一"))).message).toBe("豆包的回复超过了 15 分钟。")
})

test("no process outlives the host", async () => {
  const r = rig({ stubborn: true, child: true })
  const host = `
    import { DoubaoCli } from ${JSON.stringify(path.join(HERE, "cli.mjs"))}
    const cli = new DoubaoCli({ find: () => process.env.FAKE_FILE, dir: process.env.FAKE_STATE, tmp: process.env.FAKE_TMP })
    cli.ask("@ HANG on", { onUpdate: () => process.exit(0) }).catch(() => {})
    setInterval(() => {}, 1000)`
  fs.writeFileSync(r.at("host.mjs"), host)
  const child = spawn(process.execPath, [r.at("host.mjs")], { env: { ...r.env, FAKE_FILE: r.cli.file, FAKE_STATE: r.at("state"), FAKE_TMP: r.at("tmp") }, stdio: "ignore" })
  expect(await new Promise((resolve) => child.once("exit", resolve))).toBe(0)
  expect(r.pids().length).toBe(2)
  expect(await until(() => !r.pids().some(alive), 3000)).toBe(true)
  expect(fs.readdirSync(r.at("tmp"))).toEqual([])
})

// ---- what it says ----

test("a refusal is said as Doubao says it", async () => {
  const r = rig()
  expect(await thrown(r.cli.ask("@ FAIL -32603 内容不符合规范，请修改后再试"))).toMatchObject({ code: "doubao_failed", status: 502, message: "豆包 CLI：内容不符合规范，请修改后再试" })
  expect(await thrown(r.cli.ask("@ FAIL -32603 请先完成人机验证"))).toMatchObject({ message: "豆包 CLI：请先完成人机验证" })
  expect((await r.cli.ask("@ STOP refusal 这个我不能回答")).text).toBe("这个我不能回答")
  expect(await thrown(r.cli.ask("@ STOP refusal"))).toMatchObject({ code: "doubao_refused", status: 400 })
  expect(await thrown(r.cli.ask("@ STOP end_turn"))).toMatchObject({ code: "doubao_failed", status: 502 })
  expect(await thrown(r.cli.ask("@ STOP cancelled 半句"))).toMatchObject({ code: "doubao_failed" })
  // asked once each: nothing is tried again
  expect(r.sent("session/prompt").length).toBe(6)
})

test("a CLI that isn't signed in asks for a new sign-in, however it says so", async () => {
  for (const acp of ["login", "native", "exit4"]) {
    const r = rig()
    await r.cli.refresh()
    r.set({ acp })
    expect(await thrown(r.cli.ask("@ SAY x"))).toMatchObject({ code: "doubao_signed_out", signIn: "expired" })
    expect(r.cli.state().out).toBe(true)
    expect(r.sent("session/prompt")).toEqual([])
  }
  const r = rig()
  expect(await thrown(r.cli.ask("@ FAIL -32000 Your session has expired."))).toMatchObject({ code: "doubao_signed_out", signIn: "expired" })
})

// ---- the plugin ----

const BINARY = "/Applications/Fake.app/x"
const APP = "doubao-desktop"
const APP_LIST = { auto: { label: "自动", name: "自动", key: "item-auto" }, "doubao-2.1-pro": { label: "豆包 2.1 Pro", name: "豆包 2.1 Pro", key: "item-pro" }, "app-only": { label: "App Only", name: "App Only", key: "item-app" } }

// plugin is the plugin on a rig, with the desktop app there or not. asked
// holds what the app was asked.
function plugin(r, { app = true, cli = r?.cli } = {}) {
  const asked = []
  const opened = []
  const doubao = {
    app: { binary: BINARY }, tableAt: app ? 1 : 0, modelList: () => APP_LIST, ensureList: async () => {},
    known: async (m) => (opened.push(m), null),
    ask: async (prompt, { signal, onUpdate, ...o }) => (asked.push({ prompt, ...o }), { text: "from the app", reasoning: "" }),
    quota: async () => ({ error: "x" }), checkin: async () => ({ outcome: "done" }), draw: async () => ({ images: ["data:,"] }),
  }
  const p = I.createPlugin({ doubao, cli, exists: (f) => f === BINARY && app })
  const send = async (content, { access = APP, route = "chat/completions", ...body } = {}) => {
    const { fetch } = await p.auth.loader(async () => ({ type: "oauth", access }), {})
    const res = await fetch(`${I.BASE}/${route}`, { method: "POST", signal: body.signal, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content }], ...body, signal: undefined }) })
    const text = await res.text()
    if (body.stream) return { status: res.status, text }
    const d = JSON.parse(text)
    return { status: res.status, says: d.choices?.[0]?.message?.content, message: d.choices?.[0]?.message, error: d.error, d }
  }
  return { p, asked, opened, send, doubao }
}

// used is everything an account of the app's is used for, and what came of it.
async function used({ p, send, asked, opened }) {
  const got = []
  const auth = { access: APP }
  const chat = [["@ SAY hi", { reasoning_effort: "high" }], ["hi", { stream: true }], ["hi", { model: "app-only" }], ["hi", { model: "doubao-3.0" }], ["hi", { model: "nothing" }], ["", { route: "images/generations", model: "seedream", prompt: "a cat" }]]
  for (const [content, body] of chat) {
    const { status, says, error, text, d } = await send(content, body)
    got.push({ status, says, error, streamed: text?.match(/"content":"[^"]+"/g), drawn: d?.data })
  }
  const cfg = {}
  await p.config(cfg)
  const lists = [await p.provider.models(), await p.provider.models({}, {}), await p.provider.models({}, { auth }), await p.provider.models({}, { auth, refresh: true })]
  return { got, cfg, lists, usage: await p.auth.usage(async () => auth), checkin: await p.auth.checkin(async () => auth), asked, opened }
}

test("an account of the app's goes through the app only, and no CLI beside it is ever started", async () => {
  const was = plugin(null, { cli: null })
  const all = await used(was)
  expect(all.got.map((g) => g.status)).toEqual([200, 200, 200, 404, 404, 200])
  expect(all.asked.map((a) => a.model)).toEqual(["auto", "auto", "app-only"])
  for (const list of all.lists) expect(Object.keys(list)).toEqual([...Object.keys(APP_LIST), "seedream"])
  // no CLI, one that is signed in, one whose list was read before, and one
  // that is signed out
  for (const [conf, installed, read] of [[{}, false], [{}, true], [{}, true, true], [{ list: "login" }, true, true]]) {
    const r = rig(conf, { installed })
    if (read) await r.cli.refresh()
    fs.writeFileSync(r.at("log"), "")
    const kept = fs.existsSync(r.at("state"))
    const x = plugin(r, { cli: r.make() })
    expect(await used(x)).toEqual(all)
    const [first, ...more] = x.p.auth.methods
    const said = [(await was.p.auth.methods[0].authorize()).instructions, (await first.authorize()).instructions]
    expect([first.label, ...more.map((m) => m.label)]).toEqual(["在豆包窗口中登录", ...(installed ? ["用豆包 CLI 扫码登录"] : [])])
    expect(said[1]).toBe(said[0] + (installed ? "也可以不用窗口，改选“用豆包 CLI 扫码登录”。" : ""))
    await sleep(100)
    expect(r.log()).toEqual([])
    expect(fs.existsSync(r.at("state"))).toBe(kept)
  }
})

const CLI = { access: CLI_ACCOUNT }

test("an account of the CLI's goes through the CLI only", async () => {
  const r = rig()
  const x = plugin(r)
  const list = await x.p.provider.models({}, { auth: CLI })
  expect(Object.entries(list).map(([id, m]) => [id, m.name])).toEqual([["auto", "自动"], ["doubao-2.1-pro", "豆包 2.1 Pro"], ["doubao-3.0", "豆包 3.0"]])
  expect(Object.keys(list["doubao-3.0"].variants)).toEqual(["low", "xhigh"])
  const got = await x.send("@ THINK", CLI)
  expect(got.says).toBe("答案。")
  expect(got.message.reasoning_content).toBe("先想一想再想")
  expect((await x.send("@ SAY pro", { ...CLI, model: "doubao-work/doubao-2.1-pro", reasoning_effort: "low" })).says).toBe("pro")
  expect(r.sent("session/set_config_option").slice(-2).map((o) => o.value)).toEqual(["item-pro", "low"])
  const none = await x.send("hi", { ...CLI, model: "app-only" })
  expect([none.status, none.error.type]).toEqual([404, "model_not_found"])
  expect((await x.send("", { ...CLI, route: "images/generations", model: "seedream", prompt: "a cat" })).status).toBe(400)
  expect(await x.p.auth.usage(async () => CLI)).toMatchObject({ windows: [], signIn: "kept", error: expect.stringContaining("豆包 CLI") })
  expect((await x.p.auth.checkin(async () => CLI)).outcome).toBe("ineligible")
  expect([x.asked, x.opened]).toEqual([[], []])
  // the app's account beside it, at the same time
  const both = await Promise.all([x.send("@ SAY hi", CLI), x.send("@ SAY hi")])
  expect(both.map((b) => b.says)).toEqual(["hi", "from the app"])
  expect(x.asked.length).toBe(1)
})

test("what fails on the CLI is said, asked once and never asked of the app", async () => {
  const r = rig()
  const x = plugin(r)
  for (const [does, code] of [["@ DIE", "doubao_failed"], ["@ RUN", "doubao_acted"], ["@ FAIL -32603 内容不符合规范", "doubao_failed"]])
    expect(await x.send(does, CLI)).toMatchObject({ status: 502, error: { type: code } })
  const stop = new AbortController()
  const p = x.send("@ HANG", { ...CLI, signal: stop.signal })
  expect(await until(() => r.sent("session/prompt").length === 4)).toBe(true)
  stop.abort()
  expect((await thrown(p)).name).toBe("AbortError")
  // before the prompt was sent
  r.set({ acp: "crash" })
  expect(await x.send("hi", CLI)).toMatchObject({ status: 502, error: { type: "doubao_failed" } })
  r.set({ acp: "login" })
  expect(await thrown(x.send("hi", CLI))).toMatchObject({ code: "doubao_signed_out", signIn: "expired" })
  expect(r.sent("session/prompt").length).toBe(4)
  // uninstalled: said so, the last list stays, and only the window is offered
  fs.rmSync(r.cli.file)
  const gone = await x.send("hi", CLI)
  expect(gone).toMatchObject({ status: 503, error: { type: "cli_missing" } })
  expect(gone.error.message).toContain("没有找到豆包 CLI")
  expect(Object.keys(await x.p.provider.models({}, { auth: CLI, refresh: true }))).toEqual(["auto", "doubao-2.1-pro", "doubao-3.0"])
  expect(x.p.auth.methods.map((m) => m.label)).toEqual(["在豆包窗口中登录"])
  expect(x.asked).toEqual([])
})

test("tools go through the CLI as they go through the app: as text", async () => {
  const r = rig()
  const x = plugin(r)
  const tools = [{ type: "function", function: { name: "Read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const say = '@ SAY <tool_call>{"name":"Read","arguments":{"path":"a"}}</tool_call>'
  const got = await x.send(say, { ...CLI, tools })
  expect(got.message.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([["Read", { path: "a" }]])
  await x.send(say, { tools })
  expect(r.sent("session/prompt")[0].prompt[0].text).toBe(x.asked[0].prompt)
  const streamed = await x.send("@ STREAM", { ...CLI, stream: true })
  expect(streamed.text.match(/"content":"[^"]+"/g)).toEqual(['"content":"一"', '"content":"二"'])
})

test("a CLI that isn't signed in asks its account to sign in again; with no app, only its sign-in is offered", async () => {
  const r = rig({ list: "login" })
  const x = plugin(r, { app: false })
  for (let i = 0; i < 3; i++) expect(await thrown(x.send("hi", CLI))).toMatchObject({ code: "doubao_signed_out", signIn: "expired" })
  expect(r.starts()).toEqual(["model list --json"])
  expect(x.asked).toEqual([])
  expect(x.p.auth.methods.map((m) => m.label)).toEqual(["用豆包 CLI 扫码登录"])
  // no list was ever read: the built-in one, said to be no reading of it
  const list = await x.p.provider.models({}, { auth: CLI })
  expect([Object.keys(list), list[Symbol.for("magpie.fellBack")]]).toEqual([["auto", "doubao-2.1-lite", "doubao-2.1-pro"], true])
  // a list that can't be read is no sign-out: the CLI is asked all the same
  const s = rig({ list: "garbage" })
  const y = plugin(s, { app: false })
  expect((await y.send("@ SAY ok", { ...CLI, model: "doubao-2.1-pro" })).says).toBe("ok")
})

test("on Linux the missing app's text names the CLI", async () => {
  const r = rig({}, { installed: false })
  const p = I.createPlugin({ doubao: { app: { binary: "" } }, cli: r.cli, pick: () => ({ app: { name: "豆包工作" }, binary: "" }) })
  const { error } = await (await p.auth.methods[0].authorize()).callback()
  expect(error).toContain("没有 Linux 版")
  expect(error).toContain("豆包 CLI")
})

// ---- signing it in ----

const get = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      const parts = []
      res.on("data", (c) => parts.push(c))
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    }).on("error", reject)
  })

test("the sign-in shows the CLI's QR code on a page and ends when the CLI is signed in", async () => {
  const r = rig({ list: "login", phone: "away" })
  const a = await cliSignIn(r.cli, { linger: 300, signal: r.over.signal })
  expect(a.method).toBe("auto")
  const url = new URL(a.url)
  expect(url.hostname).toBe("127.0.0.1")
  const page = await get(a.url)
  expect(page.status).toBe(200)
  expect(page.headers["content-security-policy"]).toContain("default-src 'none'")
  const state = async () => JSON.parse((await get(a.url + "state")).body)
  expect(await until(async () => (await state()).code === 1)).toBe(true)
  expect((await state()).step).toBe("scan")
  const png = await get(a.url + "code.png?1")
  expect([png.headers["content-type"], png.body.includes("first")]).toEqual(["image/png", true])
  // only at its own address, only under its own name
  expect((await get(url.origin + "/")).status).toBe(404)
  expect((await get(a.url, { host: "evil.example" })).status).toBe(404)
  r.set({ list: "login", phone: "scanned" })
  expect(await until(async () => (await state()).step === "scanned")).toBe(true)
  r.set({ list: "login", phone: "confirmed" })
  const got = await a.callback(undefined, {})
  expect(got).toMatchObject({ type: "success", access: CLI_ACCOUNT, name: "豆包 CLI" })
  expect(JSON.stringify(got)).not.toContain("token")
  expect(r.cli.state()).toMatchObject({ out: false, models: { auto: {} } })
  expect(await until(() => get(a.url).then(() => false, () => true))).toBe(true)
  // the next one finds it signed in
  const b = await cliSignIn(r.cli)
  expect([b.url, (await b.callback()).type]).toEqual(["", "success"])
})

test("a sign-in that fails, is given up or takes too long ends, and so does its process", async () => {
  const r = rig({ list: "login", login: "refuse" })
  const no = await cliSignIn(r.cli, { linger: 0 })
  expect(await no.callback()).toMatchObject({ type: "failed", error: expect.stringContaining("用户已在手机上拒绝登录") })

  r.set({ list: "login", login: "hang" })
  const late = await cliSignIn(r.cli, { limit: 300, linger: 0 })
  expect((await late.callback()).error).toContain("没有扫码")

  for (const give of ["flow", "callback", "cancel"]) {
    const stop = new AbortController()
    const a = await cliSignIn(r.cli, { linger: 0, signal: give === "flow" ? stop.signal : undefined })
    const got = a.callback(undefined, { signal: give === "callback" ? stop.signal : undefined })
    const pid = () => r.log().filter((l) => l.start?.[0] === "login").at(-1)?.pid
    expect(await until(() => pid() && alive(pid()))).toBe(true)
    give === "cancel" ? a.cancel() : stop.abort()
    expect(await got).toEqual({ type: "failed", error: "登录已取消。" })
    expect(alive(pid())).toBe(false)
  }
})

test("a sign-in without the CLI says what is missing", async () => {
  const r = rig({}, { installed: false })
  expect((await (await cliSignIn(r.cli)).callback()).error).toContain("没有找到豆包 CLI")
})
