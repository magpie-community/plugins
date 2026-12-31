#!/usr/bin/env node
// A stand-in for ByteDance's `doubao`, for the tests. Written from what the
// text of its 2.41.1 package says about `doubao acp serve`, `model list
// --json` and `login --qr=png`; no model and no network behind it.
//
// FAKE_DOUBAO is a JSON file it reads on every start:
//   list      "ok" (default), "login" (not signed in), "native" (the same,
//             as its native part says it), "garbage", "hang", "service"
//             (its background service is gone)
//   models    what the list names, instead of MODELS below
//   acp       "ok", "login" (session/new answers -32000), "native" (exits
//             with auth_unavailable), "exit4", "deaf" (answers nothing),
//             "crash" (exits at the start with a stack)
//   permission  the session's own setting (ask_always by default); a CLI
//             with stuck: true doesn't let it be changed
//   login     what `doubao login` does: "ok", "refuse", "hang"
//   phone     how far the person with the phone is: "away", "scanned",
//             "confirmed". Without it both take a moment
//   child     true: acp serve starts a child of its own that never ends
//   stubborn  true: SIGTERM and the end of its input are ignored
//
// The prompt's last line that starts with "@ " says what the turn does (see
// turn below). Each start and message in goes to FAKE_DOUBAO_LOG, one JSON a line.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const conf = JSON.parse(fs.readFileSync(process.env.FAKE_DOUBAO, "utf8"))
const log = (o) => fs.appendFileSync(process.env.FAKE_DOUBAO_LOG, JSON.stringify(o) + "\n")
const args = process.argv.slice(2)
log({ start: args, pid: process.pid, cwd: process.cwd(), files: fs.readdirSync(process.cwd()), env: Object.keys(process.env).filter((k) => /^(MAGPIE_|DOUBAO_)|PROXY$/i.test(k)) })

const EFFORTS = ["low", "medium", "high", "max"]
const MODELS = [
  { id: "item-auto", name: "Auto", is_default: true, efforts: EFFORTS, default_effort: "medium" },
  { id: "item-pro", name: "豆包 2.1 Pro", is_default: false, efforts: EFFORTS, default_effort: "high" },
  { id: "item-new", name: "豆包 3.0", is_default: false, efforts: ["low", "xhigh", "ultra"], default_effort: "low" },
]
const models = conf.models ?? MODELS
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n")
const forever = () => setInterval(() => {}, 1000)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Whatever goes wrong in a test, no fake stays for more than two minutes. A
// stubborn one stays for all of them, with nothing to do.
const longest = setTimeout(() => process.exit(9), 120_000)
if (!conf.stubborn) longest.unref()
if (conf.stubborn) for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => {})
else process.on("SIGTERM", () => { log({ term: process.pid }); process.exit(0) })

if (args[0] === "model") list()
else if (args[0] === "login") await login()
else if (args[0] === "acp") acp()
else process.exit(2)

function list() {
  const failed = (code, text) => {
    out({ type: "result", subtype: "error_during_execution", is_error: true, errors: [text], error: { code } })
    process.exitCode = code === "login_required" ? 4 : 1
  }
  switch (conf.list ?? "ok") {
    case "login": return failed("login_required", "Sign in to continue.")
    case "service": return failed("auth_unavailable", "与 Doubao 服务断开连接。")
    case "native": process.stderr.write("auth_unavailable: sign in first\n"); process.exitCode = 1; return
    case "garbage": process.stdout.write("{\"type\":\"result\",\"result\":{\"models\":"); return
    case "hang": return void forever()
  }
  out({ type: "result", subtype: "success", is_error: false, result: { type: "model_list", models } })
}

// phone waits until the test says the person got to step.
async function phone(step) {
  if (!conf.phone) return sleep(150)
  for (;;) {
    let at
    try { at = JSON.parse(fs.readFileSync(process.env.FAKE_DOUBAO, "utf8")).phone } catch {} // half written
    if (at === step || at === "confirmed") return
    await sleep(20)
  }
}

async function login() {
  const png = path.join(process.cwd(), "qr.png")
  const draw = (mark) => fs.writeFileSync(png, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(mark), Buffer.from([0, 0, 0, 0]), Buffer.from("IEND"), Buffer.from([0xae, 0x42, 0x60, 0x82])]))
  process.stderr.write("正在获取登录二维码...\n")
  draw("first")
  process.stdout.write(`QR_IMAGE=${png}\n`)
  process.stderr.write("请使用豆包移动端扫码并在手机上确认；...\n")
  if (conf.login === "hang") return void forever()
  await phone("scanned")
  if (conf.login === "refuse") {
    process.stderr.write("用户已在手机上拒绝登录，请重新运行 doubao login。\n")
    process.exit(1)
  }
  process.stderr.write("已扫描二维码，正在等待手机确认...\n")
  await phone("confirmed")
  fs.writeFileSync(process.env.FAKE_DOUBAO, JSON.stringify({ ...conf, list: "ok", acp: "ok" }))
  process.stderr.write("登录成功，账号已通过验证\n")
}

