// A small Chrome DevTools Protocol driver for desktop apps built on
// Chromium. It knows nothing about any one app: an adapter (doubao.mjs)
// says which binary to start, which page to drive and what to do there.
//
// The app runs from a profile of its own (a user-data-dir under the
// plugin's folder), so it never touches the user's everyday copy of the
// app, and Chromium allows remote debugging only for such a profile. The
// debugging port is one this driver picked and saved beside the profile,
// so a later request finds the same running app instead of starting
// another.
import { execFileSync, spawn as nodeSpawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

// CALL_TIMEOUT is the longest one DevTools call may wait for its answer. A
// renderer busy with a long task never answers Runtime.evaluate (and
// awaitPromise keeps the call open), so without a deadline the request
// waiting on it holds magpie's single slot until the app is restarted.
export const CALL_TIMEOUT = 30000

// sleep waits ms, or rejects at once when signal is (or becomes) aborted.
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? Error("aborted"))
    const stop = () => { clearTimeout(t); reject(signal.reason ?? Error("aborted")) }
    const t = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve() }, ms)
    signal?.addEventListener("abort", stop, { once: true })
  })

async function getJSON(url, ms = 1500, fetchImpl = fetch) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(ms) })
  if (!r.ok) throw Error(`${url}: HTTP ${r.status}`)
  return r.json()
}

// targets lists the pages of the app on port, or null when nothing (or
// something that isn't a DevTools endpoint) answers there.
export async function targets(port, fetchImpl = fetch) {
  try {
    const list = await getJSON(`http://127.0.0.1:${port}/json/list`, 1500, fetchImpl)
    return Array.isArray(list) ? list : null
  } catch {
    return null
  }
}

