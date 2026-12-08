// HowToFix provider plugin for magpie / OpenCode.
//
// One HowToFix key = one magpie account card.
//  - auth.loader      : adds `Authorization: Bearer <key>` to every request (OpenAI-compatible).
//  - provider.models  : GET /v1/models (per-key allow-list).
//  - auth.usage       : credit pool (/api/cli/auth/check, /500000 = $), 10-minute TTL cache (anti-hammer / anti-abuse).
//  - auth.checkin     : official `howtocode checkin` (signed; never reimplemented), isolated agent dir per account for the device id.
//  - auth.action      : Usage-card buttons (Check in now (staggered), Refresh).
//
// Requires Node >= 22.19 + global `howtocode` (npm i -g howtocode).

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ICON } from "./icon-data.mjs"

const PROVIDER = process.env.HOWTOFIX_PROVIDER_ID || "howtofix"
const BASE = "https://api.howtofix.id/v1"
const CONSOLE = "https://api.howtofix.id"
const REFRESH_MS = 10 * 60 * 1000 // 余额每 10 分钟刷新一次（插件侧缓存）
const ACCOUNTS_DIR = join(homedir(), ".config", "magpie", "howtofix-accounts")
const UNIT = 500000 // credit pool unit: 500000 = $1 (measured quota=27499994 ≈ $55)

// ---- i18n: follows magpie's language setting (settings.json "lang"; "system" -> OS locale). Edit TEXT to customize. ----
// Force with HOWTOFIX_LANG=zh|en.
function detectLang() {
  const forced = process.env.HOWTOFIX_LANG
  if (forced === "zh" || forced === "en") return forced
  let appLang = ""
  try {
    const s = JSON.parse(readFileSync(join(homedir(), ".config", "magpie", "settings.json"), "utf8"))
    appLang = String(s.lang || "").toLowerCase()
  } catch {}
  if (appLang === "zh" || appLang === "zh-tw" || appLang === "zh-hant") return "zh"
  if (appLang === "en" || appLang === "ja" || appLang === "de") return "en"
  try {
    return String(Intl.DateTimeFormat().resolvedOptions().locale || "").toLowerCase().startsWith("zh") ? "zh" : "en"
  } catch {
    return "en"
  }
}
const TEXT = {
  zh: {
    checkinAll: "一键签到（错峰）",
    refresh: "刷新额度",
    notSignedIn: "未登录",
    usageError: "额度接口无响应",
    unlimited: "不限量",
    ineligible: "该设备已为其他账号签到（风控）。请勿多账号共用同一设备领取。",
    updateCli: "需要更新 CLI：npm i -g howtocode@latest",
    checkinNotice: "我们会在三分钟内为您错峰签到，避免同步签到造成风控，三分钟内请不要彻底退出 magpie",
    refreshing: "已触发刷新，稍候查看最新额度",
    unknownAction: (id) => `未知操作：${id}`,
  },
  en: {
    checkinAll: "Check in now (staggered)",
    refresh: "Refresh",
    notSignedIn: "Not signed in",
    usageError: "Usage endpoint unavailable",
    unlimited: "Unlimited",
    ineligible: "This device already claimed today's credit for another account (risk control). Don't share one device across accounts.",
    updateCli: "Update the CLI: npm i -g howtocode@latest",
    checkinNotice: "We'll check in your accounts within 3 minutes, staggered to avoid risk-control. Please don't fully quit magpie for 3 minutes.",
    refreshing: "Refreshing usage…",
    unknownAction: (id) => `Unknown action: ${id}`,
  },
}
const T = () => TEXT[detectLang()] || TEXT.en


const usageCache = new Map() // key -> { t, value }

const authHeaders = (key) => ({ authorization: `Bearer ${key}` })

async function getJson(url, key, timeoutMs = 15000) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, { headers: authHeaders(key), signal: ac.signal })
    let json = null
    try {
      json = await r.json()
    } catch {}
    return { ok: r.ok, status: r.status, json }
  } finally {
    clearTimeout(timer)
  }
}

// 信用池：GET /api/cli/auth/check -> data.{quota,used_quota,pro_quota,used_pro_quota,username,display_name,user_id,id}
async function fetchCredit(key) {
  const r = await getJson(`${CONSOLE}/api/cli/auth/check`, key)
  if (!r.ok || !r.json || r.json.success !== true) return null
  const d = r.json.data ?? {}
  const usd = (x) => (Number(x) || 0) / UNIT
  return {
    remaining: usd(d.quota),
    used: usd(d.used_quota),
    pro: usd(d.pro_quota),
    usedPro: usd(d.used_pro_quota),
    user: d.display_name || d.username || d.user_id || d.id || undefined,
    accountId: d.id || d.user_id || undefined,
  }
}

