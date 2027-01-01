import { stat } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { open } from "./browser.mjs"

const billing = "https://aistudio.google.com/billing"
const unconfirmed = { outcome: "failed", message: `无法确认 AI Studio 当前账号的抵扣金领取状态，请在 ${billing} 查看。` }

// A balance or a generic Redeem button alone says nothing about this month's grant.
function readClaim(expected) {
  if (location.origin === "https://accounts.google.com") return "signin"
  if (location.origin !== expected.origin || !expected.paths.includes(location.pathname)) return
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0
  const identities = new Set()
  for (const el of document.querySelectorAll('[aria-label]')) {
    const match = /^(?:Google Account|Google 账号|Google 帐号)[:：].*\(([^()\s]+@[^()\s]+)\)\s*$/i.exec(el.getAttribute("aria-label"))
    if (match && visible(el)) identities.add(match[1].toLowerCase())
  }
  if (identities.size !== 1) return
  const [email] = identities
  for (const el of document.querySelectorAll('button,[role="button"],a[href]')) {
    if (el.matches(":disabled") || el.closest('[aria-disabled="true"]') || !visible(el)) continue
    const label = (el.getAttribute("aria-label") || el.innerText || "").replace(/\s+/g, " ").trim()
    if (/^(claim monthly credits|领取月度抵扣金)$/i.test(label)) return email
    if (/^redeem( all| and continue)?$/i.test(label)) {
      const card = el.closest('[role="dialog"],article,section')
      const context = card?.innerText.replace(label, " ") ?? ""
      if (/\b(monthly credits|Google Developer Program credits)\b/i.test(context)) return email
    }
  }
}

export async function checkCredits(account, psid, supportsAction, { url = billing, timeout = 10000, args = [] } = {}) {
  const profile = account?.refresh
  if (!psid || !profile || account.metadata?.browserContextId || process.env.GEMINI_WEB_BROWSER_CDP?.trim()) {
    return { outcome: "inactive", message: "抵扣金检查仅适用于本机浏览器登录的 Google 账号。" }
  }
  const email = String(account.accountId ?? "").trim().toLowerCase()
  if (!email.includes("@") || !(await stat(profile).catch(() => null))?.isDirectory()) return unconfirmed
  const { origin, pathname } = new URL(url)
  const path = pathname.replace(/\/$/, "")
  const paths = [path, path + "/"]
  const match = address => {
    if (!URL.canParse(address)) return false
    const target = new URL(address)
    return target.origin === "https://accounts.google.com" || (target.origin === origin && paths.includes(target.pathname))
  }
  try {
    const window = await open(profile, url, { headless: true, browser: account.metadata?.browser, args })
    try {
      const page = await window.page({ match, timeout })
      const end = Date.now() + timeout
      while (!window.exited && !page.exited && Date.now() < end) {
        const status = await page.evaluate(readClaim, { origin, paths }).catch(() => null)
        if (status === "signin") return { outcome: "failed", message: "AI Studio 要求登录，请在浏览器中确认 Google 账号。" }
        if (status === email) {
          if ((await window.cookies())["__Secure-1PSID"] !== psid) return unconfirmed
          // Older hosts turn an unrecognized outcome into a failure and schedule retries.
          return { outcome: supportsAction ? "action_required" : "inactive", message: `请在 ${billing} 查看每月抵扣金，核对结算账号并自行确认条款。` }
        }
        await sleep(200)
      }
      return unconfirmed
    } finally { await window.close() }
  } catch (error) {
    if (error.code === "profile_busy") return { outcome: "failed", message: "登录配置正被占用，请稍后重试。" }
    return unconfirmed
  }
}
