(async () => {
  const DEFAULT_PORT = 3518
  const bar = document.getElementById("bar")
  const msg = document.getElementById("msg")
  let port = DEFAULT_PORT
  let service = ""
  let failure = ""

  const setBar = (percent, bad = false) => {
    if (bar) bar.style.width = `${percent}%`
    if (bar?.parentElement) bar.parentElement.classList.toggle("bad", bad)
  }
  const say = (text, bad = false) => {
    if (msg) msg.textContent = text
    if (msg) msg.classList.toggle("bad", bad)
  }

  setBar(18)
  try {
    await window.magpie?.ready
  } catch (error) {
    failure = String(error?.message || error)
  }
  try {
    const options = await window.magpie?.options?.get?.()
    const value = Number(options?.port)
    if (Number.isInteger(value) && value > 0 && value < 65536) port = value
  } catch {
    // Use the declared default.
  }
  const candidate = window.magpie?.service
  if (typeof candidate === "string" && /^https?:\/\//.test(candidate)) service = candidate

  if (failure) {
    setBar(45, true)
    say(`桥接未响应：${failure}，正在打开本机服务…`, true)
  } else {
    setBar(72)
    say(service ? "正在打开看板服务…" : "正在打开本机看板…")
  }

  const target = new URL(service || `http://127.0.0.1:${port}/`)
  const go = document.getElementById("go")
  if (go) go.setAttribute("content", `0;url=${target.href}`)
  setTimeout(() => location.replace(target.href), 250)
})()