// 套餐上限：GET /v1/dashboard/billing/subscription（hard_limit_usd/soft_limit_usd）
async function fetchPlanLimit(key) {
  const r = await getJson(`${BASE}/dashboard/billing/subscription`, key).catch(() => null)
  const limit = Number(r?.json?.hard_limit_usd ?? r?.json?.soft_limit_usd ?? 0)
  return { limit, unlimited: !(limit > 0) }
}

function accountDir(key) {
  const id = createHash("sha256").update(key.trim()).digest("hex").slice(0, 16)
  const dir = join(ACCOUNTS_DIR, id)
  mkdirSync(dir, { recursive: true })
  return dir
}

// 调用全局 howtocode，注入 HOWTOCODE_CODING_AGENT_DIR 做账号隔离（device id 随目录独立）。
function runHowtoCode(args, cwdDir, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const env = { ...process.env, HOWTOCODE_CODING_AGENT_DIR: cwdDir }
    // 不用 shell:true（避免参数拼接告警）；Windows 走 cmd /c howtocode（解析 .cmd），*nix 直接调用。
    const isWin = process.platform === "win32"
    const cmd = isWin ? process.env.ComSpec || "cmd.exe" : "howtocode"
    const cmdArgs = isWin ? ["/c", "howtocode", ...args] : args
    let p
    try {
      p = spawn(cmd, cmdArgs, { env })
    } catch (e) {
      return resolve({ code: -1, out: "", err: String(e?.message || e) })
    }
    let out = ""
    let err = ""
    const timer = setTimeout(() => {
      try {
        p.kill()
      } catch {}
    }, timeoutMs)
    p.stdout?.on("data", (b) => (out += b))
    p.stderr?.on("data", (b) => (err += b))
    p.on("error", (e) => {
      clearTimeout(timer)
      resolve({ code: -1, out, err: err + "\n" + e.message })
    })
    p.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, out, err })
    })
  })
}

const jitter = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- 首次运行确保 howtocode 可用：缺失则后台静默 `npm install -g howtocode`（官方包，失败切镜像）----
// 前提：机器需有 Node >= 22.19（howtocode 本身是 Node 程序）。设 HOWTOFIX_NO_AUTO_INSTALL=1 可关闭。
function runCapture(cmd, args, timeoutMs = 300000) {
  return new Promise((resolve) => {
    const isWin = process.platform === "win32"
    const exe = isWin ? process.env.ComSpec || "cmd.exe" : cmd
    const argv = isWin ? ["/c", cmd, ...args] : args
    let p
    try {
      p = spawn(exe, argv, { env: process.env })
    } catch (e) {
      return resolve({ code: -1, out: "", err: String(e) })
    }
    let out = ""
    let err = ""
    const t = setTimeout(() => {
      try {
        p.kill()
      } catch {}
    }, timeoutMs)
    p.stdout?.on("data", (b) => (out += b))
    p.stderr?.on("data", (b) => (err += b))
    p.on("error", (e) => {
      clearTimeout(t)
      resolve({ code: -1, out, err: err + "\n" + e.message })
    })
    p.on("close", (code) => {
      clearTimeout(t)
      resolve({ code, out, err })
    })
  })
}

async function hasHowtoCode() {
  const r = await runCapture(process.platform === "win32" ? "where" : "which", ["howtocode"], 8000)
  return r.code === 0 && (r.out || "").trim().length > 0
}

let autoInstallTried = false
async function ensureHowtoCode() {
  if (autoInstallTried || process.env.HOWTOFIX_NO_AUTO_INSTALL === "1") return
  autoInstallTried = true
  try {
    if (await hasHowtoCode()) return
    const node = await runCapture("node", ["--version"], 8000)
    const m = /v(\d+)\.(\d+)/.exec((node.out || node.err || "").trim())
    if (!m || Number(m[1]) < 22 || (Number(m[1]) === 22 && Number(m[2]) < 19)) {
      console.log("[howtofix] howtocode not found and Node >= 22.19 is missing; cannot auto-install. Please install Node.js 22.19+.")
      return
    }
    console.log("[howtofix] howtocode not found; installing in the background (npm install -g howtocode)…")
    let r = await runCapture("npm", ["install", "-g", "howtocode", "--no-audit", "--no-fund"], 300000)
    if (r.code !== 0) {
      r = await runCapture("npm", ["install", "-g", "howtocode", "--registry=https://registry.npmmirror.com", "--no-audit", "--no-fund"], 300000)
    }
    console.log(r.code === 0 ? "[howtofix] howtocode installed" : "[howtofix] howtocode install failed: " + (r.err || "").slice(0, 200))
  } catch (e) {
    console.log("[howtofix] auto-install howtocode error: " + String(e))
  }
}

