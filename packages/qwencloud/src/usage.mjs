// Reads the international Qwen Cloud Token Plan usage through the console
// gateway. The sign-in is a console Cookie + sec_token (no API key path).
const GATEWAY = "https://ap-southeast-1-cs-data.qwencloud.com/data/api.json?product=sfm_bailian&action=IntlBroadScopeAspnGateway&api=zeldaHttp.apikeyMgr.%2Ftokenplan%2Fpersonal%2Fapi%2Fv2%2Fusage"
const API = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage"
const INFO = "https://home.qwencloud.com/tool/user/info.json"

const gone = (msg) => Object.assign(new Error(msg), { gone: true })

export async function fetchUsage({ cookie, secToken, region = "ap-southeast-1" }, fetchImpl = fetch) {
  const params = JSON.stringify({
    Api: API,
    Data: { cornerstoneParam: { domain: "home.qwencloud.com", consoleSite: "QWENCLOUD", console: "ONE_CONSOLE", xsp_lang: "en-US", protocol: "V2", productCode: "p_efm" } },
    V: "1.0",
  })
  const body = new URLSearchParams({ product: "sfm_bailian", action: "IntlBroadScopeAspnGateway", sec_token: secToken ?? "", region, params }).toString()
  const res = await fetchImpl(GATEWAY, {
    method: "POST",
    headers: { Cookie: cookie, "content-type": "application/x-www-form-urlencoded", accept: "application/json, text/plain, */*" },
    body,
  })
  if (res.ok === false || res.status === 401 || res.status === 403) throw gone(`HTTP ${res.status}`)
  const r = await res.json()
  const inner = r?.data ?? {}
  if (!inner.success) {
    const code = inner.errorCode || inner.errorMsg || "usage failed"
    throw /NotLogined/.test(code) ? gone(code) : new Error(code)
  }
  const d = inner.DataV2?.data?.data ?? {}
  const weekly = "per1WeekPercentage" in d
  const p = weekly ? d.per1WeekPercentage : d.per1MonthPercentage
  if (typeof p !== "number" || !Number.isFinite(p)) throw new Error("no usage percentage in the gateway reply")
  const resetTime = weekly ? d.per1WeekResetTime : d.per1MonthResetTime
  return { period: weekly ? "week" : "month", usedFraction: p, resetTime }
}

export async function refreshSecToken(cookie, fetchImpl = fetch) {
  const res = await fetchImpl(INFO, { headers: { Cookie: cookie, accept: "application/json" } })
  const r = await res.json()
  const t = r?.data?.secToken
  if (!t) throw new Error("info.json gave no secToken")
  return t
}

const windowOf = (u) => ({
  name: u.period === "week" ? "Week" : "Month",
  used: u.usedFraction * 100,
  resetsAt: new Date(u.resetTime).toISOString(),
})

export async function usageWindows({ cookie, secToken, region, account }, fetchImpl = fetch) {
  if (!cookie) return { error: "not signed in", signIn: "kept" }
  const read = (tok) => fetchUsage({ cookie, secToken: tok, region }, fetchImpl)
  try {
    const u = await read(secToken)
    return { user: account, plan: "Token Plan", windows: [windowOf(u)], signIn: "renewed" }
  } catch (e) {
    if (e.gone) return { error: e.message, signIn: "expired" }
    // a non-gone failure is usually a stale sec_token: refresh it and retry once
    let fresh
    try {
      fresh = await refreshSecToken(cookie, fetchImpl)
    } catch {
      return { error: "session expired (no secToken)", signIn: "expired" }
    }
    try {
      const u = await read(fresh)
      return { user: account, plan: "Token Plan", windows: [windowOf(u)], signIn: "renewed" }
    } catch (e2) {
      return { error: e2.message, signIn: e2.gone ? "expired" : "kept" }
    }
  }
}