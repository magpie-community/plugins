import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, realpathSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, posix, win32 } from "node:path"

// Local browser sign-in: a private Chromium-family browser profile, read
// through CDP.
// The API key and console session are both obtained without asking for a password.
const ID = "agnes"
const BASE = "https://apihub.agnes-ai.com/v1"
const PLATFORM = "https://platform-backend.agnes-ai.com/api"
const LOGIN = "https://platform.agnes-ai.com/login?redirect=%2Fsettings%2FapiKeys"
// Agnes's China site (plugins#1858): accounts of its own at platform.agnes-ai.cn
// (email sign-in only), models at api.agnes-ai.cn, the base URL the China
// docs (www.agnes-ai.cn/en/docs/overview) name. apihub.agnes-ai.cn is not
// it: that host runs the international New API build (x-new-api-version
// master-f4f6e0a8…, as apihub.agnes-ai.com), api.agnes-ai.cn the China
// one (master-cn-…), so a China key is refused there. Its console has no
// /user/subscription, so it is a provider of its own, served by an API key:
// the international console's browser sign-in and plan endpoints are not
// assumed to exist there.
const CN = {
  id: "agnes-cn",
  name: "Agnes 中国站",
  base: "https://api.agnes-ai.cn/v1",
  console: "https://platform.agnes-ai.cn",
}
// The China console's own sign-in, localStorage.token (a JWT), is what the
// international provider asks for as its console token; pasted as the
// China key it is never sent anywhere, and the account says what to paste.
const CONSOLE_TOKEN = /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/
const NOT_A_KEY =
  "That is the console's sign-in token (localStorage.token), not an API key: " +
  "create a key on platform.agnes-ai.cn's API 密钥 page (settings/apiKeys) and sign in with it"
// New API's unlimited key reads as this many units on its billing endpoint.
const UNLIMITED = 100000000
const activeChrome = new Set()
process.once("exit", () => {
  for (const child of activeChrome) {
    try {
      child.kill("SIGKILL")
    } catch {}
  }
})

const MODELS = {
  "agnes-3.0-flash": {
    name: "Agnes 3.0 Flash",
    context: 524288,
    output: 65536,
    image: true,
    reasoning: true,
    cost: { input: 0.05, output: 0.15, cache_read: 0.005 },
  },
  "agnes-2.5-flash": {
    name: "Agnes 2.5 Flash",
    context: 524288,
    output: 65536,
    image: true,
    reasoning: true,
    cost: { input: 0.05, output: 0.15, cache_read: 0.005 },
  },
  "agnes-2.5-pro": {
    name: "Agnes 2.5 Pro",
    context: 1048576,
    output: 65536,
    image: true,
    reasoning: true,
    cost: { input: 0.45, output: 0.9, cache_read: 0.045 },
  },
  "agnes-2.5-pro-beta": {
    name: "Agnes 2.5 Pro Beta",
    context: 1048576,
    output: 65536,
    image: true,
    reasoning: true,
    cost: { input: 0.1, output: 0.3, cache_read: 0.01 },
  },
}

