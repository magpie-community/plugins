// The second way to Doubao: ByteDance's own command line, `doubao`, driven
// over the Agent Client Protocol (`doubao acp serve`). It serves the
// accounts signed in through it; doubao.mjs's desktop app serves its own.
//
// Like the app, the CLI is an agent whose loop runs in ByteDance's cloud,
// so it is asked the same way: one prompt a request (prompt.mjs), text
// back. It can run commands and change files on this computer, which a
// model must not do, so it gets no file or terminal access from us, an
// empty folder to work in, and every permission it asks for is refused.
//
// Written from the text of the 2.41.1 package. It was never run against the
// real CLI: what the text doesn't show is marked "assumed".
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { AcpConnection, AcpError, lastLines } from "./acp.mjs"
import { dropDir, endCli, findCli, pause, startCli, sweep, workDir } from "./cli-run.mjs"
import { DoubaoError, EFFORTS, MODELS, actedError, dataDir, effortFor, effortOf, idFor, lookup, spentError, spentNotice, tableFrom } from "./doubao.mjs"

// The name the CLI is told is talking to it (it wants one). It goes on to
// ByteDance as the source of the conversation.
const CLIENT = { name: "opencode-doubao-work", version: "1" }

// how long each step may take, in ms. first, idle and total are the desktop
// app's bounds on a reply.
const LIMITS = {
  look: 10_000, // before the CLI is looked for again
  list: 20_000, // model list
  start: 30_000, // each step before the prompt is sent
  first: 120_000,
  idle: 180_000,
  total: 900_000,
  cancel: 2000, // a cancelled turn to end by itself
  end: 2000, // the process to end by itself
}

// A signed-out or unreadable CLI is asked again after this long, in ms.
const AGAIN = 15_000

const CACHE = 1
const OUTPUT_MAX = 4 * 1024 * 1024

export const MISSING = "没有找到豆包 CLI（doubao 命令）。请安装它，或在 magpie 里用豆包工作的窗口登录。"

