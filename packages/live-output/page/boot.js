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
  let port = DEFAULT_PORT
  let theme = ""
  let lang = ""
  let service = ""

  try {
    const t = await window.magpie?.ready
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
    const o = await window.magpie?.options?.get?.()
    const n = Number(o?.port)
    if (Number.isFinite(n) && n > 0) port = n
  } catch {}

  const q = new URLSearchParams()
  if (theme) q.set("theme", theme)
  if (lang) q.set("lang", lang)
  q.set("embed", "1")

  // WebKit does not report a failed navigation: if this document is still
  // alive after a few seconds, the jump never happened, so say so instead of
  // spinning forever.
  function armTimeout() {
    setTimeout(() => {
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
  }

  if (service) {
    armTimeout()
    location.replace(service.replace(/\/?$/, "/") + "?" + q.toString())
    return
  }

  const target = "http://127.0.0.1:" + port + "/?" + q.toString()
  if (!isLoopback(location.hostname)) {
    showRemote(port, target)
    return
  }
  armTimeout()
  location.replace(target)

  function L(zh, en) {
    return /^zh(?:-|$)/i.test(lang) && !/^zh-(tw|hk|mo|hant)\b/i.test(lang) ? zh : en
  }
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