// site is CN for agnes-cn: the same model ids and limits, but no prices,
// since Agnes's USD list prices are the international site's.
function modelRow(id, runtime = false, site = null) {
  const known = MODELS[id]
  const image = known?.image === true
  const reasoning = known?.reasoning ?? false
  const row = {
    ...(runtime ? { id, providerID: site?.id ?? ID } : {}),
    name: known?.name ?? id,
    limit: { context: known?.context ?? 0, output: known?.output ?? 0 },
    reasoning,
    tool_call: true,
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    ...(known?.cost && !site ? { cost: known.cost } : {}),
  }
  if (!runtime) return row
  return {
    ...row,
    api: { id, url: site?.base ?? BASE, npm: "@ai-sdk/openai-compatible" },
    status: "active",
    headers: {},
    options: {},
    capabilities: {
      temperature: true,
      reasoning,
      attachment: image,
      toolcall: true,
      input: { text: true, image },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    variants: {},
    free: false,
  }
}

const DEPRECATED = new Set(["agnes-2.0-flash", "agnes-2.5-pro-alpha"])
const isTextModel = (id) =>
  !/^agnes-(?:image|video)-/i.test(id) && !DEPRECATED.has(id.toLowerCase())

async function accountModels(fetchImpl, key, base = BASE) {
  return await fetchImpl(`${base}/models`, {
    headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  })
}

/** The browser's display name for a select prompt: Chrome/Edge/Chromium/Brave. */
function browserName(path) {
  const base = String(path ?? "").split(/[\\/]/).pop() ?? ""
  const stem = base.replace(/\.exe$/i, "")
  // macOS names the executable after the app ("Microsoft Edge"), Windows uses
  // msedge.exe: match both, and keep "knowledge" from reading as Edge.
  const lower = stem.toLowerCase()
  if (lower === "msedge" || /(^|[^a-z])edge([^a-z]|$)/.test(lower)) return "Edge"
  if (lower.includes("chromium")) return "Chromium"
  if (lower.includes("brave")) return "Brave"
  if (lower.includes("chrome")) return "Chrome"
  return stem
}

/** Select options: realpath-deduplicate, then label by browser name (suffix collisions). */
function browserSelectEntries(paths) {
  const seen = new Set()
  const installs = new Set()
  const entries = []
  for (const p of paths) {
    let real = p
    try { real = realpathSync(p) } catch {}
    const key = real || p
    if (seen.has(key)) continue
    seen.add(key)
    const label = browserName(p)
    // One install can have more than one entry point (Brave's /usr/bin
    // wrapper and its own binary in /opt/brave.com/brave): the same browser
    // in the same directory is one choice, not two same-named ones.
    const cut = Math.max(real.lastIndexOf("/"), real.lastIndexOf("\\"))
    const install = `${label}\u0000${cut >= 0 ? real.slice(0, cut) : real}`
    if (installs.has(install)) continue
    installs.add(install)
    entries.push({ value: p, hint: p, label })
  }
  const counts = new Map()
  for (const e of entries) counts.set(e.label, (counts.get(e.label) ?? 0) + 1)
  const used = new Map()
  for (const e of entries) {
    if ((counts.get(e.label) ?? 0) > 1) {
      const n = (used.get(e.label) ?? 0) + 1
      used.set(e.label, n)
      e.label = e.label + " " + n
    }
  }
  return entries
}

function createPlugin({
  fetchImpl = globalThis.fetch,
  openChrome = openChromeSession,
  // test hook: the browsers this machine has, in place of the real lookup
  browserList,
} = {}) {
  async function platform(path, token, { method = "GET" } = {}) {
    let res
    try {
      res = await fetchImpl(`${PLATFORM}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          "x-user-language": "en-US",
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      })
    } catch (error) {
      return { error: error?.cause?.code || error?.message || "network error" }
    }
    if (res.status === 401 || res.status === 403) return { lapsed: true }
    if (!res.ok) return { error: `HTTP ${res.status}` }
    let body
    try {
      body = await res.json()
    } catch {
      return { error: "Agnes sent no JSON" }
    }
    if (body?.code === 401 || body?.code === 403) return { lapsed: true }
    if (body?.code === 404) return { missing: true }
    if (body?.code !== 200) return { error: body?.message || `code ${body?.code ?? "unknown"}` }
    return { data: body.data }
  }

  async function usage(getAuth) {
    const auth = await getAuth()
    if (!apiKeyOf(auth)) return {}
    const token = consoleTokenOf(auth)
    if (!token) {
      return {
        plan: "Agnes API",
        windows: [],
        error:
          "Agnes plan usage needs the console token from platform.agnes-ai.com; add one to this account",
        signIn: "kept",
      }
    }
    const profile = keyProfileOf(auth)
    if (profile !== "plan") {
      return await balanceOnlyUsage(
        token,
        profile,
        platform,
        auth.type === "oauth",
      )
    }

    const refused =
      auth.type === "oauth"
        ? "Agnes session was refused; sign in again"
        : "Agnes console token was refused; sign in again and paste a new token"
    const [legacyResult, agentResult] = await Promise.all([
      platform("/user/subscription", token),
      platform("/user/agentplan/subscription", token),
    ])
    if (legacyResult.lapsed || agentResult.lapsed) {
      return {
        plan: "Agnes API",
        windows: [],
        error: refused,
        signIn: "kept",
      }
    }

    let creditsResult = null
    if (agentResult.data) creditsResult = await platform("/user/agentplan/credits", token)
    if (creditsResult?.lapsed) {
      return {
        plan: "Agnes API",
        windows: [],
        error: refused,
        signIn: "kept",
      }
    }

    const legacy = legacyResult.data
    const agent = agentResult.data
    const credits = creditsResult?.data
    const windows = [...legacyWindows(legacy), ...agentWindows(agent, credits)]
    const planNames = [agentPlanName(agent), legacyPlanName(legacy)].filter(Boolean)
    const errors = []
    if (legacyResult.error) errors.push(`Token Plan usage couldn't be read: ${legacyResult.error}`)
    if (agentResult.error) errors.push(`Agent Plan usage couldn't be read: ${agentResult.error}`)
    if (creditsResult?.error) {
      errors.push(`Agent Plan credits couldn't be read: ${creditsResult.error}`)
    }

    return {
      plan: planNames.join(" + ") || "Agnes API",
      ...(vendorTime(agent?.current_period_end ?? legacy?.current_period_end)
        ? { until: vendorTime(agent?.current_period_end ?? legacy?.current_period_end) }
        : {}),
      ...(renewalOf(agent, legacy) ? { renew: renewalOf(agent, legacy) } : {}),
      windows,
      ...(errors.length ? { error: errors.join("; ") } : {}),
      signIn: "kept",
    }
  }

  /** 浏览器选择 prompt 的 options：本机真实存在的浏览器（Chrome 优先）。 */
  const browserSelectOptions = (() => {
    try {
      const list = browserList ? browserList() : browserCandidates()
      if (Array.isArray(list) && list.length) return browserSelectEntries(list)
    } catch {
      /* no candidate list -> no options; browserAuthorize's error is the real message */
    }
    return undefined
  })()

  // One browser -> no prompt: the host draws a button per option and would
  // only offer the single choice again. Two or more -> the user picks which
  // one; none -> the host maps a select prompt's options list, and
  // browserAuthorize's "not found" error is the message worth showing.
  const browserPrompt = Array.isArray(browserSelectOptions) && browserSelectOptions.length >= 2
    ? [{ type: "select", key: "browser", message: "Which browser should open for the sign-in?", options: browserSelectOptions }]
    : []

  async function browserAuthorize(profile, chosenBrowser) {
    const browser = typeof chosenBrowser === "string" && chosenBrowser.trim() ? chosenBrowser.trim() : undefined
    const session = await openChrome(LOGIN, { browser })
    return {
      url: "",
      instructions:
        "Sign in to Agnes in the browser window that just opened. Magpie will finish automatically.",
      method: "auto",
      opened: true,
      callback: async () => {
        try {
          const token = await session.token(5 * 60 * 1000)
          if (!token) {
            return {
              type: "failed",
              error: "Agnes sign-in timed out; start it again",
            }
          }
          const self = await platform("/user/self", token)
          if (self.lapsed) {
            try {
              await session.evaluate('localStorage.removeItem("token")')
            } catch {}
            return {
              type: "failed",
              error: "Agnes session expired; sign in again",
            }
          }
          const key =
            profile === "plan"
              ? await revealApiKey(token, platform)
              : await revealProfileKey(token, profile, platform)
          return {
            type: "success",
            refresh: "",
            access: key,
            expires: 0,
            consoleToken: token,
            accountId: profileLabel(profile),
            source: "browser",
            keyProfile: profile,
          }
        } catch (error) {
          return {
            type: "failed",
            error: String(error?.message ?? error).slice(0, 500),
          }
        } finally {
          await session.close()
        }
      },
    }
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      const was = cfg.provider[ID] ?? {}
      cfg.provider[ID] = {
        name: "Agnes",
        npm: "@ai-sdk/openai-compatible",
        api: BASE,
        ...was,
        models: {
          ...Object.fromEntries(Object.keys(MODELS).map((id) => [id, modelRow(id)])),
          ...(was.models ?? {}),
        },
      }
    },

    auth: {
      provider: ID,
      methods: [
        {
          type: "oauth",
          label: "Agnes browser sign-in (plan key)",
          prompts: browserPrompt,
          authorize: (inputs) => browserAuthorize("plan", inputs?.browser),
        },
        {
          type: "oauth",
          label: "Agnes browser sign-in (personal key)",
          prompts: browserPrompt,
          authorize: (inputs) => browserAuthorize("default", inputs?.browser),
        },
        {
          type: "oauth",
          label: "Agnes browser sign-in (enterprise key)",
          prompts: browserPrompt,
          authorize: (inputs) => browserAuthorize("enterprise", inputs?.browser),
        },
        {
          type: "api",
          label: "Agnes API key",
          placeholder: "cpk-…",
          prompts: [
            {
              type: "select",
              key: "keyProfile",
              message: "Key type (which usage card it should show)",
              options: [
                { label: "Plan key (Token/Agent Plan)", value: "plan" },
                { label: "Personal API key", value: "default" },
                { label: "Enterprise API key", value: "enterprise" },
              ],
            },
            {
              type: "text",
              key: "consoleToken",
              message: "Agnes console token (paste to show plan usage; leave empty to skip)",
              placeholder: "localStorage.token after signing in at platform.agnes-ai.com",
            },
          ],
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth()
        const key = apiKeyOf(auth)
        if (!key) return {}
        return { baseURL: BASE, apiKey: key }
      },
      usage,
    },

    provider: {
      id: ID,
      models: (provider, { auth } = {}) => liveModels(fetchImpl, provider, auth),
    },
  }
}

// The account's live text models from GET {base}/models; site is CN for
// agnes-cn and null for the international provider.
async function liveModels(fetchImpl, provider, auth, site = null) {
  const key = apiKeyOf(auth)
  if (!key) return provider?.models ?? {}
  let res
  try {
    res = await accountModels(fetchImpl, key, site?.base ?? BASE)
  } catch {
    return provider?.models ?? {}
  }
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(`Agnes refused this API key (HTTP ${res.status})`), {
      signIn: "expired",
    })
  }
  if (!res.ok) return provider?.models ?? {}
  let body
  try {
    body = await res.json()
  } catch {
    throw new Error("Agnes sent no model list")
  }
  if (
    !Array.isArray(body?.data) ||
    body.data.some((model) => typeof model?.id !== "string" || !model.id)
  ) {
    throw new Error("Agnes sent no model list")
  }
  const ids = [...new Set(body.data.map((model) => model.id).filter(isTextModel))]
  return Object.fromEntries(ids.map((id) => [id, modelRow(id, true, site)]))
}

// agnes-cn: Agnes's China site with a pay-as-you-go API key from
// platform.agnes-ai.cn. Its usage card shows what the key itself can read,
// the OpenAI-style billing routes api.agnes-ai.cn answers (New API's
// /v1/dashboard/billing/subscription and /usage), and stays quiet, with no
// error, when they give nothing usable.
function createChinaPlugin({ fetchImpl = globalThis.fetch } = {}) {
  const consoleToken = (key) => CONSOLE_TOKEN.test(key)

  async function billing(path, key) {
    try {
      const res = await fetchImpl(`${CN.base}${path}`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      })
      if (!res.ok) return null
      const body = await res.json()
      return body && typeof body === "object" ? body : null
    } catch {
      return null
    }
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      const was = cfg.provider[CN.id] ?? {}
      cfg.provider[CN.id] = {
        name: CN.name,
        npm: "@ai-sdk/openai-compatible",
        api: CN.base,
        ...was,
        models: {
          ...Object.fromEntries(Object.keys(MODELS).map((id) => [id, modelRow(id, false, CN)])),
          ...(was.models ?? {}),
        },
      }
    },

    auth: {
      provider: CN.id,
      methods: [
        {
          type: "api",
          label: "Agnes 中国站 API key",
          placeholder: "API 密钥 page of platform.agnes-ai.cn (not localStorage.token)",
        },
      ],
      async loader(getAuth) {
        const key = apiKeyOf(await getAuth())
        if (!key || consoleToken(key)) return {}
        return { baseURL: CN.base, apiKey: key }
      },
      async usage(getAuth) {
        const key = apiKeyOf(await getAuth())
        if (!key) return {}
        if (consoleToken(key)) {
          return { plan: "API key", windows: [], error: NOT_A_KEY, signIn: "expired" }
        }
        const [subscription, used] = await Promise.all([
          billing("/dashboard/billing/subscription", key),
          billing("/dashboard/billing/usage", key),
        ])
        const balance = keyBalanceText(subscription, used)
        return {
          plan: "API key",
          ...(balance ? { balance } : {}),
          windows: [],
          signIn: "kept",
        }
      },
    },

    provider: {
      id: CN.id,
      models: async (provider, { auth } = {}) => {
        if (consoleToken(apiKeyOf(auth))) {
          throw Object.assign(new Error(NOT_A_KEY), { signIn: "expired" })
        }
        return liveModels(fetchImpl, provider, auth, CN)
      },
    },
  }
}

