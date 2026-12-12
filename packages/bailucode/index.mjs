// magpie-bailucode — BAILU AI（白鹿）Open Platform as a magpie / OpenCode provider.
//
// API keys: https://bailucode.com/api_platform/#api-keys
// Gateway:  https://bailucode.com/openapi/v1
//
// One base, one Bearer key, three protocol faces (all verified against the
// live gateway with an invalid key — each answered 401 "invalid_api_key"
// instead of 404, so the route exists):
//
//   POST /openapi/v1/chat/completions   OpenAI Chat Completions
//   POST /openapi/v1/messages           Anthropic Messages
//   POST /openapi/v1/responses          OpenAI Responses
//   POST /openapi/v1/embeddings         OpenAI Embeddings
//   GET  /openapi/v1/models             the key's model list
//
// There is no per-key quota route on the gateway (every /usage, /billing,
// /key path answers 404 — the model faces are the whole surface). The quota
// the dashboard shows is account-scoped and lives behind the 白鹿通行证 session
// at https://bailucode.com/auth/, where the page carries it as `var S = {...}`.
// This plugin reads that page with a session you keep on disk, and reports the
// key's state when it has none.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFile, spawn } from "node:child_process"

const PROVIDER = "bailucode"
const PROVIDER_NAME = "BAILU（白鹿）"
const BASE = "https://bailucode.com/openapi/v1"
const KEY_PAGE = "https://bailucode.com/api_platform/#api-keys"
const PORTAL = "https://bailucode.com/auth/"
// The UA and the package's version are the same number.
const VERSION = (() => {
  try {
    const { version } = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"))
    return typeof version === "string" ? version : "0.0.0"
  } catch {
    return "0.0.0"
  }
})()

// A 白鹿通行证 cookie is kept in the account's metadata; a file is read only
// when the user names one via the sessionFile option (and BAILUCODE_SESSION
// works as an env override). There is no default file location: two accounts
// must never read one wallet.

// The SDK each protocol face is spoken with, as magpie names packages.
const PROTOCOLS = {
  openai: "@ai-sdk/openai-compatible",
  anthropic: "@ai-sdk/anthropic",
}

// Models the platform advertises publicly. They keep the provider usable
// before the key is added; GET /models replaces them once it answers. Numbers
// and capabilities are the ones GET /models answered on 2026-12-12, when
// bailu-apex-2.7 and yuyu-air had already been dropped from the platform.
const SEED_MODELS = [
  { id: "bailu-auto", name: "BaiLu Auto", context: 256000, output: 128000, vision: true, reasoning: false },
  { id: "bailu-2.9-preview", name: "BaiLu 2.9 Preview", context: 1048576, output: 65536, vision: true, reasoning: true },
  { id: "bailu-2.8", name: "BaiLu 2.8", context: 1000000, output: 128000, vision: true, reasoning: true },
  { id: "bailu-2.7", name: "BaiLu 2.7", context: 262144, output: 128000, vision: false, reasoning: true },
]

// GET /models still lists these, but POST /embeddings answers 404
// model_not_found for them (verified 2026-12-12; apex-embedding works). A
// model that cannot answer only puts a broken row in the picker.
const UNSERVED_MODELS = new Set(["bailu-embedding", "yuyu-embedding"])

const TIMEOUT = 20_000
const USAGE_TTL = 60_000
// A 403 here is not the key: Cloudflare answers an HTML challenge on exits it
// mistrusts (a foreign proxy, a datacenter IP) before the gateway sees the key.
const CLOUDFLARE_HINT = "BAILU 网关返回了 Cloudflare 验证页（不是 key 的问题）：让 bailucode.com 走直连，或换一个出口 IP"

// ---- helpers -----------------------------------------------------------------

function protocolOf(value) {
  return value === "anthropic" ? "anthropic" : "openai"
}

