// The page magpie shows in its window is sandboxed: its CSP is connect-src
// 'none', so it cannot fetch, and it cannot even check whether the plugin's
// service is up. The one thing it may do is navigate itself, so it goes
// straight to the loopback service the plugin starts, carrying the window's
// theme and language so the interface matches magpie instead of guessing.
//
// The port is the plugin option `port` (default 3499); index.mjs reads the
// same value, so the two always agree. When magpie web serves the window from
// another machine, 127.0.0.1 would be that machine, not the one running the
// plugin: the bridge's magpie.service is magpie's own forwarding path, and it
// wins whenever it is offered.
(async () => {
  const DEFAULT_PORT = 3499
  // The window answers the bridge's hello itself; nothing here may wait on it
  // forever. A frame that outlived its window (a page hash from a magpie that
  // has since restarted, a window that let its webview go) would otherwise sit
  // on "Opening…" for good: no navigation, and no retry either, because the
  // retry is armed after these asks.
  const BRIDGE_MS = 1500
  let port = DEFAULT_PORT
  let theme = ""
  let lang = ""
  let service = ""

  // index.html's meta refresh is the last resort for a boot script that never
  // runs at all (blocked, or a document served without it). Reaching this line
  // means it did, and the retry below says more than a silent jump would, so
  // the meta refresh steps aside.
  const go = document.getElementById("go")
  if (go) go.setAttribute("content", "86400")

  function L(zh, en) {
    return /^zh(?:-|$)/i.test(lang) && !/^zh-(tw|hk|mo|hant)\b/i.test(lang) ? zh : en
  }

  // WebKit does not report a failed navigation: if this document is still
  // alive after a few seconds, the jump never happened, so say so instead of
  // spinning forever. Armed before the bridge is asked, so a window that never
  // answers still leaves the reader something to press.
  const timer = setTimeout(() => {
    const said = document.getElementById("said")
    if (!said || document.getElementById("retry")) return
    said.textContent = L(
      "没有连上本地服务（127.0.0.1:" + port + "）。插件可能还没启动，点重试。",
      "The local service at 127.0.0.1:" + port + " did not answer. It may still be starting; try again."
    )
    const btn = document.createElement("button")
    btn.id = "retry"
    btn.type = "button"
    btn.textContent = L("重试", "Retry")
    btn.addEventListener("click", () => location.reload())
    said.parentNode.appendChild(btn)
  }, 6000)

  // the answer, or nothing once the deadline passes: the defaults stand
  const inTime = (asked, ms) =>
    Promise.race([
      Promise.resolve(asked).catch(() => undefined),
      new Promise((r) => setTimeout(() => r(undefined), ms))
    ])

  try {
    const t = await inTime(window.magpie?.ready, BRIDGE_MS)
    if (t) {
      if (typeof t.dark === "boolean") theme = t.dark ? "dark" : "light"
      if (t.lang) lang = String(t.lang)
    }
  } catch {}
  try {
    const s = window.magpie?.service
    if (typeof s === "string" && /^https?:\/\//.test(s)) service = s
  } catch {}
  try {
    const o = await inTime(window.magpie?.options?.get?.(), BRIDGE_MS)
    const n = Number(o?.port)
    if (Number.isFinite(n) && n > 0) port = n
  } catch {}

  const q = new URLSearchParams()
  if (theme) q.set("theme", theme)
  if (lang) q.set("lang", lang)
  q.set("embed", "1")

  if (service) {
    location.replace(service.replace(/\/?$/, "/") + "?" + q.toString())
    return
  }

  const target = "http://127.0.0.1:" + port + "/?" + q.toString()
  if (!isLoopback(location.hostname)) {
    // the SSH forward is what this reader needs, not a retry
    clearTimeout(timer)
    showRemote(port, target)
    return
  }
  location.replace(target)
})()

function isLoopback(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "")
  return h === "" || h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h)
}

// magpie web, opened from another computer: the service only listens on the
// magpie host's 127.0.0.1, so explain the SSH forward and let the user go on
// once it is in place.
function showRemote(port, target) {
  const said = document.getElementById("said")
  if (!said) return
  const host = location.hostname.replace(/^\[|\]$/g, "")
  said.textContent = ""
  const p = (text) => {
    const el = document.createElement("p")
    el.textContent = text
    said.appendChild(el)
    return el
  }
  p("The service listens on 127.0.0.1:" + port + " on the machine running magpie; this browser cannot reach it directly.")
  p("Forward the port from this computer, then continue:")
  const code = p("ssh -N -L " + port + ":127.0.0.1:" + port + " <user>@" + host)
  code.style.fontFamily = "ui-monospace, Menlo, Consolas, monospace"
  const go = document.createElement("button")
  go.type = "button"
  go.textContent = "Continue"
  go.addEventListener("click", () => location.replace(target))
  said.appendChild(go)
}