// keyBalanceText is what is left on a New API key or account: the total its
// subscription route reports (hard_limit_usd, remaining plus used) less the
// used amount its usage route reports (total_usage, in hundredths). Both
// are in the site's own unit, which the routes don't name, so no currency
// is shown. An unlimited key, or anything missing or odd, gives "".
function keyBalanceText(subscription, used) {
  const total = number(subscription?.hard_limit_usd)
  const spent = number(used?.total_usage)
  if (total === null || spent === null || total < 0 || spent < 0) return ""
  if (total >= UNLIMITED) return ""
  const left = Math.max(0, total - spent / 100)
  return left.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export const AgnesPlugin = async () => createPlugin()
export const AgnesCNPlugin = async () => createChinaPlugin()
export const _internal = {
  createPlugin,
  createChinaPlugin,
  CN,
  keyBalanceText,
  MODELS,
  BASE,
  PLATFORM,
  modelRow,
  isTextModel,
  legacyWindows,
  agentWindows,
  apiKeyOf,
  keyProfileOf,
  profileLabel,
  consoleTokenOf,
  revealApiKey,
  revealProfileKey,
  balanceText,
  browserArgs,
  browserProfileDir,
  browserName,
  browserCandidatePaths,
  browserCandidates,
  findBrowser,
  cdpEvaluate,
  cdpTarget,
  openChromeSession,
  waitForBrowserToken,
  vendorTime,
}

function apiKeyOf(auth) {
  if (auth?.type === "api" && typeof auth.key === "string") return auth.key.trim()
  if (auth?.type === "oauth" && typeof auth.access === "string") return auth.access.trim()
  return ""
}

function keyProfileOf(auth) {
  const profile = auth?.keyProfile ?? auth?.metadata?.keyProfile
  if (profile === "plan" || profile === "default" || profile === "enterprise") {
    return profile
  }
  const key = apiKeyOf(auth)
  if (/^(?:cpk|apk)-/i.test(key)) return "plan"
  return ""
}

function profileLabel(profile) {
  if (profile === "default") return "Agnes Personal"
  if (profile === "enterprise") return "Agnes Enterprise"
  return "Agnes Plan"
}

function consoleTokenOf(auth) {
  const value = auth?.consoleToken ?? auth?.metadata?.consoleToken
  if (typeof value !== "string") return ""
  return value.trim().replace(/^Bearer\s+/i, "")
}

async function revealApiKey(token, platform) {
  const agent = await platform("/user/agentplan/subscription", token)
  if (agent?.data) {
    const reveal = await platform("/user/agentplan/key/reveal", token, { method: "POST" })
    if (reveal?.data?.key) return reveal.data.key
  }
  const legacy = await platform("/user/subscription/key/reveal", token, { method: "POST" })
  if (legacy?.data?.key) return legacy.data.key
  const agentAgain = await platform("/user/agentplan/key/reveal", token, { method: "POST" })
  if (agentAgain?.data?.key) return agentAgain.data.key
  throw new Error(
    "Agnes reported no plan API key; use the API key sign-in for a free account",
  )
}

async function revealProfileKey(token, profile, platform) {
  const list = await platform(`/token?key_profile=${encodeURIComponent(profile)}`, token)
  const items = Array.isArray(list?.data?.items) ? list.data.items : []
  const active = items.find(
    (item) => item && item.status === 1 && Number.isInteger(item.id),
  )
  if (!active) {
    throw new Error(`Agnes has no active ${profile} API key; create one in the platform first`)
  }
  const revealed = await platform(`/token/${active.id}/key`, token, { method: "POST" })
  if (!revealed?.data?.key) {
    throw new Error(`Agnes could not reveal the ${profile} API key`)
  }
  return revealed.data.key
}

async function balanceOnlyUsage(token, profile, platform, browser) {
  const result = await platform("/user/balance", token)
  if (result.lapsed) {
    return {
      plan: profile === "enterprise" ? "Enterprise API key" : "Personal API key",
      windows: [],
      error: browser
        ? "Agnes session was refused; sign in again"
        : "Agnes console token was refused; sign in again and paste a new token",
      signIn: "kept",
    }
  }
  const balance = balanceText(result.data)
  return {
    plan: profile === "enterprise" ? "Enterprise API key" : "Personal API key",
    ...(balance ? { balance } : {}),
    windows: [],
    ...(result.error ? { error: `Agnes balance couldn't be read: ${result.error}` } : {}),
    signIn: "kept",
  }
}

function browserArgs(profile, port, url) {
  return [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-background-mode",
    "--new-window",
    url,
  ]
}

function browserProfileDir(env = process.env, platform = process.platform) {
  if (env.AGNES_PROFILE) return env.AGNES_PROFILE
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || env.APPDATA || tmpdir(), "magpie", "agnes-browser")
  }
  return join(
    env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"),
    "magpie",
    "agnes-browser",
  )
}