// A pasted address may be the bare host, /openapi, or the full /openapi/v1.
function normalizeBase(raw) {
  let value = typeof raw === "string" ? raw.trim() : ""
  if (!value) return BASE
  if (!/^https?:\/\//i.test(value)) value = "https://" + value
  value = value.replace(/\/+$/, "")
  if (/\/openapi\/v1$/i.test(value) || /\/v1$/i.test(value)) return value
  if (/\/openapi$/i.test(value)) return value + "/v1"
  try {
    const url = new URL(value)
    if (url.pathname === "" || url.pathname === "/") return url.origin + "/openapi/v1"
  } catch {
    return BASE
  }
  return value
}

// The platform says what a model is, one field at a time: `multimodal.vision`,
// `architecture.input_modalities`, `input_modalities` and `reasoning`. Each is
// read on its own, and a field the platform does not state falls back to the
// family name — a model is never assumed to be silent about everything just
// because it says nothing about one thing.
function said(value) {
  return typeof value === "boolean" ? value : undefined
}

function visionSaid(model) {
  if (!model || typeof model !== "object") return undefined
  const direct = said(model.multimodal?.vision) ?? said(model.vision)
  if (direct !== undefined) return direct
  const inputs = [
    ...(Array.isArray(model.architecture?.input_modalities) ? model.architecture.input_modalities : []),
    ...(Array.isArray(model.input_modalities) ? model.input_modalities : []),
    ...(Array.isArray(model.modalities?.input) ? model.modalities.input : []),
  ]
  return inputs.length ? inputs.includes("image") : undefined
}

function reasoningSaid(model) {
  if (!model || typeof model !== "object") return undefined
  const direct = said(model.reasoning)
  if (direct !== undefined) return direct
  if (model.reasoning && typeof model.reasoning === "object") {
    // `{supported_efforts: []}` is the platform saying this model does not
    // think; any other reasoning object is a model that does.
    if (Array.isArray(model.reasoning.supported_efforts)) return model.reasoning.supported_efforts.length > 0
    return true
  }
  return undefined
}

// An embedding is not a chat model: magpie drops a model from the chat picker
// when `capabilities.output.text` is false, and it must not claim tools or
// reasoning on the way out.
function isEmbedding(model, id) {
  if (/embedding/i.test(id)) return true
  const output = model?.architecture?.output_modalities
  return Array.isArray(output) && output.includes("embedding")
}

function modelEntry(model, base, npm) {
  const id = typeof model === "string" ? model : String(model?.id ?? model?.name ?? "")
  const name = (typeof model === "object" && (model.name || model.display_name)) || id
  const context =
    Number(typeof model === "object" && (model.context_length || model.context_window || model.context || model.max_context_tokens)) || 262144
  const output =
    Number(typeof model === "object" && (model.max_output_tokens || model.max_completion_tokens || model.max_tokens)) || 65536
  const embedding = isEmbedding(model, id)
  const vision = visionSaid(model) ?? // BAILU 2.8 / 2.9 are natively multimodal; older families are text-only unless told.
    /vision|vl\b|omni|2\.(?:8|9)/i.test(id)
  const reasoning = embedding ? false : reasoningSaid(model) ?? /2\.(?:7|8|9)|apex|think/i.test(id)
  const toolcall = typeof model?.toolcall === "boolean" ? model.toolcall : !embedding
  const input = vision ? ["text", "image"] : ["text"]
  return [
    id,
    {
      id,
      name,
      provider: { npm, api: base },
      // magpie reads ai-sdk v5 entries (limit.input, capabilities.*) and still
      // shims the v4 keys, which OpenCode reads. Emit both, in step.
      limit: { context, input: context, output },
      capabilities: {
        reasoning,
        toolcall,
        // magpie's imageSaid() wants a boolean, not a missing key: saying
        // "no image" out loud is what keeps a text model out of image chats.
        input: { text: true, image: vision },
        output: { text: !embedding },
      },
      reasoning,
      tool_call: toolcall,
      attachment: vision,
      modalities: { input, output: embedding ? [] : ["text"] },
    },
  ]
}

function seedEntries(base, npm) {
  return SEED_MODELS.map((model) => modelEntry(model, base, npm))
}

function modelIds(body) {
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
  return list.filter((item) => item && (typeof item === "string" || typeof item.id === "string" || typeof item.name === "string"))
}

function authError(status, body) {
  const said = typeof body?.error?.message === "string" ? body.error.message : typeof body?.message === "string" ? body.message : ""
  // Cloudflare answers an HTML page (not JSON) on exits it mistrusts, and it
  // does so with 400 as well as 403: a malformed key is enough to get one.
  const html = typeof body === "string" && body.trimStart().startsWith("<")
  const error = new Error(said || (html || status === 403 ? CLOUDFLARE_HINT : `HTTP ${status}`))
  error.status = status
  if (html) error.cloudflare = true
  return error
}

// ---- 白鹿通行证 quota (portal) --------------------------------------------------

// The portal embeds its wallet in the dashboard as `var S = {...}`. Find the
// object that follows the marker and take it whole: it is plain JSON, so a
// balanced-brace scan that respects strings is enough.
function extractJson(text, marker) {
  const at = typeof text === "string" ? text.indexOf(marker) : -1
  if (at < 0) return null
  const start = text.indexOf("{", at + marker.length - 1)
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{") depth++
    else if (ch === "}") {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

const fmtNum = (value) => (Number(value) || 0).toLocaleString("en-US")
const fmtCN = (value) => {
  const n = Number(value) || 0
  // the portal truncates: 318,500,000 reads "3.18 亿", not "3.19"
  if (n >= 1e8) return `${(Math.floor(n / 1e6) / 100).toFixed(2).replace(/\.?0+$/, "")} 亿`
  if (n >= 1e4) return `${(Math.floor(n / 1e3) / 10).toFixed(1).replace(/\.0$/, "")} 万`
  return fmtNum(n)
}

// "12月3日" on the dashboard is the API quota's reset day.
function resetsAtFrom(html, now = new Date()) {
  const match = typeof html === "string" ? html.match(/用量重置<\/dt>\s*<dd[^>]*>\s*(\d{1,2})月(\d{1,2})日/) : null
  if (!match) return undefined
  // the portal's day is Asia/Shanghai whatever this machine's clock is set to
  const shifted = new Date(now.getTime() + 8 * 3600_000)
  const month = Number(match[1])
  const day = Number(match[2])
  const build = (year) => Date.UTC(year, month - 1, day) - 8 * 3600_000
  let at = build(shifted.getUTCFullYear())
  if (at < now.getTime() - 24 * 3600_000) at = build(shifted.getUTCFullYear() + 1)
  return new Date(at).toISOString()
}

const PACK_LABELS = { anthropic: "Anthropic 协议 定向" }

// A number the page actually said, or nothing. `Number(x) || 0` turned a
// field that had been renamed into a confident "0 Credits, used 100%".
const numberOr = (value) => {
  if (value === null || value === undefined || value === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

// windows, as magpie draws them: `amount / limit unit · 已用 used%` is what the
// host composes for the card — `display` is never printed there, and the host's
// convention is amount = USED (its own providers send used, not remaining; the
// directed-pack row proves it: 0 used renders "0 / 20,000,000"). The host
// rounds the percent to one decimal, so a tiny share prints "0.0%"; that is
// the host's own rounding, and the NAME must stay fixed because magpie matches
// windows by name for quota history and account caps. Names never carry numbers.
// A row whose source fields are absent is left out: an unknown balance must
// not read as an empty one.

function quotaWindows(S, html, now = new Date()) {
  const windows = []
  const code = S?.code ?? {}
  const api = S?.api ?? {}

  const planRemain = numberOr(code.planRemain)
  const planQuota = numberOr(code.planQuota)
  const addonTokens = numberOr(code.addonTokens)
  if (planRemain !== undefined && planQuota !== undefined) {
    // The add-on is a token bucket, not credits on top of the plan: adding it
    // to `limit` would mix units and shrink the used share. The plan row stays
    // planQuota; the add-on rides in the display text only.
    const planUsed = Math.max(0, planQuota - planRemain)
    windows.push({
      name: "白鹿编码",
      used: planQuota > 0 ? Math.max(0, Math.min(100, (planUsed / planQuota) * 100)) : 0,
      amount: planUsed,
      limit: planQuota,
      display: `已用 ${fmtNum(planUsed)} / ${fmtNum(planQuota)} Credits（附加 ${fmtCN(addonTokens ?? 0)} Tokens）`,
      unit: "credits",
    })
  }

  const usedEff = numberOr(api.usedEff ?? api.used)
  const quotaEff = numberOr(api.quotaEff ?? api.quota)
  if (usedEff !== undefined && quotaEff !== undefined && quotaEff > 0) {
    const reset = resetsAtFrom(html, now)
    windows.push({
      name: "API 平台",
      used: Math.max(0, Math.min(100, (usedEff / quotaEff) * 100)),
      amount: usedEff,
      limit: quotaEff,
      display: quotaEff > 0 ? `已用 ${fmtNum(usedEff)} / ${fmtCN(quotaEff)} Tokens` : `已用 ${fmtNum(usedEff)} Tokens（额度 0）`,
      unit: "tokens",
      ...(reset ? { resetsAt: reset } : {}),
    })
  }

  for (const pack of Array.isArray(S?.packs) ? S.packs : []) {
    const total = numberOr(pack?.q)
    const used = numberOr(pack?.u)
    if (total === undefined || used === undefined || total <= 0) continue
    windows.push({
      name: PACK_LABELS[pack?.id] ?? `${pack?.id} 定向`,
      used: Math.max(0, Math.min(100, (used / total) * 100)),
      amount: used,
      limit: total,
      display: `已用 ${fmtNum(used)} / 共 ${fmtCN(total)} Tokens`,
      unit: "tokens",
      aside: true,
    })
  }
  return windows
}
// ---- signing in through a browser ----------------------------------------------

// Only bailucode.com's own cookies — exact domain matches. A plain suffix
// check (endsWith) would take a hostile page on `notbailucode.com` or
// `evil-bailucode.com`; matching the domain as a whole keeps them out while
// the portal's own cookies, Cloudflare's included, all ride along.
const cookieHeader = (cookies) =>
  (Array.isArray(cookies) ? cookies : [])
    .filter((c) => {
      if (!c || !c.name || !c.value) return false
      const domain = String(c.domain || "").replace(/^\./, "").toLowerCase()
      return domain === "bailucode.com" || domain.endsWith(".bailucode.com")
    })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ")

// The user's own browser comes first: the plugin option `browser` or
// BAILUCODE_CHROME_PATH, either the executable or the folder it sits in (a
// portable Chrome++ lives wherever it was unpacked, D:\…\Chrome++_beta\Chrome).
// Then, on Windows, the default browser for http when it is Chrome, Edge or
// Chromium: a portable one registers itself there and nowhere else. Then the
// usual install paths.
const BROWSER_FILES = ["chrome.exe", "msedge.exe", "chromium.exe", "chrome", "chromium"]
const DEFAULT_BROWSER = /^(chrome|msedge|chromium)\.exe$/i
const NO_BROWSER = "找不到 Chrome 或 Edge。便携版或装在别处的浏览器：在插件页 BAILU（白鹿）的「选项」里填 {\"browser\": \"chrome.exe 的完整路径\"}，或设环境变量 BAILUCODE_CHROME_PATH，再登录一次"

const statOf = (file) => {
  try {
    const st = fs.statSync(file)
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : null
  } catch {
    return null
  }
}

// The registry's open command for the default http handler. The output is
// UTF-8 so a path like D:\普通软件\… arrives whole on a Chinese Windows.
const DEFAULT_BROWSER_PROBE = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$choice = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction SilentlyContinue
if ($choice.ProgId) {
  $command = Get-ItemProperty ('Registry::HKEY_CLASSES_ROOT\' + $choice.ProgId + '\shell\open\command') -ErrorAction SilentlyContinue
  if ($command -and $command.'(default)') { $command.'(default)' }
}
`

const windowsDefaultBrowser = () =>
  new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", DEFAULT_BROWSER_PROBE],
      { encoding: "utf8", timeout: 15000, windowsHide: true },
      (error, stdout) => resolve(error ? null : String(stdout || "").trim() || null),
    )
  })

// `"D:\…\chrome.exe" --single-argument %1` → the executable.
function executableFromCommand(command) {
  const text = String(command ?? "").trim()
  const quoted = /^"([^"]+\.exe)"/i.exec(text)
  if (quoted) return quoted[1]
  return /^(.+?\.exe)(?:\s|$)/i.exec(text)?.[1]?.trim() || null
}

async function browserExecutables({ browser, platform = process.platform, env = process.env, stat = statOf, defaultBrowser = windowsDefaultBrowser } = {}) {
  const p = platform === "win32" ? path.win32 : path.posix
  const chosen = [browser, env.BAILUCODE_CHROME_PATH]
    .map((v) => (typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1").trim() : ""))
    .find(Boolean)
  if (chosen) {
    const kind = stat(chosen)
    if (kind === "file") return [chosen]
    if (kind === "dir") {
      const inside = BROWSER_FILES.map((name) => p.join(chosen, name))
      if (/\.app$/i.test(chosen)) inside.push(p.join(chosen, "Contents", "MacOS", p.basename(chosen).replace(/\.app$/i, "")))
      const found = inside.find((file) => stat(file) === "file")
      if (found) return [found]
      throw new Error(`设置的浏览器文件夹里没有 chrome.exe 或 msedge.exe：${chosen}`)
    }
    throw new Error(`设置的浏览器路径不存在：${chosen}`)
  }

  const found = []
  if (platform === "win32") {
    const fromDefault = executableFromCommand(await defaultBrowser())
    if (fromDefault && DEFAULT_BROWSER.test(p.basename(fromDefault))) found.push(fromDefault)
    const roots = [env["PROGRAMFILES"], env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean)
    for (const root of roots) {
      found.push(p.join(root, "Google", "Chrome", "Application", "chrome.exe"))
      found.push(p.join(root, "Microsoft", "Edge", "Application", "msedge.exe"))
    }
  } else {
    found.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
  }
  return [...new Set(found)].filter((file) => stat(file) === "file")
}

// Chrome++ (version.dll and chrome++.ini beside chrome.exe) starts Chrome a
// second time with --portable and exits, so the browser the plugin started is
// gone and the one left on screen is never closed. Given --portable itself it
// runs in place.
function browserArgs(executable, { dir, url, platform = process.platform, stat = statOf } = {}) {
  const p = platform === "win32" ? path.win32 : path.posix
  const portable = ["chrome++.ini", "version.dll"].some((marker) => stat(p.join(p.dirname(executable), marker)) === "file")
  return [
    ...(portable ? ["--portable"] : []),
    `--user-data-dir=${dir}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate",
    "--start-maximized",
    "--new-window",
    url,
  ]
}

// Chrome writes "<port>\n<websocket path>" into the profile once it listens.
const parseDevToolsPort = (text) => {
  const port = Number(String(text || "").split(/\r?\n/)[0])
  return Number.isInteger(port) && port > 0 ? port : null
}

async function cdpSession(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let target = null
  while (Date.now() < deadline) {
    try {
      const list = await (await fetchImplGlobal(`http://127.0.0.1:${port}/json/list`)).json()
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
      if (target) break
    } catch {}
    await new Promise((r) => setTimeout(r, 500))
  }
  if (!target) throw new Error("浏览器没有就绪（找不到调试目标）")

  const ws = new WebSocket(target.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  // A call must never hang past the socket: when the browser quits (or the
  // DevTools socket dies, or it sends a frame that is not JSON) every pending
  // promise is rejected, or browserSignIn's while-loop would block on
  // `await cdp.send(...)` forever — its own timeout never reached, the child
  // browser and the throwaway profile left on the machine.
  const failAll = (why) => {
    for (const settle of pending.values()) settle({ error: { message: why } })
    pending.clear()
  }
  ws.addEventListener("message", (event) => {
    let msg
    try {
      msg = JSON.parse(event.data)
    } catch {
      return
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  })
  ws.addEventListener("close", () => failAll("浏览器的调试连接已断开"))
  ws.addEventListener("error", () => failAll("浏览器的调试连接出错"))
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("连不上浏览器的调试端口（打开超时）")), timeoutMs)
    ws.addEventListener("open", () => {
      clearTimeout(timer)
      resolve()
    })
    ws.addEventListener("error", () => {
      clearTimeout(timer)
      reject(new Error("连不上浏览器的调试端口"))
    })
  })
  const send = (method, params = {}, { timeoutMs: per = 15000 } = {}) =>
    new Promise((resolve, reject) => {
      const myId = ++id
      const timer = setTimeout(() => {
        pending.delete(myId)
        reject(new Error(`浏览器没有回应 ${method}（${per / 1000}s 超时）`))
      }, per)
      pending.set(myId, (msg) => {
        clearTimeout(timer)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      })
      try {
        ws.send(JSON.stringify({ id: myId, method, params }))
      } catch (error) {
        clearTimeout(timer)
        pending.delete(myId)
        reject(error)
      }
    })
  return {
    send,
    close: () => {
      failAll("浏览器的调试连接已关闭")
      try {
        ws.close()
      } catch {}
    },
  }
}

const fetchImplGlobal = (...args) => globalThis.fetch(...args)

// The dashboard's own usage numbers come from check_session: credits_used,
// api_tokens_used and the directed packs are live there, where the page's
// embedded wallet lags (it showed api.used = 0 after a million tokens).
async function portalSession(cookie, fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl("https://bailucode.com/api/auth", {
    method: "POST",
    headers: {
      cookie,
      "user-agent": `magpie-bailucode/${VERSION}`,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "check_session" }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok || !body?.success || !body?.user) {
    const error = new Error(body?.message || `check_session 失败（HTTP ${res.status}）`)
    error.status = res.status
    throw error
  }
  return body.user
}

// windows straight from the session: what the portal itself calls 已用.
function sessionWindows(user) {
  const n = (value) => {
    if (value === null || value === undefined || value === "") return undefined
    const x = Number(value)
    return Number.isFinite(x) ? x : undefined
  }
  const pct = (used, limit) => (limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : used > 0 ? 100 : 0)
  const windows = []

  const planUsed = n(user?.credits_used), planQuota = n(user?.credits_quota)
  if (planUsed !== undefined && planQuota !== undefined) {
    windows.push({
      name: "白鹿编码",
      used: pct(planUsed, planQuota),
      amount: planUsed,
      limit: planQuota,
      display: `已用 ${fmtNum(planUsed)} / ${fmtNum(planQuota)} Credits`,
      unit: "credits",
    })
  }
  const addon = n(user?.credits_addon_remaining), addonUsed = n(user?.credits_addon_consumed)
  if (addon !== undefined) {
    windows.push({
      name: "附加 Credits",
      used: pct(addonUsed ?? 0, (addonUsed ?? 0) + addon),
      amount: addonUsed ?? 0,
      limit: (addonUsed ?? 0) + addon,
      display: `已用 ${fmtNum(addonUsed ?? 0)} / 共 ${fmtNum((addonUsed ?? 0) + addon)} Credits`,
      unit: "credits",
      aside: true,
    })
  }

  const apiUsed = n(user?.api_tokens_used), apiQuota = n(user?.api_tokens_quota)
  if (apiUsed !== undefined && apiQuota !== undefined) {
    windows.push({
      name: "API 平台",
      used: pct(apiUsed, apiQuota),
      amount: apiUsed,
      limit: apiQuota,
      display: apiQuota > 0 ? `已用 ${fmtNum(apiUsed)} / ${fmtCN(apiQuota)} Tokens` : `已用 ${fmtNum(apiUsed)} Tokens（额度 0）`,
      unit: "tokens",
    })
  }

  let packs = user?.api_directed_packs
  if (typeof packs === "string") {
    try {
      packs = JSON.parse(packs)
    } catch {
      packs = null
    }
  }
  for (const [id, pack] of Object.entries(packs || {})) {
    const total = n(pack?.q), used = n(pack?.u)
    // q=0 with u>0 is the portal saying the pack is spent: that must show, so
    // only a pack without numbers (or without usage at all) is skipped.
    if (total === undefined || used === undefined) continue
    if (total <= 0 && !(used > 0)) continue
    if (total <= 0 && used > 0) {
      windows.push({
        name: PACK_LABELS[id] ?? `${id} 定向`,
        used: 100,
        amount: used,
        limit: 0,
        display: `已用 ${fmtNum(used)} Tokens（额度 0）`,
        unit: "tokens",
        aside: true,
      })
      continue
    }
    windows.push({
      name: PACK_LABELS[id] ?? `${id} 定向`,
      used: pct(used, total),
      amount: used,
      limit: total,
      display: `已用 ${fmtNum(used)} / 共 ${fmtCN(total)} Tokens`,
      unit: "tokens",
      aside: true,
    })
  }
  return windows
}
// The signed-in dashboard page, read-only. `var S = {...}` is its wallet.
async function portalWallet(cookie, fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl(PORTAL, {
    method: "GET",
    headers: {
      cookie,
      "user-agent": `magpie-bailucode/${VERSION}`,
      accept: "text/html,application/xhtml+xml",
      "accept-language": "zh-CN,zh;q=0.9",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (res.status >= 300 && res.status < 400) {
    const error = new Error("白鹿通行证会话已过期")
    error.expired = true
    throw error
  }
  if (!res.ok) {
    const error = new Error(res.status === 403 ? CLOUDFLARE_HINT : `门户返回 HTTP ${res.status}`)
    if (res.status === 403) error.cloudflare = true
    throw error
  }
  const html = await res.text()
  const wallet = extractJson(html, "var S = ")
  if (!wallet) {
    const error = new Error("门户页面里没有额度数据（页面可能改版，或会话只读到了登录页）")
    error.expired = /id="email"|发送验证码/.test(html)
    throw error
  }
  const email = typeof wallet.seed === "string" && wallet.seed.includes("@") ? wallet.seed : wallet?.pw?.email
  return { wallet, html, email }
}

// Opens the portal in a throwaway Chrome profile, waits for the person to
// finish the email sign-in there, and hands back the session cookie the
// browser then holds. Nothing is typed by the plugin.
async function browserSignIn({ log, timeoutMs = 5 * 60_000, profileDir, browser, url = `${PORTAL}login?return_url=%2Fauth%2F` }) {
  const executables = await browserExecutables({ browser })
  if (!executables.length) throw new Error(NO_BROWSER)
  // One throwaway profile per sign-in: reusing a fixed directory would keep
// the previous account's cookies and sign the next person straight into it.
const owned = !profileDir
const dir = profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "magpie-bailucode-browser-"))
fs.mkdirSync(dir, { recursive: true })
  for (const file of ["DevToolsActivePort", "SingletonLock"]) {
    try {
      fs.rmSync(path.join(dir, file), { force: true })
    } catch {}
  }

  let child = null
  let cdp = null
  const closeBrowser = async () => {
    try {
      cdp?.close()
    } catch {}
    try {
      child?.kill()
    } catch {}
    await new Promise((r) => setTimeout(r, 300))
  }

  try {
    log(`用这个浏览器登录：${executables[0]}`)
    child = spawn(executables[0], browserArgs(executables[0], { dir, url }), {
      stdio: "ignore",
      detached: false,
    })
    child.on("error", (error) => log(`浏览器启动失败：${error.message}`))
    // A Chrome++ without --portable (or a user-closed window) exits early:
    // say so and stop the wait loop, which would otherwise sit out the full
    // five minutes talking to a socket nobody answers.
    let browserGone = false
    child.on("exit", () => {
      browserGone = true
      cdp?.close()
    })

    const portFile = path.join(dir, "DevToolsActivePort")
    const deadline = Date.now() + 30_000
    let port = null
    while (Date.now() < deadline && !port) {
      if (browserGone) throw new Error("浏览器提前退出了（便携版没带 --portable？或窗口被手动关闭）；请重试登录")
      try {
        port = parseDevToolsPort(fs.readFileSync(portFile, "utf8"))
      } catch {}
      if (!port) await new Promise((r) => setTimeout(r, 300))
    }
    if (!port) throw new Error("浏览器没有给出调试端口")

    cdp = await cdpSession(port)
    await cdp.send("Network.enable")

    const until = Date.now() + timeoutMs
    let lastNote = ""
    let probed = 0
    while (Date.now() < until) {
      if (browserGone) throw new Error("浏览器提前退出了（便携版没带 --portable？或窗口被手动关闭）；请重试登录")
      const { cookies } = await cdp.send("Network.getAllCookies")
      const header = cookieHeader(cookies)
      // Poll the portal only once bailucode itself has set a cookie: the login
      // page alone would otherwise mean a full GET of the portal every 2s for
      // five minutes — ~150 hits, a Cloudflare challenge waiting to happen.
      if (header) {
        probed++
        const reachable = await portalWallet(header).catch((error) => ({ error }))
        if (reachable && !reachable.error) {
          log(`浏览器登录完成，已拿到通行证会话（探测 ${probed} 次）`)
          return { cookie: header, wallet: reachable.wallet, html: reachable.html }
        }
        const note = reachable?.error?.cloudflare ? "浏览器还在过 Cloudflare 验证" : reachable?.error?.message || ""
        if (note && note !== lastNote) {
          lastNote = note
          log(`还在等登录完成：${note}`)
        }
      }
      const waited = Math.round((timeoutMs - (until - Date.now())) / 1000)
      if (waited > 0 && waited % 20 < 2) {
        const here = await cdp.send("Runtime.evaluate", { expression: "location.href", returnByValue: true }).catch(() => null)
        log(`等了 ${waited}s，浏览器停在 ${here?.result?.value || "?"}`)
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
    throw new Error("等待登录超时（5 分钟）")
  } finally {
    await closeBrowser()
    if (owned) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      } catch {}
    }
  }
}

// The portal's own key API: full keys for the signed-in account, and creating
// one when the account has none.
async function portalKeys(cookie, fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl("https://bailucode.com/api/api_keys", {
    method: "POST",
    headers: { cookie, "user-agent": `magpie-bailucode/${VERSION}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ action: "get_keys" }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok || !body?.success) {
    const error = new Error(body?.message || `读取密钥失败（HTTP ${res.status}）`)
    error.status = res.status
    return { error }
  }
  return { keys: Array.isArray(body.keys) ? body.keys : [] }
}

// A disabled key is not a key: the account has none, and one gets created.
const keyUsable = (k) =>
  !!k && typeof k.api_key_full === "string" && k.api_key_full.startsWith("sk-") && (k.is_active === 1 || k.is_active === true)
const workingKey = (keys) => (Array.isArray(keys) ? keys : []).find(keyUsable) ?? null

async function portalCreateKey(cookie, name = "magpie", fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl("https://bailucode.com/api/api_keys", {
    method: "POST",
    headers: { cookie, "user-agent": `magpie-bailucode/${VERSION}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ action: "create_key", key_name: name }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok || !body?.success) throw new Error(body?.message || `创建密钥失败（HTTP ${res.status}）`)
  const full = body?.key?.api_key_full ?? body?.api_key_full ?? body?.keys?.[0]?.api_key_full
  if (!full) throw new Error("创建成功但没有拿到密钥原文")
  return String(full)
}

// 门户的「今日可领」：签到 + 两项定向额度。每一项都要 Cap 人机验证的 ticket，
// 没有 ticket 服务端直接回「请先完成人机验证」，所以这里只在有 ticket（或已经领过）时才动手。
const CLAIMS = {
  checkin: { url: "https://bailucode.com/api/auth", action: "claim_daily_checkin", label: "白鹿编码签到" },
  anthropic: { url: "https://bailucode.com/api/api_keys", action: "claim_anthropic_promo", label: "Anthropic 协议定向" },
  openclaw: { url: "https://bailucode.com/api/api_keys", action: "claim_openclaw_promo", label: "白鹿 API 总额度补充" },
}

// tokens per credit, as the portal itself states it: a claim whose reward is
// in tokens and whose line quotes credits ("+3,500 Credits"). 0 when unknown.
// The credits a claim quotes in its own line (" +3,500 Credits · 签到额度 "),
// read straight off the portal's words. `null` when the line quotes no credits
// — a "+500 万 Tokens" pack, or a claim with no line at all — and then nothing
// is added: a token count is not a credit count.
function creditsInSub(sub) {
  const match = /\+\s*([\d.,]+)\s*(k|K|M|万|亿)?\s*Credits/i.exec(String(sub || ""))
  if (!match) return null
  const n = Number(match[1].replace(/[,，]/g, ""))
  if (!Number.isFinite(n)) return null
  if (match[2] === "万") return n * 10_000
  if (match[2] === "亿") return n * 100_000_000
  if (match[2] === "k" || match[2] === "K") return n * 1_000
  if (match[2] === "M") return n * 1_000_000
  return n
}

// 门户按北京时间的自然日发这份额度。
function nextPortalMidnight(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 3600_000)
  const day = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + 1))
  return new Date(day.getTime() - 8 * 3600_000).toISOString()
}

async function claimOne(cookie, target, ticket, fetchImpl = fetchImplGlobal) {
  const body = { action: target.action, ...(ticket ? { captcha_ticket: ticket } : {}) }
  const res = await fetchImpl(target.url, {
    method: "POST",
    headers: { cookie, "user-agent": `magpie-bailucode/${VERSION}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return { status: res.status, data }
}
// ---- the plugin --------------------------------------------------------------

export async function BailucodeAuthPlugin({ client, magpie } = {}, options = {}) {
  const log = (message) => {
    try {
      client?.app?.log?.({ body: { service: "bailucode", level: "info", message } })
    } catch {}
  }
  // The host's globalThis.fetch already applies magpie's routing: the global
  // proxy, the provider's own proxy, a provider set to direct, LAN bypasses.
  // node:https with agent:false would skip all of that, so it is gone.
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : (...args) => globalThis.fetch(...args)
  const signInWithBrowser = typeof options.browserSignIn === "function" ? options.browserSignIn : browserSignIn
  const usageCache = new Map()
  const lastGood = new Map()

  const metaOf = (auth) => auth?.metadata ?? {}
  const baseOf = (auth) => normalizeBase(metaOf(auth).baseURL || options.baseURL || auth?.baseURL || BASE)
  const protocolOfAuth = (auth) => protocolOf(metaOf(auth).protocol || options.protocol)
  const npmOf = (auth) => PROTOCOLS[protocolOfAuth(auth)]
  const headersOf = (auth) => ({
    accept: "application/json",
    "user-agent": `magpie-bailucode/${VERSION}`,
    ...(options.headers ?? {}),
    ...(metaOf(auth).headers ?? {}),
  })

  async function listModels(base, key, headers) {
    const res = await fetchImpl(`${base}/models`, {
      method: "GET",
      headers: { ...headers, authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const text = await res.text()
    let body = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
    if (!res.ok) {
      const error = authError(res.status, body)
      if (typeof body === "string" && body.trimStart().startsWith("<") && res.status === 403) error.cloudflare = true
      throw error
    }
    return modelIds(body)
  }

  // The 白鹿通行证 session belongs to the account it was signed in on: the
  // browser route stores it in that account's own metadata. A file or an env
  // var is read only when the user names it, so two accounts never trade one
  // machine's session (and a pasted key never shows someone else's wallet).
  function readSession(auth) {
    if (options.session === false) return null
    const kept = auth?.metadata?.session
    if (typeof kept === "string" && kept.trim()) return kept.trim()
    if (typeof options.session === "string" && options.session.trim()) return options.session.trim()
    if (typeof process.env.BAILUCODE_SESSION === "string" && process.env.BAILUCODE_SESSION.trim()) {
      return process.env.BAILUCODE_SESSION.trim()
    }
    if (typeof options.sessionFile === "string" && options.sessionFile.trim()) {
      try {
        const text = fs.readFileSync(options.sessionFile, "utf8").trim()
        if (text) return text
      } catch {}
    }
    return null
  }

  // Only when the user asked for a file. The browser route keeps its session
  // in the account's metadata; the files it used to write are what let two
  // accounts read one wallet.
  function saveSession(cookie) {
    if (typeof options.sessionFile !== "string" || !options.sessionFile.trim()) return
    const file = options.sessionFile
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, cookie + "\n", { mode: 0o600 })
      fs.chmodSync(file, 0o600)
      log(`通行证会话已写入 ${file}（0600）`)
    } catch (error) {
      log(`会话没能落盘：${error?.message || error}`)
    }
  }
  const authHook = {
    provider: PROVIDER,
    async loader(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "api" || !auth.key) return {}
      return { baseURL: baseOf(auth), apiKey: auth.key, headers: headersOf(auth) }
    },
    methods: [
      {
        type: "api",
        label: "BAILU API key（https://bailucode.com/api_platform/#api-keys）",
        placeholder: "sk-…",
        // 只要 key：地址默认就是官网网关，不再多问一次。
        // 要换网关（镜像/自建）用插件选项：magpie plugin options magpie-bailucode '{"baseURL":"…"}'
        prompts: [],
      },
      {
        // 贴 Cookie 的登录方式：额度与签到都靠它，key 仍然是必填的那一枚。
        type: "api",
        label: "API key + 通行证 Cookie（显示额度、可签到）",
        placeholder: "sk-…",
        prompts: [
          {
            type: "password",
            key: "session",
            message: "粘贴通行证 Cookie: 打开 https://bailucode.com/auth/ → 浏览器 F12 → Network → 刷新 → 第一条 auth/ 请求 → Request Headers 的 Cookie 整行",
            placeholder: "session_token=…; PHPSESSID=…",
          },
        ],
      },
      {
        type: "oauth",
        label: "浏览器登录白鹿通行证（自动取 key + 显示额度）",
        // magpie 的 oauth 约定：authorize 先交回一个会话（url/instructions/callback），
        // 真正的等待与取 key 都在 callback 里完成，最后答 { type: "success", key }。
        authorize: async () => ({
          url: `${PORTAL}login?return_url=%2Fauth%2F`,
          instructions: "在打开的浏览器里用邮箱验证码登录，插件会自己接住并取回你的 API key",
          method: "auto",
          opened: true,
          callback: async () => {
            // 浏览器登录永远是浏览器登录：插件级 {"session"} / BAILUCODE_SESSION /
            // sessionFile 属于配置它的那个账号，不能拿来给新账号发 key（复核 point 1）。
            let jar = null
            if (!jar) {
              const opened = await signInWithBrowser({ log, browser: options.browser, timeoutMs: Number(options.loginTimeoutMs) || 5 * 60_000 })
              jar = opened.cookie
            }
            const found = await portalKeys(jar, fetchImpl)
            if (found.error) throw found.error
            let key = workingKey(found.keys)?.api_key_full
            if (key) {
              log("门户里已有可用 key，直接复用")
            } else {
              key = await portalCreateKey(jar, "magpie", fetchImpl)
              log("门户里没有可用 key，已新建一枚 magpie key")
            }
            saveSession(jar)
            return { type: "success", key, metadata: { browser: "chrome", session: jar } }
          },
        }),
      },
    ],
    // magpie 的卡片：有通行证会话就报额度，没有就只报 key 是否被网关接受。
    async usage(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "api" || !auth.key) return null
      const base = baseOf(auth)
      const key = String(auth.key)
      const session = readSession(auth)
      const scope = `${base}|${key.slice(-8)}|${session ? "session" : "key"}`
      const hit = usageCache.get(scope)
      if (hit && Date.now() - hit.at < Number(options.usageTtlMs ?? USAGE_TTL)) return hit.value

      let value
      if (session) {
        try {
          const { wallet, html, email } = await portalWallet(session, fetchImpl)
          const pageWindows = quotaWindows(wallet, html)
          // check_session is the live figure; the page wallet lags behind it
          // (it read 0 used after a million tokens). A page that answers is
          // therefore only a last resort for a session that never answered at
          // all, and the card says so instead of quietly showing stale rows.
          let windows = []
          let note = ""
          try {
            windows = sessionWindows(await portalSession(session, fetchImpl))
          } catch (error) {
            note = `实时额度没读到（${error?.message || error}）`
            log(`BAILU: check_session failed — ${error?.message || error}`)
          }
          if (!windows.length && !lastGood.has(scope) && pageWindows.length) {
            windows = pageWindows
            note = `${note ? note + "；" : ""}下面这组来自门户页面的钱包，会滞后`
          }
          value = {
            plan: "白鹿通行证",
            windows,
            ...(email ? { user: String(email) } : {}),
            // 「额度未开通」比「字段读不到」更具体，先报它；只有它不成立时
            // 才说页面可能改版。
            ...(wallet?.api?.ok === false
              ? { error: "API 额度当前不可用（门户显示未开通或已停用）" }
              : note && windows.length
                ? { error: note }
                : windows.length
                  ? {}
                  : {
                      error: `${note ? note + "；" : ""}门户的额度字段读不到（页面可能改版），不敢当成 0 显示`,
                    }),
          }
          log(`BAILU: quota read — ${windows.length} window(s)`)
        } catch (error) {
          value = error?.expired
            ? {
                plan: "白鹿通行证",
                error: `通行证会话已过期：重新跑一次「浏览器登录白鹿通行证」即可（会话按账号保存，不写全局文件）`,
              }
            : error?.cloudflare
              ? { plan: "白鹿通行证", error: CLOUDFLARE_HINT }
              : { plan: "白鹿通行证", error: error?.message || "读不到门户额度" }
          log(`BAILU: quota failed — ${error?.message || error}`)
        }
      } else {
        try {
          const ids = await listModels(base, auth.key, headersOf(auth))
          value = { plan: "BAILU Open Platform", windows: [], ...(ids.length ? {} : { error: "key 看不到任何模型" }) }
          log(`BAILU: key accepted, ${ids.length} model(s) visible`)
        } catch (error) {
          value =
            error?.cloudflare
              ? { plan: "BAILU Open Platform", error: CLOUDFLARE_HINT }
              : error?.status === 401 || error?.status === 403
                ? { plan: "BAILU Open Platform", error: `API key 无效或已过期，去 ${KEY_PAGE} 重新生成` }
                : { plan: "BAILU Open Platform", error: error?.message || "无法访问 BAILU 网关" }
        }
      }
      if (value?.windows?.length) {
        lastGood.set(scope, value)
      } else if (value?.error && lastGood.has(scope)) {
        // 读出错了：保留上次成功的三行，并在错误里写明那是旧读数
        const prev = lastGood.get(scope)
        const at = new Date().toLocaleTimeString("zh-CN", { hour12: false })
        value = { ...prev, error: `${value.error}（显示的是 ${at} 之前那次成功的读数）` }
      }
      usageCache.set(scope, { at: Date.now(), value })
      return value
    },
    // magpie 的签到钩子（契约抄自 host 源码）：
    // outcome: claimed | done | ineligible | inactive | captcha | failed,
    // 另有 credit / streak / message / until（厂商自己的一天什么时候翻）。
    async checkin(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "api" || !auth.key) return { outcome: "ineligible", message: "还没有登录" }
      const jar = readSession(auth)
      if (!jar) return { outcome: "ineligible", message: "没有通行证会话：先走一次「浏览器登录」" }
      const midnight = nextPortalMidnight()
      let wallet
      try {
        wallet = (await portalWallet(jar, fetchImpl)).wallet
      } catch (error) {
        return { outcome: "failed", message: error?.message || "读不到门户", until: midnight }
      }
      const claims = Array.isArray(wallet?.claims) ? wallet.claims : []
      if (!claims.length) return { outcome: "failed", message: "门户没有给出今日可领项", until: midnight }
      const pending = claims.filter((c) => !c.claimed && CLAIMS[c.id])
      if (!pending.length) return { outcome: "done", message: "今天三项都已领取", until: midnight }
      const ticket = String(options.captchaTicket || process.env.BAILUCODE_CAPTCHA || "").trim()
      const done = []
      const refused = [] // the portal would not take it from here; a person can
      const failed = [] // the request itself broke
      // The portal quotes the unit in each claim's own line (`+3,500 Credits`,
      // `+500 万 Tokens`) while `reward` is always tokens. `credit` is read
      // from the line, so a token figure is never counted as credits and a
      // claim that quotes no unit adds nothing.
      let credit = 0
      for (const claim of pending) {
        const target = CLAIMS[claim.id]
        let data
        let status = 0
        try {
          ;({ status, data } = await claimOne(jar, target, ticket, fetchImpl))
        } catch (error) {
          failed.push(target.label + "（" + (error?.message || error) + "）")
          continue
        }
        // 门户挂了 / 限流 / 回了空 body：这是「下次再试」，不是「要人去点」
        if (status >= 500 || status === 429 || data == null) {
          failed.push(target.label + "（HTTP " + status + "）")
          continue
        }
        if (data?.success || data?.already_claimed) {
          const quote = String(claim.sub || "").split("·")[0].trim()
          done.push(target.label + (data?.already_claimed ? "已领" : quote ? " " + quote : ""))
          if (!data?.already_claimed) {
            const quoted = creditsInSub(claim.sub)
            if (quoted !== null) credit += quoted
            // a "+N Tokens" pack, or a line with no unit: nothing to add
          }
          continue
        }
        // 门户既可能要求人机验证，也可能直接回「不认这个 action」——两种都不该
        // 被插件替它解释成「已领」或「关闭」；只记下原话，让人到门户去点。
        refused.push(target.label + "：" + String(data?.message || "领取被拒").trim())
      }
      usageCache.clear()
      const tail = [
        refused.length ? "其余需要在门户点一次（" + PORTAL + "）：" + refused.join("；") : "",
        failed.length ? "失败：" + failed.join("；") : "",
      ]
        .filter(Boolean)
        .join("；")
      if (done.length) {
        return { outcome: "claimed", message: tail ? done.join(" · ") + "；" + tail : done.join(" · "), credit, until: midnight }
      }
      if (refused.length) {
        return { outcome: "captcha", message: "门户没有接受这次领取（" + refused.join("；") + "）。到 " + PORTAL + " 点一次对应项，magpie 随后会读到结果", until: midnight }
      }
      return { outcome: "failed", message: tail || "领取没有结果", until: midnight }
    },
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      const was = cfg.provider[PROVIDER] ?? {}
      const npm = PROTOCOLS[protocolOf(options.protocol)]
      const base = normalizeBase(options.baseURL || was.api || BASE)
      // `...was` last: what the user already configured (their npm, their api,
      // their name) survives this refresh. The seeds and the fresh gateway are
      // only the base a previous run built on, never a downgrade of it.
      cfg.provider[PROVIDER] = {
        ...was,
        ...(was.name === undefined ? { name: PROVIDER_NAME } : {}),
        ...(was.npm === undefined ? { npm } : {}),
        ...(was.api === undefined ? { api: base } : {}),
        // magpie shows the provider's website next to its card and form; the
        // key page is the only address worth linking here.
        ...(was.website === undefined ? { website: KEY_PAGE } : {}),
        models: {
          ...Object.fromEntries(seedEntries(base, npm)),
          ...(was.models ?? {}),
        },
      }
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const base = baseOf(auth) || provider?.api || BASE
        const npm = npmOf(auth)
        if (auth?.type === "api" && auth.key) {
          try {
            const found = (await listModels(base, auth.key, headersOf(auth))).filter(
              (model) => !UNSERVED_MODELS.has(String(model?.id ?? model)),
            )
            if (found.length) return Object.fromEntries(found.map((model) => modelEntry(model, base, npm)))
            log("BAILU: the key's model list came back empty; keeping the known list")
          } catch (error) {
            log(`BAILU: model list failed — ${error?.message || error}`)
          }
        }
        const known = (Array.isArray(metaOf(auth).models) ? metaOf(auth).models : []).filter(
          (model) => !UNSERVED_MODELS.has(String(model?.id ?? model)),
        )
        if (known.length) return Object.fromEntries(known.map((model) => modelEntry(model, base, npm)))
        return provider?.models ?? Object.fromEntries(seedEntries(base, npm))
      },
    },

    auth: authHook,

    // Cloudflare challenges clients that lie about being a browser: a
    // "Chrome/131" UA over a non-browser TLS stack gets an HTML 403, while an
    // honest client UA reaches the gateway (verified against the live site).
    // Keep every request carrying this UA, whatever the SDK would send.
    "chat.headers": async (input, output) => {
      // magpie calls every plugin's chat.headers for every provider's request:
      // without this guard, Cursor/Kiro/Qoder requests would go out with this
      // plugin's user agent and accept header.
      const owner = input?.model?.providerID ?? input?.provider?.info?.id ?? input?.provider?.id
      if (owner !== PROVIDER) return
      try {
        output.headers ??= {}
        output.headers["user-agent"] = `magpie-bailucode/${VERSION}`
        output.headers.accept ??= "application/json"
        Object.assign(output.headers, options.headers ?? {})
      } catch {}
    },
  }
}

// for tests
export const _internal = {
  PROVIDER,
  PROVIDER_NAME,
  BASE,
  KEY_PAGE,
  PROTOCOLS,
  SEED_MODELS,
  normalizeBase,
  modelEntry,
  seedEntries,
  modelIds,
  protocolOf,
  extractJson,
  quotaWindows,
  resetsAtFrom,
  fmtCN,
  cookieHeader,
  sessionWindows,
  portalSession,
  cdpSession,
  workingKey,
  parseDevToolsPort,
  browserExecutables,
  browserArgs,
  executableFromCommand,
  NO_BROWSER,
}