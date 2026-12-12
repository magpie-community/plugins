// The monthly Gemini API credits a Google AI plan includes are claimed
// through AI Studio's guided dialog; Google publishes no API for it. So the
// plugin opens that dialog in a window of the account's own profile and
// presses the dialog's Redeem. It never sets up billing and never pays the
// $5 prepay deposit: a dialog that needs them stops there and says so.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { findBrowser, open } from "./browser.mjs"

export const CLAIM_URL = "https://aistudio.google.com/prompts/new_chat?dialog=gdp-claim-credits"
const DAY = 24 * 60 * 60 * 1000
const JITTER = 6 * 60 * 60 * 1000
const POLL = 1500
const TIMEOUT = 90_000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// nextAttempt spreads a month's claim by a random 0-6 hours after the
// day's first look, so many accounts on one machine don't press Google at
// the same minute.
export function nextAttempt(now, random = Math.random) {
  return now + DAY + Math.floor(random() * JITTER)
}

// A failed look waits hours before the next one: magpie retries a failed
// check-in every 30 minutes, and each look starts a browser.
export function retryAt(now, random = Math.random) {
  return now + 6 * 60 * 60 * 1000 + Math.floor(random() * JITTER)
}

export function ledgerPath(env = process.env, platform = process.platform) {
  if (env.GEMINI_WEB_CREDITS) return env.GEMINI_WEB_CREDITS
  if (platform === "win32") return join(env.LOCALAPPDATA || env.APPDATA || homedir(), "magpie", "gemini-web-credits.json")
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "magpie", "gemini-web-credits.json")
}

export function readLedger(path) {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"))
    return v && typeof v === "object" && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

// saveLedger re-reads before writing so another account's entry, written
// since this check-in read the file, is kept.
export function saveLedger(path, key, entry) {
  const ledger = readLedger(path)
  ledger[key] = entry
  writeLedger(path, ledger)
}

export function writeLedger(path, ledger) {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, JSON.stringify(ledger, null, 2), { mode: 0o600 })
    chmodSync(path, 0o600)
  } catch {
    /* a ledger that can't be written only means the next look isn't delayed */
  }
}

const isRedeem = (s) =>
  /^(redeem( and continue)?|redeem all|claim credits|claim monthly credits|领取(抵扣金|额度)?|兑换(抵扣金|额度)?)$/i.test(String(s ?? "").replace(/\s+/g, " ").trim())

// pageState is the little the dialog has to say: the Redeem button, the
// confirmation, or the billing step it stops at.
export function pageState(page) {
  const text = String(page?.text ?? "")
  if (page?.host === "accounts.google.com") return { state: "signin" }
  if (page?.label) return { action: "click", label: page.label }
  if (/(credits? (have been|were|are) (redeemed|claimed|applied)|已领取|领取成功|兑换成功)/i.test(text)) return { state: "claimed" }
  if (/(set up billing|add a payment method|prepay|结算设置|预付款|添加付款方式)/i.test(text)) return { state: "needs_setup" }
  if (/(credit balance|your credits|抵扣金|API 抵扣|抵扣额度)/i.test(text)) return { state: "inactive" }
  return { state: "pending" }
}

const READ = `(() => {
  const text = (document.body && document.body.innerText || "").slice(0, 6000)
  const label = (e) => (e.innerText || e.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()
  const nodes = [...document.querySelectorAll('button,[role="button"],a')]
  const redeem = nodes.find((e) => ${isRedeem.toString()}(label(e)) && !e.disabled && e.getAttribute("aria-disabled") !== "true")
  return { host: location.hostname, text, label: redeem ? label(redeem) : null }
})()`

const press = (label) => `(() => {
  const want = ${JSON.stringify(label)}
  const label = (e) => (e.innerText || e.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()
  const e = [...document.querySelectorAll('button,[role="button"],a')].find((x) => label(x) === want && !x.disabled)
  if (!e) return false
  e.click()
  return true
})()`

// claim looks at the account's claim dialog until it has an answer. The
// window is headless: the dialog needs no one to look at it.
export async function claim(profile, { opener = open, browser = findBrowser(), timeout = TIMEOUT, poll = POLL } = {}) {
  let b
  try {
    b = await opener(profile, CLAIM_URL, { headless: true, browser })
  } catch (e) {
    return { outcome: "failed", message: `打开 AI Studio 失败：${String(e?.message ?? e)}` }
  }
  let last = ""
  const pressed = new Set()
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
      if (s.action === "click") {
        // a button that stayed after its press (a menu entry the dialog
        // opened over, say) is not pressed again and again
        if (!pressed.has(s.label)) {
          const ok = await b.evaluate(press(s.label)).catch(() => false)
          if (ok) pressed.add(s.label)
        }
        await sleep(poll)
        continue
      }
      if (s.state === "signin") return { outcome: "failed", message: "Google 账号登录已失效，请在这台机器的插件里重新登录后再领取。" }
      if (s.state === "claimed") return { outcome: "claimed", message: "已领取本月的 Gemini API 抵扣金。" }
      if (s.state === "needs_setup")
        return {
          outcome: "needs_setup",
          message: `AI Studio 要求先完成结算设置（含 $5 预付款），这一步需要你手动完成：${CLAIM_URL}`,
        }
      if (s.state === "inactive") return { outcome: "inactive", message: "没有待领取的抵扣金。" }
    }
    const tail = last.replace(/\s+/g, " ").slice(-160)
    return { outcome: "failed", message: `没能确认领取结果${tail ? `，页面显示：${tail}` : "，页面没有加载出内容"}。` }
  } finally {
    await b.close().catch(() => {})
  }
}

// creditHooks is the checkin hook's state: a claim at most once a day plus
// a random 0-6 hours, so a monthly grant is taken within the day it
// appears without every account pressing Google at once.
export function creditHooks({ claimImpl = claim, path = ledgerPath(), now = Date.now, random = Math.random, opener, browser } = {}) {
  return {
    async checkin(auth) {
      const key = String(auth?.accountId || auth?.refresh || "")
      const ledger = readLedger(path)
      const due = Number(ledger[key]?.nextAt)
      const at = now()
      if (Number.isFinite(due) && at < due)
        return { outcome: "inactive", message: `下次自动领取安排在 ${new Date(due).toLocaleString()}。` }
      let r
      try {
        r = await claimImpl(auth?.refresh, { opener, browser: browser ?? auth?.metadata?.browser })
      } catch (e) {
        r = { outcome: "failed", message: `领取抵扣金失败：${String(e?.message ?? e)}` }
      }
      if (r.outcome === "failed") {
        const next = retryAt(at, random)
        saveLedger(path, key, { nextAt: next, outcome: "failed", message: r.message, at: new Date(at).toISOString() })
        return { outcome: "failed", message: `${r.message} 下次重试在 ${new Date(next).toLocaleString()}。` }
      }
      saveLedger(path, key, { nextAt: nextAttempt(at, random), outcome: r.outcome, at: new Date(at).toISOString() })
      return { outcome: r.outcome === "needs_setup" ? "failed" : r.outcome, message: r.message }
    },
  }
}