/**
 * 本机 Chromium 系浏览器的标准安装位置，按平台列出（Chrome 优先）。
 * 只构造路径，存不存在由调用方查——测试可以在 Linux 上注入各平台的 env。
 */
function browserCandidatePaths(platform = process.platform, env = process.env) {
  const path = platform === "win32" ? win32 : posix
  const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || ""
  const app = (name) => path.join("/Applications", `${name}.app/Contents/MacOS/${name}`)
  if (platform === "darwin") {
    return [
      app("Google Chrome"),
      app("Microsoft Edge"),
      app("Chromium"),
      app("Brave Browser"),
      home && path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
      home && path.join(home, "Applications/Brave Browser.app/Contents/MacOS/Brave Browser"),
    ]
  }
  if (platform === "win32") {
    const pf = env.PROGRAMFILES || ""
    const pf86 = env["PROGRAMFILES(X86)"] || ""
    const local = env.LOCALAPPDATA || ""
    return [
      pf && path.join(pf, "Google/Chrome/Application/chrome.exe"),
      pf86 && path.join(pf86, "Google/Chrome/Application/chrome.exe"),
      local && path.join(local, "Google/Chrome/Application/chrome.exe"),
      pf && path.join(pf, "Microsoft/Edge/Application/msedge.exe"),
      pf86 && path.join(pf86, "Microsoft/Edge/Application/msedge.exe"),
      pf && path.join(pf, "BraveSoftware/Brave-Browser/Application/brave.exe"),
      pf86 && path.join(pf86, "BraveSoftware/Brave-Browser/Application/brave.exe"),
      local && path.join(local, "BraveSoftware/Brave-Browser/Application/brave.exe"),
    ]
  }
  return [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "/usr/bin/microsoft-edge",
    "/usr/bin/brave-browser",
    "/usr/bin/brave",
    "/opt/brave.com/brave/brave",
  ]
}

