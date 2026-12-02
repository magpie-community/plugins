import { resolveServiceBase } from "./client.mjs"

;(async () => {
  let port = 3497
  let dark = null
  let lang = ""
  let service = ""
  try {
    const theme = await window.magpie?.ready
    if (theme && typeof theme.dark === "boolean") dark = theme.dark
    if (theme?.lang) lang = String(theme.lang)
  } catch {}
  const zh = /^zh(?:-|$)/i.test(lang) && !/^zh-(tw|hk|mo|hant)\b/i.test(lang)
  if (zh) {
    document.documentElement.lang = "zh-CN"
    const message = document.getElementById("msg")
    if (message) message.textContent = "正在打开 Cache TTL…"
  }
  try {
    const address = window.magpie?.service
    if (typeof address === "string" && address) service = address
  } catch {}
  try {
    const options = await window.magpie?.options?.get?.()
    if (options && Number(options.port) > 0) port = Number(options.port)
  } catch {}
  const query = new URLSearchParams()
  if (dark !== null) query.set("theme", dark ? "dark" : "light")
  if (lang) query.set("lang", lang)
  query.set("embed", "1")
  const base = resolveServiceBase(service, location.href, port)
  for (const [key, value] of query) base.searchParams.set(key, value)
  location.replace(base.href)
})()