// orAbort is p, or signal's reason when that comes first.
export function orAbort(p, signal) {
  if (!signal) return p
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"))
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

// The CLI names efforts low, medium, high, xhigh and max; the table has them
// as the app writes them (低 … 最高).
const levelName = (effort) => EFFORTS.find(([, o]) => o === String(effort ?? "").trim().toLowerCase())?.[0] ?? ""

// The CLI's exit code for login_required.
const NO_LOGIN = 4

// signedOut reads one of the CLI's failures as "not signed in". The same
// codes also come with trouble that says nothing about the account (its
// background service gone, the system's key store shut).
export const signedOut = (code, text = "") =>
  /\b(?:login_required|auth_unavailable)\b/.test(`${code ?? ""} ${text}`) && !/断开连接|storage|存储|keychain|钥匙串/i.test(text)

// readList reads what `doubao model list --json` printed: { table } or
// { out: true } when it isn't signed in, or { error } for anything else. A
// model the desktop app has too is named as it is there.
export function readList({ stdout = "", stderr = "", error = "", code = 0 } = {}) {
  let said = null
  for (const text of [stdout, ...stdout.split(/\r?\n/)]) {
    let d
    try { d = JSON.parse(text) } catch { continue }
    if (d?.type === "result") said = d
  }
  const models = said?.is_error ? null : said?.result?.models
  if (Array.isArray(models)) {
    const rows = []
    for (const m of models) {
      const label = String(m?.name ?? "").trim()
      const key = String(m?.id ?? "").trim()
      if (label && key) rows.push({ label, key, efforts: (Array.isArray(m.efforts) ? m.efforts : []).map(levelName).filter(Boolean), effort: levelName(m.default_effort) })
    }
    if (rows.length) {
      const table = tableFrom(rows)
      const first = String(models.find((m) => m?.is_default)?.id ?? "")
      for (const [id, m] of Object.entries(table)) {
        Object.assign(m, MODELS[id])
        if (m.key === first) m.default = true
      }
      return { table }
    }
  }
  const why = [said?.error?.code, ...(Array.isArray(said?.errors) ? said.errors : [])].filter(Boolean).join("：")
  if (signedOut(said?.error?.code, `${why} ${stderr}`) || (code === NO_LOGIN && !why)) return { out: true }
  return { error: error || (why || lastLines(stderr).slice(1) || "没有读到模型列表").slice(0, 400) }
}

// Reply is the text and the thinking of a turn, put together from ACP's
// chunks. A chunk adds to the block its messageId names; the CLI sends a
// block it rewrote whole again as "<id>/<n>", which takes the earlier one's
// place. Blocks are joined as the desktop app's are, without anything
// between them.
export class Reply {
  blocks = []

  // take adds a chunk; false when it changed nothing.
  take(kind, { messageId, content } = {}) {
    if (content?.type !== "text" || !content.text) return false
    const [, id, n] = /^([^]*?)(?:\/(\d+))?$/.exec(messageId == null ? "" : String(messageId))
    const rev = Number(n ?? 0)
    const last = this.blocks.at(-1)
    const b = id ? this.blocks.find((x) => x.id === id) : last?.id === "" && last.kind === kind ? last : undefined
    if (!b) this.blocks.push({ id, kind, rev, text: content.text })
    else if (rev < b.rev) return false
    else if (rev > b.rev) Object.assign(b, { kind, rev, text: content.text })
    else b.text += content.text
    return true
  }

  read() {
    const of = (kind) => this.blocks.filter((b) => b.kind === kind).map((b) => b.text).join("")
    return { text: of("text"), reasoning: of("thinking") }
  }
}

// What the agent did when it acts, by ACP's kinds of tool call.
const DOES = { execute: "运行命令", edit: "修改本地文件", delete: "删除本地文件", move: "移动本地文件", read: "读取本地文件", search: "查找本地文件" }
export const doing = (tool) => DOES[tool?.kind] ?? "调用工具"

// Searching and reading the web is left alone, as on the desktop. The CLI
// gives those kind "other" and only a title to know them by (assumed: a
// title in other words is taken for an act, which fails the request rather
// than let one through).
const WEB = /relevant information|\bsearch|\bweb\b|搜索|检索|查找|查询|阅读|网页|网络|资料/i

// acts says whether a tool call is the agent doing something itself. seen
// holds the calls known as web searches: their title changes to what was
// found when they finish.
export function acts(tool, seen = new Set()) {
  const id = String(tool?.toolCallId ?? "")
  if (seen.has(id)) return false
  const kind = tool?.kind ?? "other"
  const web =
    kind === "fetch" ||
    (kind === "search" && !tool.locations?.length) ||
    (kind === "other" && !tool.locations?.length && tool.rawInput == null && WEB.test(String(tool.title ?? "")))
  if (web && id) seen.add(id)
  return !web
}

// refusal answers a permission the CLI asks for: the option that also stops
// the turn, else one that refuses, else the request is cancelled.
export function refusal(options) {
  const list = Array.isArray(options) ? options : []
  const no = list.find((o) => o?.optionId === "reject_and_stop") ?? list.find((o) => /^reject/.test(String(o?.kind ?? "")))
  return { outcome: no?.optionId ? { outcome: "selected", optionId: no.optionId } : { outcome: "cancelled" } }
}

const slow = (message) => new DoubaoError(message, "doubao_timeout", { status: 504 })

const loggedOut = () =>
  new DoubaoError("豆包 CLI 没有登录。请在 magpie 里用豆包 CLI 重新登录，或在终端里运行 doubao login。", "doubao_signed_out", { signIn: "expired" })

export class DoubaoCli {
  // dir keeps the model list. It is beside the desktop app's folder and not
  // in it: that one's being there says the app was signed in once.
  constructor({ env = process.env, home = os.homedir(), platform = process.platform, find = () => findCli(env, home, platform), dir = dataDir(platform, home) + "-cli", tmp = os.tmpdir(), fresh = 6 * 60 * 60 * 1000, limits = {} } = {}) {
    Object.assign(this, { env, find, tmp, fresh })
    this.limits = { ...LIMITS, ...limits }
    this.cacheFile = path.join(dir, "models.json")
    this.kept = null
    this.listing = null
    this.askedAt = 0
    this.lookedAt = 0
    this.queue = Promise.resolve()
    this.ending = new Set()
  }

  // file is the `doubao` to run, "" when there is none. Every request asks,
  // and looking reads each folder on PATH, so what was found is kept a while.
  get file() {
    const now = Date.now()
    if (!this.lookedAt || now - this.lookedAt >= this.limits.look) {
      this.found = this.find()
      this.lookedAt = now
    }
    return this.found
  }

  // state is what is known without asking: the last list read and when, and
  // whether the CLI last said it isn't signed in.
  state() {
    if (this.kept) return this.kept
    let d = null
    try { d = JSON.parse(fs.readFileSync(this.cacheFile, "utf8")) } catch {}
    const ours = d?.v === CACHE
    const models = ours && d.models && typeof d.models === "object" && Object.keys(d.models).length ? d.models : null
    return (this.kept = { at: models ? Number(d.at) || 0 : 0, models, out: ours && d.out === true })
  }

  #keep(change) {
    const was = this.state()
    const now = (this.kept = { ...was, ...change })
    if (now.at === was.at && now.models === was.models && now.out === was.out) return
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true })
      const tmp = this.cacheFile + ".tmp"
      fs.writeFileSync(tmp, JSON.stringify({ v: CACHE, at: now.at, out: now.out, models: now.models }, null, 1))
      fs.renameSync(tmp, this.cacheFile)
    } catch {}
  }

  // table is the CLI's list, null before one was read.
  table() {
    return this.state().models
  }

  // refresh asks the CLI for its models, which also says whether it is
  // signed in: true, false, or null when its answer can't be read. An
  // unreadable one changes nothing kept. Callers at once share one run.
  refresh({ signal } = {}) {
    this.listing ??= this.#list().finally(() => {
      this.listing = null
      this.askedAt = Date.now()
    })
    return orAbort(this.listing, signal)
  }

  async #list() {
    if (!this.file) return null
    const got = readList(await this.run(["model", "list", "--json"], this.limits.list))
    if (got.table) this.#keep({ at: Date.now(), models: got.table, out: false })
    else if (got.out) this.#keep({ out: true })
    return got.table ? true : got.out ? false : null
  }

  // ensure reads the list when there is none, or an old one (force: any),
  // at most once a minute.
  async ensure({ signal, force = false } = {}) {
    const s = this.state()
    if (!this.file || (!force && s.models && !s.out && Date.now() - s.at < this.fresh) || Date.now() - this.askedAt < 60_000) return
    await this.refresh({ signal })
  }

  // ready says whether a request can go through the CLI: true, false (not
  // signed in), or null (it can't be told).
  async ready({ signal } = {}) {
    const known = () => (this.state().out ? false : this.state().models ? true : null)
    if (!known() && Date.now() - this.askedAt >= AGAIN) await this.refresh({ signal })
    return known()
  }

  // model is the row of the model a request names. auto, which the CLI may
  // not list, is then the one it uses by default.
  async model(name, { signal } = {}) {
    if (!this.file) throw new DoubaoError(MISSING, "cli_missing", { status: 503 })
    if ((await this.ready({ signal })) === false) throw loggedOut()
    const table = () => this.table() ?? MODELS
    const find = () => lookup(table(), name) ?? (name === "auto" ? Object.values(table()).find((m) => m.default) : null)
    let row = find()
    if (!row) {
      // newer than the list, maybe
      await this.ensure({ signal, force: true })
      row = find()
    }
    if (!row) throw new DoubaoError(`没有模型 ${name}。豆包 CLI 的模型有：${Object.keys(table()).join("、")}。`, "model_not_found", { status: 404 })
    return row
  }

  // run runs one command of the CLI to its end, ms at most.
  async run(args, ms) {
    const got = { code: null, stdout: "", stderr: "", error: "" }
    const dir = this.#dir()
    let child
    try {
      child = startCli(this.file, args, { cwd: dir, env: this.env })
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk) => { if (got.stdout.length < OUTPUT_MAX) got.stdout += chunk })
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk) => { got.stderr = (got.stderr + chunk).slice(-8192) })
      const ended = new Promise((resolve) => {
        child.once("error", (e) => { got.error = `豆包 CLI 启动失败：${e?.message || e}`; resolve() })
        child.once("exit", (code) => {
          got.code = code
          // what it wrote last may still be on its way
          setTimeout(resolve, 500)
          child.once("close", resolve)
        })
      })
      const late = await Promise.race([ended, pause(ms).then(() => "late")])
      if (late) got.error = `豆包 CLI ${Math.round(ms / 1000)} 秒没有回应。`
    } catch (e) {
      got.error = `豆包 CLI 启动失败：${e?.message || e}`
    }
    await this.#after(endCli(child, this.limits.end).then(() => dropDir(dir)))
    return got
  }

  #dir() {
    this.swept ??= sweep(this.tmp)
    return workDir(this.tmp)
  }

  // #after keeps track of a run's tidying up, for settled.
  #after(p) {
    const q = p.catch(() => {}).finally(() => this.ending.delete(q))
    this.ending.add(q)
    return q
  }

  // settled resolves once no run is left to tidy up after.
  async settled() {
    while (this.ending.size) await Promise.all(this.ending)
  }

  // ask runs one prompt in a new session and gives { text, reasoning };
  // onUpdate gets them as they grow. model is a row of table() (null or one
  // without a key: matched by name). One runs at a time, as on the desktop.
  ask(prompt, opts = {}) {
    const turn = this.queue.then(() => {
      opts.signal?.throwIfAborted()
      return this.#turn(prompt, opts)
    })
    this.queue = turn.then((t) => t.done, () => {})
    return orAbort(turn.then((t) => t.reply), opts.signal)
  }

  // #turn starts a turn: reply is its answer, done when nothing is left of
  // it. The reply doesn't wait for that, the next turn does.
  #turn(prompt, opts) {
    const run = {}
    const reply = this.#talk(run, prompt, opts).catch((e) => { throw this.#fault(e, run, opts.signal) })
    const done = this.#after(reply.then(() => {}, () => {}).then(() => this.#end(run)))
    return { reply, done }
  }

  async #end(run) {
    if (run.turn && !run.conn.closed) {
      // a refusal just given goes out before the cancel
      await new Promise((resolve) => setImmediate(resolve))
      run.conn.notify("session/cancel", { sessionId: run.session })
      await Promise.race([run.turn.catch(() => {}), pause(this.limits.cancel)])
    }
    run.conn?.close()
    await endCli(run.child, this.limits.end)
    await dropDir(run.dir)
  }

  async #talk(run, prompt, { model = null, effort = "", signal, onUpdate = () => {} }) {
    const file = this.file
    if (!file) throw new DoubaoError(MISSING, "cli_missing", { status: 503 })
    const { limits } = this
    let stop
    const stopped = new Promise((_, reject) => (stop = reject))
    stopped.catch(() => {})
    const aborted = () => stop(signal.reason)
    signal?.addEventListener("abort", aborted, { once: true })

    const reply = new Reply()
    const searches = new Set()
    let heard = 0
    let told = null
    const tell = () => {
      told = null
      if (!run.turn) return
      try { onUpdate(reply.read()) } catch (e) { stop(e) } // nobody reads it any more
    }
    const update = (u) => {
      const kind = { agent_message_chunk: "text", agent_thought_chunk: "thinking" }[u?.sessionUpdate]
      if (kind) {
        heard = Date.now()
        // chunks that come together are told together
        if (reply.take(kind, u)) told ??= setImmediate(tell)
      } else if (u?.sessionUpdate === "tool_call" || u?.sessionUpdate === "tool_call_update") {
        heard = Date.now()
        // an update may say no more than that a call ended
        if ((u.sessionUpdate === "tool_call" || u.kind) && acts(u, searches)) stop(actedError(doing(u)))
      } else if (u?.sessionUpdate === "plan") heard = Date.now()
    }

    let clock
    try {
      run.dir = this.#dir()
      run.child = startCli(file, ["acp", "serve"], { cwd: run.dir, env: this.env, stdin: "pipe" })
      run.conn = new AcpConnection(run.child, {
        onRequest: (method, params) => {
          if (method !== "session/request_permission") return undefined
          stop(actedError(doing(params.toolCall)))
          return refusal(params.options)
        },
        onNotify: (method, params) => {
          if (method === "session/update" && run.turn && params.sessionId === run.session) update(params.update)
        },
      })
      const call = (method, params) => Promise.race([run.conn.request(method, params, limits.start), stopped])

      await call("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: CLIENT,
      })
      const session = await call("session/new", { cwd: run.dir, mcpServers: [] })
      if (!session?.sessionId) throw new Error("没有开始会话")
      run.session = session.sessionId
      await this.#settings(session, { model, effort, call })

      const asked = Date.now()
      clock = setInterval(() => {
        const now = Date.now()
        if (!heard && now - asked > limits.first) stop(slow("豆包两分钟没有回复。"))
        else if (heard && now - heard > limits.idle) stop(slow("豆包的回复停了三分钟。"))
        else if (now - asked > limits.total) stop(slow("豆包的回复超过了 15 分钟。"))
      }, Math.min(1000, Math.ceil(Math.min(limits.first, limits.idle, limits.total) / 4)))
      signal?.throwIfAborted()
      run.turn = run.conn.request("session/prompt", { sessionId: run.session, prompt: [{ type: "text", text: prompt }] })
      const { stopReason } = (await Promise.race([run.turn, stopped])) ?? {}
      run.turn = null

      const r = reply.read()
      const spent = spentNotice(r.text)
      if (spent) throw spentError(spent)
      if (stopReason === "cancelled") throw new DoubaoError("豆包 CLI 中断了这次回复。", "doubao_failed", { status: 502 })
      if (stopReason === "refusal" && !r.text) throw new DoubaoError("豆包拒绝了这次请求。", "doubao_refused", { status: 400 })
      if (!r.text && !r.reasoning) throw new DoubaoError(`豆包没有回复（${stopReason || "unknown"}）`, "doubao_failed", { status: 502 })
      this.#keep({ out: false })
      return r
    } finally {
      clearInterval(clock)
      clearImmediate(told)
      signal?.removeEventListener("abort", aborted)
    }
  }

  // #settings puts the session on what the request asks for, reading each
  // one back: a CLI that acts without asking, or answers with another
  // model, gets no prompt.
  async #settings(session, { model, effort, call }) {
    let options = session.configOptions
    const option = (id) => (Array.isArray(options) ? options : []).find((o) => o?.id === id)
    // ACP allows the choices in groups
    const choices = (id) => (option(id)?.options ?? []).flatMap((o) => (Array.isArray(o?.options) ? o.options : [o]))
    const set = async (configId, value) => {
      if (option(configId)?.currentValue === value) return true
      const r = await call("session/set_config_option", { sessionId: session.sessionId, configId, value })
      options = r?.configOptions ?? options
      return option(configId)?.currentValue === value
    }

    // a user of the CLI can have it never ask; that is for their own use of
    // it, and this session is put back to asking (for the session alone)
    const asks = option("_permissions") ? await set("_permissions", "ask_always") : (session.modes?.currentModeId ?? "default") === "default"
    if (!asks) throw new DoubaoError("豆包 CLI 没有切换到每次操作前都询问，这次请求没有发送。", "doubao_failed", { status: 502 })

    const label = model?.label ?? ""
    const auto = !label || idFor(label) === "auto"
    const key = model?.key || choices("model").find((c) => idFor(c?.name) === (auto ? "auto" : idFor(label)))?.value
    if (key) {
      if (!choices("model").some((c) => c?.value === key)) {
        // the list kept is older than the CLI's
        void this.refresh().catch(() => {})
        throw new DoubaoError(`豆包 CLI 现在没有模型 ${label || key}。`, "model_not_found", { status: 404 })
      }
      if (!(await set("model", key))) throw new DoubaoError(`豆包选择模型失败：${label || key}`, "doubao_failed", { status: 502 })
    } else if (!auto) throw new DoubaoError(`豆包 CLI 没有模型 ${label}。`, "model_not_found", { status: 404 })

    const has = choices("effort").map((c) => levelName(c?.value)).filter(Boolean)
    // no effort asked: the model's own default, not what the CLI was left on
    const level = effortFor(effort, has) || (has.includes(model?.effort) ? model.effort : "")
    if (level && !(await set("effort", effortOf(level)))) throw new DoubaoError(`豆包设置推理强度失败：${level}`, "doubao_failed", { status: 502 })
  }

  // #fault is a turn's failure as the plugin reports it.
  #fault(e, run, signal) {
    if (signal?.aborted || e instanceof DoubaoError) return e
    const stderr = run.conn?.stderr ?? ""
    const message = String(e?.message ?? e)
    const detail = typeof e?.data === "string" ? e.data : e?.data?.details ?? e?.data?.message
    const text = typeof detail === "string" && detail && !message.includes(detail) ? `${message}（${detail}）` : message
    if ((e instanceof AcpError && e.code === -32000) || run.child?.exitCode === NO_LOGIN || signedOut("", `${text} ${e instanceof AcpError ? "" : stderr}`)) {
      this.#keep({ out: true })
      this.askedAt = Date.now()
      return loggedOut()
    }
    const spent = spentNotice(message)
    if (spent) return spentError(spent)
    if (e?.code === "doubao_timeout") return slow(message)
    return new DoubaoError((message.startsWith("豆包 CLI") ? "" : "豆包 CLI：") + text.slice(0, 600), "doubao_failed", { status: 502 })
  }
}