/** 本机真实存在的候选浏览器（Chrome 优先，与 findBrowser 同序）；供 select prompt 用。 */
function browserCandidates(platform = process.platform, env = process.env, { exists = existsSync } = {}) {
  if (env.AGNES_BROWSER && exists(env.AGNES_BROWSER)) return [env.AGNES_BROWSER]
  const seen = new Set()
  return browserCandidatePaths(platform, env).filter((path) => path && exists(path) && !seen.has(path) && seen.add(path))
}

function findBrowser(platform = process.platform, env = process.env, options) {
  return browserCandidates(platform, env, options)[0] ?? ""
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

async function cdpTarget(port, targetPrefix = "https://platform.agnes-ai.com/") {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1200),
    })
    if (!res.ok) return null
    const list = await res.json()
    return (
      list.find(
        (target) =>
          target?.type === "page" &&
          typeof target.url === "string" &&
          target.url.startsWith(targetPrefix) &&
          target.webSocketDebuggerUrl,
      ) ?? null
    )
  } catch {
    return null
  }
}

function cdpEvaluate(
  webSocketUrl,
  expression,
  timeout = 3000,
  WebSocketImpl = globalThis.WebSocket,
) {
  return new Promise((resolve, reject) => {
    let ws
    try {
      ws = new WebSocketImpl(webSocketUrl)
    } catch (error) {
      reject(error)
      return
    }
    const timer = setTimeout(() => {
      try {
        ws.close()
      } catch {}
      reject(new Error("CDP timed out"))
    }, timeout)
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      )
    }
    ws.onerror = () => {
      clearTimeout(timer)
      reject(new Error("CDP connection failed"))
    }
    ws.onmessage = (event) => {
      let message
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (message.id !== 1) return
      clearTimeout(timer)
      try {
        ws.close()
      } catch {}
      if (message.error) {
        reject(new Error(message.error.message || "CDP evaluation failed"))
        return
      }
      if (message.result?.exceptionDetails) {
        const details = message.result.exceptionDetails
        const text =
          details.exception?.description ||
          details.exception?.value ||
          details.text ||
          "CDP evaluation failed"
        reject(Object.assign(new Error(String(text)), { fatal: true }))
        return
      }
      resolve(message.result?.result?.value)
    }
  })
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    child.once("exit", () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

// Chrome can report a transient SecurityError while the login page is loading.
async function waitForBrowserToken(
  evaluate,
  timeoutMs,
  { isActive = () => true, pollMs = 750, fatalGraceMs = 4000 } = {},
) {
  const deadline = Date.now() + timeoutMs
  let lastFatalText = ""
  let fatalSince = 0
  while (Date.now() < deadline && isActive()) {
    try {
      const value = await evaluate('localStorage.getItem("token")')
      if (typeof value === "string" && value.trim()) return value.trim()
      lastFatalText = ""
      fatalSince = 0
    } catch (error) {
      if (error?.fatal) {
        const text = String(error.message ?? error)
        const now = Date.now()
        if (text !== lastFatalText) {
          lastFatalText = text
          fatalSince = now
        } else if (now - fatalSince >= fatalGraceMs) {
          throw error
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  if (lastFatalText) throw new Error(lastFatalText)
  return ""
}

async function openChromeSession(
  url,
  {
    targetPrefix = "https://platform.agnes-ai.com/",
    profileDir = browserProfileDir(),
    browser = findBrowser(),
  } = {},
) {
  if (!browser) {
    throw new Error(
      "Chrome, Edge, Chromium or Brave was not found; set AGNES_BROWSER or use the API key sign-in",
    )
  }
  const port = await freePort()
  const profile = profileDir
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  try {
    chmodSync(profile, 0o700)
  } catch {}
  const child = spawn(browser, browserArgs(profile, port, url), {
    stdio: "ignore",
    detached: false,
  })
  activeChrome.add(child)
  let closed = false
  let exited = false
  let spawnError = ""
  child.once("error", (error) => {
    spawnError = String(error?.message ?? error)
    exited = true
  })
  child.once("exit", () => {
    exited = true
  })
  let closing = null
  const session = {
    profilePath: profile,
    close,
    evaluate,
    async token(timeoutMs) {
      const token = await waitForBrowserToken(evaluate, timeoutMs, {
        isActive: () => !closed && !exited,
      })
      if (spawnError) throw new Error(`The browser failed to start: ${spawnError}`)
      return token
    },
  }
  async function evaluate(expression) {
    const target = await cdpTarget(port, targetPrefix)
    if (!target?.webSocketDebuggerUrl) return null
    return await cdpEvaluate(target.webSocketDebuggerUrl, expression)
  }
  function close() {
    if (closing) return closing
    closed = true
    closing = (async () => {
      activeChrome.delete(child)
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGTERM")
        } catch {}
        await waitForExit(child, 2000)
      }
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL")
        } catch {}
        await waitForExit(child, 1000)
      }
    })()
    return closing
  }
  return session
}

function number(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function usedPercent(used, limit, given) {
  if (typeof given === "number" && Number.isFinite(given)) return given
  if (used === null || !limit || limit <= 0) return null
  return Math.max(0, (used / limit) * 100)
}

function amountText(value) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 })
}