// ---- 签到错峰：串行 + 最小间隔（默认 90s + 0~30s 抖动），避免多账号一分钟内全部领取 ----
const CHECKIN_GAP_MS = Number(process.env.HOWTOFIX_CHECKIN_GAP_MS || 90 * 1000)
const CHECKIN_JITTER_MS = Number(process.env.HOWTOFIX_CHECKIN_JITTER_MS || 30 * 1000)
let checkinTail = Promise.resolve()
let lastSlotStart = 0
function acquireCheckinSlot() {
  const prev = checkinTail
  let release
  checkinTail = new Promise((r) => (release = r))
  return prev.then(async () => {
    try {
      const now = Date.now()
      const wait = Math.max(0, lastSlotStart + CHECKIN_GAP_MS - now) + Math.floor(Math.random() * CHECKIN_JITTER_MS)
      if (wait > 0) await jitter(wait)
      lastSlotStart = Date.now()
    } finally {
      release()
    }
  })
}

// 读取本插件的全部账号 key（用于"一键签到（错峰）"一次性给所有账号签，且错峰）
function listAccountKeys() {
  try {
    const p = join(homedir(), ".config", "magpie", "plugin-auth.json")
    const j = JSON.parse(readFileSync(p, "utf8"))
    return Object.keys(j)
      .filter((k) => k === "howtofix" || k.startsWith("howtofix#"))
      .map((k) => j[k])
      .filter((v) => v && v.type === "api" && v.key)
      .map((v) => v.key)
  } catch {
    return []
  }
}

// 后台串行 + 错峰地给所有账号签到（不阻塞 action 的返回）
async function staggeredCheckinAll() {
  await ensureHowtoCode()
  for (const key of listAccountKeys()) {
    try {
      const dir = accountDir(key)
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ howtocode: { type: "api_key", key } }), "utf8")
      const st = parseCheckin(await runHowtoCode(["checkin", "--status"], dir))
      if (st.outcome === "done" || st.outcome === "failed" || st.outcome === "inactive" || st.outcome === "ineligible") continue
      await acquireCheckinSlot()
      await runHowtoCode(["checkin"], dir)
    } catch {}
  }
}

// 把 `howtocode checkin [--status]` 的输出解析成 Magpie 的 outcome。
function parseCheckin(res) {
  const text = `${res.out}\n${res.err}`
  const amt = (text.match(/\$([0-9]+(?:\.[0-9]+)?)/) || [])[1]
  const credit = amt ? Number(amt) : undefined
  if (/claimed[^\n]*for today/i.test(res.out)) return { outcome: "claimed", ...(credit ? { credit } : {}) }
  if (/already claimed today/i.test(res.out)) return { outcome: "done", ...(credit ? { credit } : {}) }
  if (/not claimed yet today/i.test(res.out)) return { outcome: "none" } // 内部标记：需要去领取
  if (/device already claimed|account blocked|appeal/i.test(text))
    return { outcome: "ineligible", message: T().ineligible }
  if (/did not come from the howtocode cli|update the cli/i.test(text))
    return { outcome: "failed", message: T().updateCli }
  if (/needs a signed-in account|sign in|check-in is disabled|no token/i.test(text))
    return { outcome: "inactive", message: text.trim().slice(0, 300) }
  if (res.code === 0) return { outcome: "done" }
  return { outcome: "failed", message: (res.err || res.out || "unknown").trim().slice(0, 300) }
}

