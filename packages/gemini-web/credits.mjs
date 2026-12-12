// The monthly Gemini API credits a Google AI plan includes are claimed in
// AI Studio, and Google publishes no API for it. The check-in only reads
// that page and reports what it shows: accepting the Developer Program
// terms and setting up billing are the account holder's decisions, so the
// plugin presses nothing.
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { findBrowser, open } from "./browser.mjs"

export const SOURCE = "https://aistudio.google.com/billing"
const DAY = 24 * 60 * 60 * 1000
const JITTER = 6 * 60 * 60 * 1000
const RETRY = 6 * 60 * 60 * 1000
const POLL = 2000
const TIMEOUT = 60_000
const LOCK_STALE = 5 * 60 * 1000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// nextAttempt spreads a month's look by a random 0-6 hours after the day's
// first one, so many accounts on one machine don't press Google at once.
export function nextAttempt(now, random = Math.random) {
  return now + DAY + Math.floor(random() * JITTER)
}

// A failed look waits hours before the next one: magpie retries a failed
// check-in every 30 minutes, and each look starts a browser.
export function retryAt(now, random = Math.random) {
  return now + RETRY + Math.floor(random() * JITTER)
}

export function ledgerPath(env = process.env, platform = process.platform) {
  if (env.GEMINI_WEB_CREDITS) return env.GEMINI_WEB_CREDITS
  if (platform === "win32") return join(env.LOCALAPPDATA || env.APPDATA || homedir(), "magpie", "gemini-web-credits.json")
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "magpie", "gemini-web-credits.json")
}

// readLedger answers {} when there is no file and null when the file is
// there but can't be read: a half-written file must not be replaced by an
// empty ledger, which would drop every account's schedule.
function readLedger(path) {
  let raw
  try {
    raw = readFileSync(path, "utf8")
  } catch (e) {
    return e?.code === "ENOENT" ? {} : null
  }
  try {
    const v = JSON.parse(raw)
    return v && typeof v === "object" && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

// saveLedger re-reads before writing so another account's entry, written
// since this check-in read the file, is kept, and replaces the file in one
// rename.
function saveLedger(path, key, entry) {
  const ledger = readLedger(path)
  if (ledger === null) return false
  ledger[key] = entry
  const tmp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, JSON.stringify(ledger, null, 2), { mode: 0o600 })
    renameSync(tmp, path)
    chmodSync(path, 0o600)
    return true
  } catch {
    try { rmSync(tmp, { force: true }) } catch {}
    return false
  }
}

// acquireLock keeps two magpie instances from opening the same profile. A
// lock left by a run that died is taken after LOCK_STALE.
function acquireLock(path) {
  const lock = `${path}.lock`
  for (let i = 0; i < 2; i++) {
    try {
      mkdirSync(dirname(lock), { recursive: true, mode: 0o700 })
      const fd = openSync(lock, "wx", 0o600)
      writeSync(fd, `${process.pid} ${new Date().toISOString()}`)
      closeSync(fd)
      return () => {
        try { rmSync(lock, { force: true }) } catch {}
      }
    } catch (e) {
      if (e?.code !== "EEXIST") return null
      try {
        if (Date.now() - statSync(lock).mtimeMs < LOCK_STALE) return null
        rmSync(lock, { force: true })
      } catch {
        return null
      }
    }
  }
  return null
}

const isClaimLabel = (s) =>
  /^(redeem( and continue)?|redeem all|claim credits|claim monthly credits|领取(抵扣金|额度)?|兑换(抵扣金|额度)?)$/i.test(String(s ?? "").replace(/\s+/g, " ").trim())

// pageState reads only what the page says. A claim control means something
// is waiting; billing text means the first claim needs the holder's setup;
// a balance without either is the documented billing page. Everything else
// is unknown, and reported as such rather than as a claim or an empty page.
export function pageState(page) {
  const text = String(page?.text ?? "")
  if (page?.host === "accounts.google.com") return { state: "signin" }
  if (Array.isArray(page?.labels) && page.labels.length) return { state: "waiting", label: page.labels[0] }
  if (/(set up billing|add a payment method|prepay|prepayment|结算设置|预付款)/i.test(text)) return { state: "setup" }
  if (/(credit balance|remaining (promotional )?credits|抵扣金余额)/i.test(text)) return { state: "none" }
  return { state: "unknown" }
}