function balanceText(data) {
  if (!data || typeof data !== "object") return ""
  const minor = number(data.available_total_minor) ?? number(data.total_minor)
  if (minor === null) return ""
  const currency = typeof data.currency === "string" && data.currency.trim()
    ? data.currency.trim().toUpperCase()
    : "USD"
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(minor / 100)
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`
  }
}

function windowOf({ name, used, limit, unit, reset, display, aside }) {
  const amount = used === null ? 0 : Math.max(0, used)
  const total = limit === null ? 0 : Math.max(0, limit)
  return {
    name,
    ...(used === null ? { used: null } : { used: usedPercent(amount, total) }),
    ...(reset ? { resetsAt: reset } : {}),
    ...(display ? { display } : {}),
    amount,
    limit: total,
    unit,
    ...(aside ? { aside: true } : {}),
  }
}

function legacyWindows(data) {
  const usage = data?.usage
  if (!usage || typeof usage !== "object") return []
  const definitions = [
    ["text_generation", "windowed", "Text · 5 hours", "requests", false],
    ["text_generation", "weekly", "Text · weekly", "requests", false],
    ["image_generation", "daily", "Images · daily", "images", true],
    ["video_generation", "daily", "Video seconds · daily", "seconds", true],
  ]
  const out = []
  for (const [kind, period, name, unit, aside] of definitions) {
    const raw = usage[kind]?.[period]
    if (!raw || typeof raw !== "object") continue
    const used = number(raw.used)
    const limit = number(raw.limit)
    const amount = used ?? 0
    const total = limit ?? 0
    out.push({
      ...windowOf({
        name,
        used,
        limit,
        unit,
        reset: vendorTime(raw.reset_at),
        aside,
        display:
          used !== null && limit !== null
            ? `${amountText(amount)} / ${amountText(total)} ${unit}`
            : "",
      }),
      used: usedPercent(amount, total, raw.usage_pct),
    })
  }
  return out
}

function agentWindows(subscription, credits) {
  if (!subscription || !credits || typeof credits !== "object") return []
  const out = []
  const quota =
    number(credits.plan_quota_credits) ?? number(subscription.monthly_credits)
  const planBalance = number(credits.plan_balance_credits)
  if (quota !== null && quota > 0) {
    const used = planBalance === null ? 0 : Math.max(0, quota - planBalance)
    out.push({
      name: "Monthly credits",
      used: usedPercent(used, quota),
      resetsAt: vendorTime(subscription.current_period_end),
      display: `${amountText(used)} / ${amountText(quota)} credits`,
      amount: used,
      limit: quota,
      unit: "credits",
    })
  }
  const windowUsed = number(credits.window_used_credits)
  const windowLimit = number(credits.window_limit_credits)
  if (windowUsed !== null && windowLimit !== null && windowLimit > 0) {
    out.push({
      name: "5-hour window",
      used: usedPercent(windowUsed, windowLimit),
      display: `${amountText(windowUsed)} / ${amountText(windowLimit)} credits`,
      amount: windowUsed,
      limit: windowLimit,
      unit: "credits",
    })
  }
  const pack = number(credits.pack_balance_credits)
  if (pack !== null) {
    out.push({
      name: "Purchased credits",
      balance: Math.max(0, pack),
      display: `${amountText(pack)} credits`,
      unit: "credits",
      aside: true,
    })
  }
  return out
}

function legacyPlanName(data) {
  const name = typeof data?.plan_name === "string" ? data.plan_name.trim() : ""
  return name ? `${name} (Token Plan)` : ""
}

function agentPlanName(data) {
  const name =
    (typeof data?.tier_name === "string" && data.tier_name.trim()) ||
    (typeof data?.tier_code === "string" && data.tier_code.trim()) ||
    ""
  return name ? `${name} (Agent Plan)` : ""
}

function renewalOf(agent, legacy) {
  if (agent) {
    if (agent.auto_renew === true) return "auto"
    if (agent.auto_renew === false) return "off"
  }
  if (legacy) return legacy.cancel_renewal_at ? "off" : "auto"
  return ""
}

function vendorTime(value) {
  if (typeof value !== "string" || !value.trim()) return ""
  let text = value.trim()
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text)) text += "Z"
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString()
}