function acp() {
  if (conf.child) log({ child: spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" }).pid })
  if (conf.acp === "native" || conf.acp === "exit4" || conf.acp === "crash") {
    process.stderr.write(conf.acp === "native" ? "auth_unavailable: sign in first\n" : conf.acp === "crash" ? "first line\nboom\n  at start\n" : "")
    process.exit(conf.acp === "exit4" ? 4 : 1)
  }
  const PERMISSIONS = ["ask_always", "ask_risky", "always_allow"]
  const now = { _permissions: conf.permission ?? "ask_always", model: models[0].id, effort: models[0].default_effort }
  const options = () => [
    ...(conf.permission === "none" ? [] : [{ id: "_permissions", type: "select", currentValue: now._permissions, options: PERMISSIONS.map((value) => ({ value, name: value })) }]),
    { id: "model", type: "select", currentValue: now.model, options: models.map((m) => ({ value: m.id, name: m.name })) },
    { id: "effort", type: "select", currentValue: now.effort, options: (models.find((m) => m.id === now.model)?.efforts ?? []).map((value) => ({ value, name: value })) },
  ]
  const answer = (id, result) => out({ jsonrpc: "2.0", id, result })
  const failed = (id, code, message) => out({ jsonrpc: "2.0", id, error: { code, message } })
  const update = (u) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } })
  const say = (text, messageId = "m1", kind = "agent_message_chunk") => update({ sessionUpdate: kind, messageId, content: { type: "text", text } })
  const think = (text, messageId = "t1") => say(text, messageId, "agent_thought_chunk")
  let prompting = null
  let cancelled = () => {}
  const waiting = new Map()
  const ask = (toolCall, options) => new Promise((resolve) => {
    waiting.set("p1", resolve)
    out({ jsonrpc: "2.0", id: "p1", method: "session/request_permission", params: { sessionId: "s1", toolCall, options } })
  })

  async function turn(id, does) {
    const end = (stopReason) => { prompting = null; answer(id, { stopReason }) }
    const [verb, ...rest] = does.split(" ")
    const arg = rest.join(" ")
    switch (verb) {
      case "SAY": say(arg); return end("end_turn")
      case "THINK":
        think("先想"); think("一想"); say("答"); say("案"); think("再想", "t2"); say("。", "m2")
        return end("end_turn")
      case "REWRITE":
        think("错的"); say("草稿", "t1/1"); say("一", "t1/1"); say("定稿", "t1/2"); say("旧", "t1/1")
        return end("end_turn")
      case "SPLIT": {
        // each byte of the line on its own
        const line = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: arg } } } }) + "\n")
        for (const b of line) { process.stdout.write(Buffer.from([b])); await sleep(1) }
        return end("end_turn")
      }
      case "STREAM": say("一"); await sleep(400); say("二"); return end("end_turn")
      case "RUN": {
        say("我来运行")
        const got = await ask({ toolCallId: "c1", title: "rm -rf x", kind: "execute", status: "pending" }, [
          { optionId: "allow_once", kind: "allow_once", name: "Allow" }, { optionId: "allow_always", kind: "allow_always", name: "Always" },
          { optionId: "reject", kind: "reject_once", name: "Reject" }, { optionId: "reject_and_stop", kind: "reject_once", name: "Stop" }])
        log({ chosen: got })
        return end("cancelled")
      }
      case "TOOL": update({ sessionUpdate: "tool_call", status: "completed", ...JSON.parse(arg) }); say("做完了"); return end("end_turn")
      case "SEARCH":
        update({ sessionUpdate: "tool_call", toolCallId: "w1", title: "Searching for relevant information", kind: "other", status: "in_progress" })
        update({ sessionUpdate: "tool_call_update", toolCallId: "w1", title: "十条结果", kind: "other", status: "completed" })
        say("查到了"); return end("end_turn")
      case "HANG": if (arg) say(arg); await new Promise((resolve) => { cancelled = resolve }); return conf.stubborn ? undefined : end("cancelled")
      case "DIE": say("才说一半"); await sleep(30); process.stderr.write("one\ntwo\nservice lost\n"); process.exit(7); break
      case "FAIL": return failed(id, Number(rest[0]), rest.slice(1).join(" "))
      case "STOP": if (rest[1]) say(rest.slice(1).join(" ")); return end(rest[0])
    }
  }

  let rest = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("end", () => { if (!conf.stubborn) process.exit(0) })
  process.stdin.on("data", (chunk) => {
    const lines = (rest + chunk).split("\n")
    rest = lines.pop()
    for (const line of lines) handle(JSON.parse(line))
  })
  const handle = (m) => {
    log(m)
    if (conf.acp === "deaf") return
    if (!m.method) return waiting.get(m.id)?.(m.result ?? m.error)
    switch (m.method) {
      case "initialize": return m.params?.clientInfo?.name ? answer(m.id, { protocolVersion: 1, agentCapabilities: {} }) : failed(m.id, -32602, "clientInfo.name")
      case "session/new":
        if (conf.acp === "login") return failed(m.id, -32000, "Authentication required")
        return answer(m.id, { sessionId: "s1", modes: { currentModeId: conf.mode ?? "default" }, configOptions: options() })
      case "session/set_config_option":
        if (!(m.params.configId === "_permissions" && conf.stuck)) now[m.params.configId] = m.params.value
        if (m.params.configId === "model") now.effort = models.find((x) => x.id === now.model)?.default_effort
        return answer(m.id, { configOptions: options() })
      case "session/prompt":
        prompting = m.id
        return void turn(m.id, m.params.prompt[0].text.split("\n").filter((l) => l.startsWith("@ ")).at(-1)?.slice(2) ?? "SAY ?")
      case "session/cancel": return cancelled()
    }
    if (m.id !== undefined) failed(m.id, -32601, "Method not found")
  }
}
