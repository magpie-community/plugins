// Signing the Doubao CLI in from magpie: `doubao login --qr=png` draws a QR
// code and waits for the phone; the code is shown on a page of this
// computer, as magpie's sign-in opens an address. The CLI keeps its sign-in
// itself. The plugin never sees it.
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { lastLines } from "./acp.mjs"
import { MISSING, orAbort } from "./cli.mjs"
import { dropDir, endCli, pause, startCli, workDir } from "./cli-run.mjs"

// An account signed in this way. There is one a computer: the CLI's own.
export const CLI_ACCOUNT = "doubao-cli"
const account = () => ({ type: "success", access: CLI_ACCOUNT, refresh: "", expires: 0, accountId: "豆包 CLI", name: "豆包 CLI" })
const failure = (error) => ({ type: "failed", error: error.slice(0, 480) })

const QR_MAX = 2 * 1024 * 1024
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// What the page says, by the CLI's own status lines (in its text; which of
// the two outputs they go to is assumed, so both are read).
const STEPS = [
  [/已扫描二维码/, "scanned", "已扫码，请在手机上确认。"],
  [/手机已确认/, "checking", "已确认，正在检查账号……"],
]
const TEXT = { start: "正在获取二维码……", scan: "用手机上的豆包扫码，并在手机上确认。", done: "已登录，可以关掉这个页面了。", failed: "没有登录成功，请回到 magpie 再试一次。" }

const page = (nonce) => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>登录豆包 CLI</title>
<style nonce="${nonce}">
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;font:16px/1.6 system-ui,sans-serif}
#code{width:260px;height:260px;padding:14px;box-sizing:border-box;border-radius:14px;background:#fff;image-rendering:pixelated}
#code.off{opacity:.12}
p{margin:0;padding:0 24px;text-align:center}
</style>
<img id="code" alt="二维码" hidden><p id="say" role="status">${TEXT.start}</p>
<script nonce="${nonce}">
const code = document.getElementById("code"), say = document.getElementById("say")
let shown = 0
async function look() {
  try {
    const s = await (await fetch("state", { cache: "no-store" })).json()
    say.textContent = s.text
    if (s.code && s.code !== shown) { shown = s.code; code.src = "code.png?" + shown; code.hidden = false }
    code.classList.toggle("off", s.step !== "scan")
    if (s.step === "done" || s.step === "failed") return
  } catch {}
  setTimeout(look, 1000)
}
look()
</script></html>`

// serve shows the page at an address nobody can guess, to this computer
// only. state() is read for each look, and code() is the picture.
async function serve(state, code) {
  const key = randomUUID()
  let host = ""
  const server = http.createServer((req, res) => {
    const end = (status, type = "text/plain", body = "", more = {}) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ...more })
      res.end(body)
    }
    // another site's name pointed at this computer has its own Host
    if (req.headers.host !== host || req.method !== "GET") return end(404)
    const at = String(req.url).split("?")[0]
    if (at === `/${key}/`) {
      const nonce = randomUUID()
      return end(200, "text/html; charset=utf-8", page(nonce), {
        "Content-Security-Policy": `default-src 'none'; img-src 'self'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
      })
    }
    if (at === `/${key}/state`) return end(200, "application/json", JSON.stringify(state()))
    if (at === `/${key}/code.png` && code()) return end(200, "image/png", code())
    end(404)
  })
  server.on("clientError", (_, socket) => socket.destroy())
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  server.on("error", () => {})
  server.unref()
  host = `127.0.0.1:${server.address().port}`
  return { url: `http://${host}/${key}/`, close: () => { server.close(); server.closeAllConnections?.() } }
}

// readPng is the picture the CLI wrote, null when the file is no PNG (or
// isn't whole yet: tried again for two seconds).
async function readPng(file) {
  for (let n = 0; n < 10; n++) {
    try {
      const { size } = await fs.promises.stat(file)
      if (size <= QR_MAX) {
        const png = await fs.promises.readFile(file)
        if (png.subarray(0, 8).equals(PNG) && png.includes("IEND", png.length - 12)) return png
      }
    } catch {}
    await pause(200)
  }
  return null
}

// cliSignIn is authorize for the CLI's sign-in method: the page's address
// and the callback magpie waits on. It ends by itself after limit, and with
// the flow (signal, or cancel). linger is how long the page stays to say
// how it went.
export async function cliSignIn(cli, { signal, limit = 5 * 60_000, linger = 3000 } = {}) {
  const auto = (instructions, callback, more = {}) => ({ url: "", method: "auto", instructions, callback, ...more })
  const file = cli.file
  if (!file) return auto(MISSING, async () => failure(MISSING))
  if (await cli.refresh({ signal })) return auto("豆包 CLI 已经登录，直接用它的登录。", async () => account())

  const now = { step: "start", text: TEXT.start, code: 0 }
  const to = (step, text = TEXT[step]) => Object.assign(now, { step, text })
  let png = null
  const site = await serve(() => now, () => png)

  const stop = new AbortController()
  const giveUp = (why) => stop.abort(why ?? new DOMException("登录已取消。", "AbortError"))
  const follow = (s) => {
    if (s?.aborted) giveUp(s.reason)
    else s?.addEventListener("abort", () => giveUp(s.reason), { once: true })
  }
  follow(signal)

  const signIn = async () => {
    const dir = workDir(cli.tmp)
    let child, timer
    let tail = ""
    try {
      child = startCli(file, ["login", "--qr=png"], { cwd: dir, env: cli.env })
      const take = (line) => {
        const at = /QR_IMAGE=(.+)$/.exec(line)?.[1]?.trim()
        if (at) {
          void readPng(path.resolve(dir, at)).then((got) => {
            if (!got || stop.signal.aborted) return
            png = got
            now.code++
            to("scan")
          })
          return
        }
        const step = STEPS.find(([re]) => re.test(line))
        if (step) to(step[1], step[2])
        if (line.trim()) tail = (tail + "\n" + line).slice(-2000)
      }
      for (const out of [child.stdout, child.stderr]) {
        let rest = ""
        out.setEncoding("utf8")
        out.on("data", (chunk) => {
          const lines = (rest + chunk).split(/\r\n|\r|\n/)
          rest = lines.pop().slice(-4096)
          lines.forEach(take)
        })
        out.on("end", () => take(rest))
      }
      const ended = new Promise((resolve) => {
        child.once("error", (e) => { tail = String(e?.message || e); resolve() })
        child.once("exit", () => {
          setTimeout(resolve, 500)
          child.once("close", resolve)
        })
      })
      const late = new Promise((resolve) => { timer = setTimeout(resolve, limit, "late") })
      if ((await orAbort(Promise.race([ended, late]), stop.signal)) === "late") return failure("五分钟内没有扫码登录，请再试一次。")
      // signed in is what the CLI says when asked, not how the login ended
      if (await cli.refresh({ signal: stop.signal })) return account()
      return failure("豆包 CLI 没有登录成功" + (lastLines(tail) || "。"))
    } catch (e) {
      if (stop.signal.aborted) return failure("登录已取消。")
      return failure("豆包 CLI 登录失败：" + String(e?.message ?? e))
    } finally {
      clearTimeout(timer)
      await endCli(child)
      await dropDir(dir)
    }
  }
  const result = signIn().then((r) => {
    to(r.type === "success" ? "done" : "failed")
    setTimeout(site.close, linger).unref?.()
    return r
  })
  return auto("在打开的页面上用手机豆包扫码。登录后回到这里。", async (_, { signal: s } = {}) => {
    follow(s)
    return result
  }, { url: site.url, cancel: () => giveUp() })
}