// copies lists the command lines of the processes running binary itself
// (not its helpers), or none where they can't be read. On Windows they come
// from WMI (#1117): there Chromium keeps one copy per profile, so a copy
// the user opened doesn't keep this one from starting, but the plugin's
// own copy, still up on its profile, must be found rather than started
// again.
export function copies(binary, platform = process.platform, run = execFileSync) {
  if (platform === "win32") {
    const exe = path.win32.basename(binary).replace(/'/g, "''")
    let out = ""
    try {
      out = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "Name='${exe}'" -ErrorAction SilentlyContinue | ForEach-Object { $_.CommandLine }`], { encoding: "utf8", timeout: 15000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] })
    } catch {
      return []
    }
    return String(out).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.includes("--type="))
  }
  let out = ""
  try {
    out = run("ps", ["-axww", "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return []
  }
  return String(out).split("\n").map((l) => l.trim()).filter((l) => l === binary || l.startsWith(binary + " "))
}

// bundleOf gives the .app folder a macOS binary lives in, or "" when it is
// not inside one (the innermost one, when bundles nest). Only a binary at
// <bundle>.app/Contents/MacOS/ counts: open -a runs the bundle's
// CFBundleExecutable, not any folder named *.app a path happens to hold.
export function bundleOf(binary) {
  const s = String(binary)
  const i = s.lastIndexOf(".app/Contents/MacOS/")
  return i < 0 ? "" : s.slice(0, i + 4)
}

// openSettled waits for /usr/bin/open to close, within the start's own
// deadline and signal. It returns at once with a non-zero status when
// LaunchServices refuses the bundle (damaged, quarantined, or no GUI
// session), and what it printed is the only clue; waiting on a debugging
// port instead would sit out the whole timeout and say only that nothing
// answered. open can also outlive the deadline — a launch waiting on
// Gatekeeper's first-launch prompt — and then the caller keeps the marker,
// because the copy may still come up on the port. The app it starts runs on
// its own: only open itself is waited for.
function openSettled(child, { until, startedAt, what, signal } = {}) {
  return new Promise((resolve, reject) => {
    let message = ""
    let done = false
    let timer = null
    const finish = (fn, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      child.removeListener?.("close", onClose)
      child.removeListener?.("error", onError)
      fn(value)
    }
    const onError = (e) => finish(reject, Object.assign(Error(`open: ${e?.message ?? e}`), { code: "app_launch_failed" }))
    // close, not exit: it comes once stderr is drained, so the message open
    // printed is here
    const onClose = (code, signalName) => {
      if (code === 0) return finish(resolve)
      const why = message.trim() || (signalName ? `open was killed by ${signalName}` : `open exited with status ${code}`)
      finish(reject, Object.assign(Error(why), { code: "app_launch_failed" }))
    }
    const onAbort = () => finish(reject, signal.reason ?? Object.assign(Error("aborted"), { name: "AbortError" }))
    timer = until ? setTimeout(() => finish(reject, Object.assign(Error(`${what} did not open its debugging port in ${Math.round((until - startedAt) / 1000)}s`), { code: "app_start_timeout" })), Math.max(0, until - Date.now())) : null
    child.stderr?.on?.("data", (b) => { message += String(b) })
    child.once("error", onError)
    child.once("close", onClose)
    if (signal?.aborted) onAbort()
    else signal?.addEventListener?.("abort", onAbort, { once: true })
  })
}

// portIn is the --remote-debugging-port a command line names, else 0
export function portIn(line) {
  const m = /--remote-debugging-port=(\d+)/.exec(line)
  const n = m ? Number(m[1]) : 0
  return n > 0 && n < 65536 ? n : 0
}

// choosesPort says whether a command line has the copy pick the port for
// its DevTools server itself (--remote-debugging-port=0): the port it took
// is then read from the copy's profile, not from the command line.
export function choosesPort(line) {
  return /--remote-debugging-port=0\b/.test(line)
}

// App starts and finds one Chromium-based desktop app run from its own
// profile.
//   binary   the executable
//   dataDir  the plugin's folder for this app: profile/ and port live here
//   owns     (targets) => true when the pages on a port are this app's,
//            so a port another program took since is never driven
//   args     more command-line switches
//   others   () => the command lines of the app's running copies; one
//            that isn't on this profile keeps a single-instance app (as
//            Doubao is) from starting a second copy at all
export class App {
  constructor({ binary, dataDir, owns, args = [], spawn = nodeSpawn, fetchImpl = fetch, others, platform = process.platform }) {
    Object.assign(this, { binary, dataDir, owns, args, spawn, fetchImpl, platform })
    this.others = others ?? (() => copies(binary, platform))
    this.profile = path.join(dataDir, "profile")
    this.portFile = path.join(dataDir, "port")
    this.launchedFile = path.join(dataDir, "launched")
  }

  savedPort() {
    try {
      const n = Number(fs.readFileSync(this.portFile, "utf8").trim())
      return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0
    } catch {
      return 0
    }
  }

  // running gives the port of this app when it is up, else 0.
  async running() {
    // the port the copy took for itself is in its profile, until the port
    // file has it too. Both are tried: a port file left over from an
    // earlier run must not hide the port the copy is really on.
    const saved = this.savedPort()
    for (const port of new Set([saved, this.devToolsPort()])) {
      if (!port) continue
      const list = await targets(port, this.fetchImpl)
      if (list && this.owns(list)) {
        // the port the copy took is the port file's too
        if (port !== saved) fs.writeFileSync(this.portFile, String(port))
        return port
      }
    }
    return 0
  }

  // bundle is the .app this app starts from on macOS, else "".
  bundle() {
    return this.platform === "darwin" ? bundleOf(this.binary) : ""
  }

  // marker is the file that says how this plugin started the copy on this
  // profile: "open <port>" through LaunchServices on macOS, "spawn <port>"
  // by running the binary. "" is a copy this version did not start — one
  // started before it, or by another program — so how it was started, and
  // where macOS attributes its TCC checks, is unknown.
  marker() {
    try {
      return fs.readFileSync(this.launchedFile, "utf8").trim()
    } catch {
      return ""
    }
  }

  // startedHow is the word the marker names: "open", "spawn", or "".
  startedHow() {
    return this.marker().split(/\s+/)[0] || ""
  }

  // startedOn is the port the marker names, 0 when it names none: a marker
  // from before ports were kept, or none at all.
  startedOn() {
    const n = Number(this.marker().split(/\s+/)[1] ?? NaN)
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0
  }

  // mark writes the marker: how this plugin started the copy on this
  // profile, and the port it took. A port of 0 says the copy chose the port
  // itself and has not written it down yet.
  mark(port) {
    try { fs.writeFileSync(this.launchedFile, `${this.bundle() ? "open" : "spawn"} ${port}`) } catch {}
  }

  // devToolsPort is the port the copy took for its DevTools server. It
  // chose the port itself (--remote-debugging-port=0), so the kernel gave
  // that port to the copy and no other :0 listener can take it in between
  // (plugins#2596). The copy writes the port into its profile.
  devToolsPort() {
    try {
      const first = fs.readFileSync(path.join(this.profile, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0].trim()
      const n = Number(first)
      return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0
    } catch {
      return 0
    }
  }

  // clearActivePort takes away the port a copy that is gone left in the
  // profile (DevToolsActivePort): Chromium does not always remove that
  // file when the copy is killed, and the port left behind is not the port
  // of the copy that starts next.
  clearActivePort() {
    try { fs.rmSync(path.join(this.profile, "DevToolsActivePort"), { force: true }) } catch {}
  }

  // staleCopy is a copy on this profile that this version did not start
  // through LaunchServices: another program (or an older version) started
  // it, and macOS attributes such a copy's TCC checks (辅助功能, so
  // Doubao's 划词) to that process, not to the app. Reusing it would keep
  // 划词 broken after the user granted it to the app. The marker names the
  // port, so a copy a later update starts on another port is stale too.
  staleCopy(port) {
    if (!this.bundle()) return false
    if (this.startedHow() !== "open") return true
    // a marker that names no port ("open 0") is this version's copy whose
    // port it has not read yet: the copy chose the port itself
    if (this.marker().split(/\s+/)[1] === "0") return false
    return this.startedOn() !== port
  }

  // waitOn waits until the pages on port are this app's, then saves port.
  // A port of 0 means the copy chose it itself: the port is read from the
  // copy's profile as soon as it has one.
  async waitOn(port, until, signal) {
    while (Date.now() < until) {
      await sleep(400, signal)
      const p = port || this.devToolsPort()
      if (!p) continue
      const list = await targets(p, this.fetchImpl)
      if (list && this.owns(list)) {
        // the copy is this version's: the marker names it, with the port
        // it took — only now, when the pages on that port are this app's,
        // so a port a copy that is long gone left behind is never marked
        // as this copy's
        if (!port) this.mark(p)
        fs.writeFileSync(this.portFile, String(p))
        return p
      }
    }
    throw Object.assign(Error(`${path.basename(this.binary)} did not open its debugging port in ${Math.round((until - this.startedAt) / 1000)}s`), { code: "app_start_timeout" })
  }

  // start runs the app when it isn't running yet and waits until its pages
  // answer. It never stops or kills anything: a port someone else holds is
  // left to them and the app is started on another. A copy already up on
  // this profile is waited for on its own port, never started again: a
  // single-instance app hands a second launch to it and keeps the old port
  // (#1117), and the port file is written only once a port is seen to be
  // this app's.
  async start({ timeout = 45000, signal } = {}) {
    const up = await this.running()
    if (up) {
      if (this.staleCopy(up)) throw this.staleError()
      // the copy is up on a port the marker does not name yet (it chose
      // the port itself): the marker records it now, so a later start
      // knows which copy this is
      if (this.startedOn() === 0) this.mark(up)
      return up
    }
    if (!fs.existsSync(this.binary)) throw Object.assign(Error(`${this.binary} is not installed`), { code: "app_missing" })
    this.startedAt = Date.now()
    const until = this.startedAt + timeout
    const mine = `--user-data-dir=${this.profile}`
    const others = this.others()
    const own = others.map(portIn).find((n, i) => n && others[i].includes(mine))
    if (own) {
      if (this.staleCopy(own)) throw this.staleError()
      return this.waitOn(own, until, signal)
    }
    // a copy of this profile that chose the port for itself
    // (--remote-debugging-port=0) and is still coming up: the port it took
    // is not known yet, so that copy is waited for, not started a second
    // time
    if (others.some((c) => c.includes(mine) && choosesPort(c))) {
      if (this.staleCopy(0)) throw this.staleError()
      return this.waitOn(0, until, signal)
    }
    // A copy the user opened themselves takes the new one's launch and
    // the new one quits: there would be nothing to wait for. Its profile
    // can't be driven either (Chromium allows debugging only off the
    // default profile), so the user has to quit it. Windows keeps a copy
    // per profile, so there it is no hindrance.
    if (this.platform !== "win32" && others.some((c) => !c.includes(mine)))
      throw Object.assign(Error(`${path.basename(this.binary)} is already running from another profile`), { code: "app_busy" })
    fs.mkdirSync(this.profile, { recursive: true })
    // No copy of this profile is running (one that was would be waited for
    // above), so the port a copy that is gone left in the profile is
    // stale: it is cleared, or the copy that starts now would be read as
    // the old one's port
    this.clearActivePort()
    // The copy chooses the port for its DevTools server itself
    // (--remote-debugging-port=0): the kernel gives that port to the copy,
    // so no other :0 listener can take it between a port being picked and
    // the copy binding it (plugins#2596). The copy writes the port it took
    // into its profile, and it is read from there.
    const args = ["--remote-debugging-port=0", `--user-data-dir=${this.profile}`, ...this.args]
    const [command, argv] = this.launch(args)
    const bundle = this.bundle()
    const child = this.spawn(command, argv, {
      detached: true,
      stdio: bundle ? ["ignore", "ignore", "pipe"] : "ignore",
    })
    child.unref?.()
    if (bundle) {
      try {
        await openSettled(child, { until, startedAt: this.startedAt, what: path.basename(this.binary), signal })
      } catch (e) {
        // a refused bundle is over, and gets no marker; one still starting
        // when the deadline or the signal came may still come up on a port
        // of its own, so it is marked as this version's and the next start
        // reuses it
        if (e?.code !== "app_launch_failed") this.mark(0)
        throw e
      }
    }
    // the copy is started the way launch() says, whether or not it comes up:
    // a later start may reuse it, and the port says which copy it is
    this.mark(0)
    return this.waitOn(0, until, signal)
  }

  // staleError says to quit a copy started another way: it can't be
  // started right from here without stopping a window the user may be in.
  staleError() {
    return Object.assign(Error(`${path.basename(this.binary)} is running from a window this version did not start: quit it (⌘Q) and try again, so macOS gives it its own 辅助功能 grant`), { code: "app_stale" })
  }

  // launch gives the command and arguments that start the app. On macOS the
  // executable is started through LaunchServices (`open -n -a <bundle>
  // --args …`). Started directly, the app's responsible process is this one
  // (magpie), so macOS attributes its TCC checks (辅助功能) to magpie: the
  // app reports the permission as off even after the user granted it to
  // the app itself. LaunchServices starts it as its own responsible
  // process, and the grant applies.
  launch(args) {
    const bundle = this.bundle()
    return bundle ? ["/usr/bin/open", ["-n", "-a", bundle, "--args", ...args]] : [this.binary, args]
  }
}

// Page is one CDP session on a page target.
export class Page {
  static async open(port, pick, { fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket } = {}) {
    const list = (await targets(port, fetchImpl)) ?? []
    const t = list.find((x) => x.type === "page" && pick(x))
    if (!t?.webSocketDebuggerUrl) return null
    const page = new Page(t, WebSocketImpl)
    await page.ready
    return page
  }

  constructor(target, WebSocketImpl) {
    this.target = target
    this.id = 0
    this.pending = new Map()
    // events are DevTools messages with no id (Runtime.bindingCalled,
    // Page.*, …); they are handed to whoever listens for that method.
    this.events = new Map()
    this.closed = false
    this.ws = new WebSocketImpl(target.webSocketDebuggerUrl)
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve()
      this.ws.onerror = (e) => reject(Error("DevTools connection failed: " + (e?.message ?? "error")))
    })
    this.ws.onmessage = (m) => {
      let d
      try { d = JSON.parse(typeof m.data === "string" ? m.data : String(m.data)) } catch { return }
      const p = this.pending.get(d.id)
      if (!p) {
        if (d.method) for (const fn of this.events.get(d.method) ?? []) { try { fn(d.params) } catch {} }
        return
      }
      this.pending.delete(d.id)
      if (d.error) p.reject(Error(`${p.method}: ${d.error.message}`))
      else p.resolve(d.result)
    }
    this.ws.onclose = () => {
      this.closed = true
      for (const p of this.pending.values()) p.reject(Error("DevTools connection closed"))
      this.pending.clear()
      for (const fn of this.events.get("__closed") ?? []) { try { fn() } catch {} }
    }
  }

  // on listens for a DevTools event; it returns a function that stops the
  // listening.
  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, new Set())
    this.events.get(method).add(fn)
    return () => this.events.get(method)?.delete(fn)
  }

  // bind makes a page global of that name that pushes back to this session
  // (Runtime.addBinding). The page calls it; each call arrives as a
  // Runtime.bindingCalled event.
  async bind(name) {
    await this.call("Runtime.addBinding", { name })
  }

  // wake resolves when the page calls its bound __magpieWake (a change it
  // saw), or after ms, whichever is first: the reply is read on a change
  // instead of on a fixed clock. A page that never binds simply waits ms.
  wake(ms, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? Error("aborted"))
    return new Promise((resolve, reject) => {
      let done = false
      const finish = (fn, v) => {
        if (done) return
        done = true
        clearTimeout(timer)
        off?.()
        offClosed?.()
        signal?.removeEventListener("abort", onAbort)
        fn(v)
      }
      const onAbort = () => finish(reject, signal.reason ?? Error("aborted"))
      const timer = setTimeout(() => finish(resolve), ms)
      const off = this.on("Runtime.bindingCalled", (p) => { if (p?.name === "__magpieWake") finish(resolve) })
      const offClosed = this.on("__closed", () => finish(reject, Error("DevTools connection closed")))
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  // call sends one DevTools command and gives back its answer. It gives up at
  // timeout (CALL_TIMEOUT unless asked) and at once when signal aborts: the
  // answer, the deadline and the abort are the only ways out, and each of them
  // leaves the pending map and the signal behind it.
  call(method, params = {}, { timeout = CALL_TIMEOUT, signal } = {}) {
    if (this.closed) return Promise.reject(Error("DevTools connection closed"))
    if (signal?.aborted) return Promise.reject(signal.reason ?? Error("aborted"))
    return new Promise((resolve, reject) => {
      const id = ++this.id
      let timer = null
      const settle = (finish, value) => {
        if (timer) clearTimeout(timer)
        timer = null
        signal?.removeEventListener("abort", stop)
        this.pending.delete(id)
        finish(value)
      }
      const stop = () => settle(reject, signal.reason ?? Error("aborted"))
      this.pending.set(id, {
        method,
        resolve: (v) => settle(resolve, v),
        reject: (e) => settle(reject, e),
      })
      if (timeout > 0) {
        timer = setTimeout(
          () => settle(reject, Object.assign(Error(`${method} gave no answer in ${Math.round(timeout / 1000)}s`), { code: "cdp_timeout" })),
          timeout,
        )
      }
      signal?.addEventListener("abort", stop, { once: true })
      try { this.ws.send(JSON.stringify({ id, method, params })) } catch (e) { settle(reject, e) }
    })
  }

  // eval runs an expression in the page and gives back its value (awaited
  // when it is a promise). A page-side exception becomes an Error here.
  async eval(expression, options) {
    const r = await this.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, options)
    if (r?.exceptionDetails) {
      const d = r.exceptionDetails
      throw Error("page: " + (d.exception?.description ?? d.text ?? "exception").split("\n")[0])
    }
    return r?.result?.value
  }

  // key presses one key the way a user's keyboard does.
  async key(key, { code = key, keyCode = 0, text, modifiers = 0 } = {}) {
    await this.call("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, text, modifiers })
    await this.call("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }

  close() {
    this.closed = true
    try { this.ws.close() } catch {}
  }
}

export { sleep }
