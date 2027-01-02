// A JSON-RPC 2.0 connection to `doubao acp serve` over its stdio, one
// message a line, as the Agent Client Protocol has it. Shaped after
// mistral-vibe's AcpConnection (acp.mjs).
export class AcpError extends Error {
  constructor(code, message, data) {
    super(String(message || `ACP error ${code}`))
    this.code = code
    this.data = data
  }
}

// a message longer than this is no message: the CLI itself ends a reply at
// 8 MB, and nothing here grows without an end
const LINE_MAX = 64 * 1024 * 1024
// how long what the CLI wrote last is waited for once it has exited, when
// something it left still holds its output open
const DRAIN = 500

export class AcpConnection {
  // onRequest(method, params) answers what the agent asks; onNotify(method,
  // params) takes what it tells; onClose(error) is called once, when it is
  // gone.
  constructor(child, { onRequest, onNotify, onClose } = {}) {
    Object.assign(this, { child, onRequest, onNotify, onClose })
    this.nextId = 0
    this.pending = new Map()
    this.buffer = ""
    this.seen = 0 // how much of buffer is known to hold no line's end
    this.closed = false
    this.stderr = ""
    child.stdin?.on("error", () => {})
    // the decoder keeps a character split over two chunks whole
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => this.#onData(chunk))
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk) => { this.stderr = (this.stderr + chunk).slice(-8192) })
    const gone = (code, signal) => this.close(new Error(`豆包 CLI 退出了（${signal || code}）${lastLines(this.stderr)}`))
    child.once("exit", (code, signal) => {
      // its last words may still be on their way
      const t = setTimeout(() => gone(code, signal), DRAIN)
      child.once("close", () => { clearTimeout(t); gone(code, signal) })
    })
    child.once("error", (e) => this.close(new Error(`豆包 CLI 启动失败：${e?.message || e}`)))
  }

  // request waits at most timeout ms for the answer (0: until the
  // connection ends; the caller has a bound of its own then).
  request(method, params, timeout = 0) {
    if (this.closed) return Promise.reject(this.why)
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null }
      if (timeout > 0) entry.timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Object.assign(new Error(`豆包 CLI ${Math.round(timeout / 1000)} 秒没有回应（${method}）。`), { code: "doubao_timeout", status: 504 }))
      }, timeout)
      this.pending.set(id, entry)
      this.#write({ jsonrpc: "2.0", id, method, params })
    })
  }

  notify(method, params) {
    if (!this.closed) this.#write({ jsonrpc: "2.0", method, params })
  }

  close(why) {
    if (this.closed) return
    this.closed = true
    this.why = why ?? new Error("豆包 CLI 的连接已经关了。")
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(this.why)
    }
    this.pending.clear()
    try { this.onClose?.(this.why) } catch {}
  }

  #write(msg) {
    try { this.child.stdin.write(JSON.stringify(msg) + "\n") } catch {} // its exit says why
  }

  #onData(chunk) {
    if (this.closed) return
    this.buffer += chunk
    for (let nl; (nl = this.buffer.indexOf("\n", this.seen)) !== -1; ) {
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      this.seen = 0
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue } // a log line is no message
      this.#dispatch(msg)
    }
    this.seen = this.buffer.length
    if (this.seen > LINE_MAX) this.close(new Error("豆包 CLI 的一条消息太长，没有再读。"))
  }

  async #dispatch(msg) {
    if (!msg || typeof msg !== "object") return
    if (typeof msg.method !== "string") {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) entry.reject(new AcpError(msg.error.code, msg.error.message, msg.error.data))
      else entry.resolve(msg.result)
      return
    }
    const params = msg.params ?? {}
    if (msg.id === undefined) {
      try { this.onNotify?.(msg.method, params) } catch {}
      return
    }
    let out
    try {
      const result = await this.onRequest?.(msg.method, params)
      out = result === undefined ? { error: { code: -32601, message: `${msg.method} is not supported` } } : { result }
    } catch (e) {
      out = { error: { code: -32603, message: String(e?.message || e) } }
    }
    this.#write({ jsonrpc: "2.0", id: msg.id, ...out })
  }
}

// lastLines is the end of what a run wrote to stderr, for its error: the
// last three lines, 400 characters at most, without the terminal's colours.
export function lastLines(text) {
  const lines = String(text ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.length ? "：" + lines.slice(-3).join(" / ").slice(-400) : ""
}