const READ = `(() => {
  const text = (document.body && document.body.innerText || "").slice(0, 6000)
  const label = (e) => (e.innerText || e.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()
  const isClaim = ${isClaimLabel.toString()}
  const labels = [...document.querySelectorAll('button,[role="button"],a')]
    .map(label)
    .filter((s) => isClaim(s))
  return { host: location.hostname, text, labels }
})()`

// look reads the account's AI Studio billing page until it has something
// to report. The window is headless and is closed on every path.
export async function look(profile, { opener = open, browser = findBrowser(), timeout = TIMEOUT, poll = POLL } = {}) {
  let b
  try {
    b = await opener(profile, SOURCE, { headless: true, browser })
  } catch (e) {
    return { outcome: "failed", message: `打开 AI Studio 失败：${String(e?.message ?? e)}` }
  }
  let last = ""
  try {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (b.exited) return { outcome: "failed", message: "浏览器没有启动：同一个登录配置可能正被另一个窗口使用，或浏览器无法启动。" }
      await sleep(poll)
      let page
      try {
        page = await b.evaluate(READ)
      } catch {
        continue
      }
      if (!page) continue
      last = page.text
      const s = pageState(page)
      if (s.state === "signin") return { outcome: "failed", message: "Google 账号登录已失效，请在这台机器的插件里重新登录后再检查。" }
      if (s.state === "waiting")
        return { outcome: "inactive", message: `AI Studio 有待领取的抵扣金（界面上的「${s.label}」）。请打开 ${SOURCE} 手动领取；条款与结算由你确认。` }
      if (s.state === "setup")
        return { outcome: "inactive", message: `AI Studio 显示首次领取需要结算设置和 $5 预付款，请打开 ${SOURCE} 手动完成；插件不代为操作。` }
      if (s.state === "none") return { outcome: "inactive", message: `AI Studio 没有显示待领取的抵扣金：${SOURCE}` }
    }
    const tail = last.replace(/[\w.+-]+@[\w.-]+/g, "[account]").replace(/\s+/g, " ").slice(-160)
    return { outcome: "failed", message: `无法识别 AI Studio 页面${tail ? `，页面显示：${tail}` : "，页面没有加载出内容"}。` }
  } finally {
    await b.close().catch(() => {})
  }
}

// creditHooks is the check-in's state: a look at most once a day plus a
// random 0-6 hours, and hours after a failed or unreadable one.
export function creditHooks({ lookImpl = look, path = ledgerPath(), now = Date.now, random = Math.random } = {}) {
  return {
    async checkin(auth) {
      const key = String(auth?.accountId || auth?.refresh || "")
      const ledger = readLedger(path)
      if (ledger === null) return { outcome: "failed", message: `抵扣金账本无法解析，本次没有检查：${path}` }
      const due = Number(ledger[key]?.nextAt)
      const at = now()
      if (Number.isFinite(due) && at < due)
        return { outcome: "inactive", message: `下次检查安排在 ${new Date(due).toLocaleString()}。` }
      const release = acquireLock(path)
      if (!release) return { outcome: "inactive", message: "另一个抵扣金检查正在运行。" }
      let r
      try {
        r = await lookImpl(auth?.refresh, { browser: auth?.metadata?.browser })
      } catch (e) {
        r = { outcome: "failed", message: `检查抵扣金失败：${String(e?.message ?? e)}` }
      } finally {
        release()
      }
      if (r.outcome === "failed") {
        const next = retryAt(at, random)
        saveLedger(path, key, { nextAt: next, outcome: "failed", message: r.message, at: new Date(at).toISOString() })
        return { outcome: "failed", message: `${r.message} 下次重试在 ${new Date(next).toLocaleString()}。` }
      }
      saveLedger(path, key, { nextAt: nextAttempt(at, random), outcome: r.outcome, at: new Date(at).toISOString() })
      return r
    },
  }
}