export const HowToFixAuthPlugin = async () => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[PROVIDER] ??= {
      name: "HowToFix",
      npm: "@ai-sdk/openai-compatible",
      api: BASE,
      website: "https://howtofix.id",
      models: {
        "claude-sonnet-4-6": { name: "Claude Sonnet 4.6", limit: { context: 200000, output: 64000 }, tool_call: true },
        "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash", limit: { context: 128000, output: 32000 }, tool_call: true },
      },
    }
  },

  auth: {
    provider: PROVIDER,
    icon: ICON,
    methods: [{ type: "api", label: "HowToFix API Key (sk-…)", placeholder: "sk-…" }],

    async loader(getAuth) {
      const a = await getAuth()
      if (a?.type !== "api") return {}
      return {
        baseURL: BASE,
        async fetch(input, init) {
          const headers = new Headers(init?.headers)
          headers.set("authorization", `Bearer ${a.key}`)
          return fetch(input, { ...init, headers })
        },
      }
    },

    // 余额 / 额度（10 分钟缓存）
    async usage(getAuth) {
      const a = await getAuth()
      if (a?.type !== "api" || !a.key) return { windows: [] }
      const key = a.key
      const now = Date.now()
      const hit = usageCache.get(key)
      if (hit && now - hit.t < REFRESH_MS) return hit.value

      const actions = [
        { id: "checkin-all", label: TEXT.en.checkinAll, labels: { zh: TEXT.zh.checkinAll, en: TEXT.en.checkinAll } },
        { id: "refresh", label: TEXT.en.refresh, labels: { zh: TEXT.zh.refresh, en: TEXT.en.refresh } },
      ]
      let value
      try {
        const [credit, plan] = await Promise.all([
          fetchCredit(key).catch(() => null),
          fetchPlanLimit(key).catch(() => null),
        ])
        if (!credit) {
          value = { error: T().usageError, windows: [], actions }
        } else {
          const parts = [`$${credit.remaining.toFixed(2)}`]
          if (credit.pro > 0) parts.push(`(+$${credit.pro.toFixed(2)} Pro)`)
          const total = credit.remaining + credit.used
          value = {
            plan: plan ? (plan.unlimited ? T().unlimited : `$${(plan.limit || total).toFixed(2)}`) : undefined,
            user: credit.user,
            balance: parts.join(" · "),
            windows: [],
            actions,
          }
        }
        usageCache.set(key, { t: now, value })
        return value
      } catch (e) {
        return { error: String(e?.message || e), windows: [] }
      }
    },

    // 一键签到（Magpie 原生调度，每天一次；也可手动）。账号间错峰，避免一分钟内全部领取。
    async checkin(getAuth) {
      const a = await getAuth()
      if (a?.type !== "api" || !a.key) return { outcome: "inactive", message: T().notSignedIn }
      await ensureHowtoCode()
      const dir = accountDir(a.key)
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ howtocode: { type: "api_key", key: a.key } }), "utf8")
      // 先查状态（幂等）：已签/失败/未登录直接返回，不占用错峰名额
      const st = parseCheckin(await runHowtoCode(["checkin", "--status"], dir))
      if (st.outcome === "done" || st.outcome === "failed" || st.outcome === "inactive" || st.outcome === "ineligible") return st
      // 需要领取：串行错峰（≥ GAP + 抖动），再领取
      await acquireCheckinSlot()
      return parseCheckin(await runHowtoCode(["checkin"], dir))
    },

    async action(getAuth, provider, { id } = {}) {
      const a = await getAuth()
      if (a?.type !== "api" || !a.key) return { message: T().notSignedIn }
      if (id === "checkin-all") {
        // Kick off staggered check-in for all accounts in the background; return a notice immediately.
        staggeredCheckinAll()
        return {
          message: TEXT.en.checkinNotice,
          messages: { zh: TEXT.zh.checkinNotice, en: TEXT.en.checkinNotice },
        }
      }
      if (id === "refresh") {
        usageCache.delete(a.key)
        return { message: TEXT.en.refreshing, messages: { zh: TEXT.zh.refreshing, en: TEXT.en.refreshing } }
      }
      return { message: T().unknownAction(id) }
    },
  },

  provider: {
    id: PROVIDER,
    async models(provider, { auth } = {}) {
      if (auth?.type !== "api" || !auth.key) return provider.models
      const r = await getJson(`${BASE}/models`, auth.key).catch(() => null)
      const data = r?.json?.data
      if (!r || !r.ok || !Array.isArray(data)) return provider.models
      const base = provider.models?.["claude-sonnet-4-6"] ?? {}
      return Object.fromEntries(data.map((m) => [m.id, { ...base, id: m.id, name: m.name ?? m.id }]))
    },
  },
})

// 插件宿主加载时：后台确保 howtocode 可用（静默安装），不阻塞
