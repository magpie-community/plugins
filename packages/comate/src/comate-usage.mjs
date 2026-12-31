import { DEFAULT_HOST } from "./comate-client.mjs"
import { buildCookieHeader, fetchComateWebJson } from "./comate-auth.mjs"

const CACHE_TTL_MS = 60_000

export function packOf(raw) {
  if (!raw || typeof raw !== "object") return { used: 0, total: 0, available: 0 }
  const total = Number(raw.total ?? raw.totalPoints ?? 0) || 0
  const used = Number(raw.used ?? raw.usedPoints ?? 0) || 0
  const availRaw = raw.available ?? raw.availablePoints ?? raw.remain ?? raw.remaining
  const available = availRaw != null ? Math.max(0, Number(availRaw) || 0) : Math.max(0, total - used)
  return { used: Math.max(0, used), total: Math.max(0, total), available }
}

export function formatUsageData(bal, userLabel) {
  const seat = packOf(bal.seatPoints)
  const addon = packOf(bal.addonPoints)
  const gift = packOf(bal.giftPoints)
  const standalone = packOf(bal.standalonePackPoints)

  const groups = [
    { name: "席位积分", p: seat },
    { name: "增购积分", p: addon },
    { name: "赠送积分", p: gift },
    { name: "独立积分包", p: standalone },
  ].filter((g) => g.p.total > 0)

  const availableAll = groups.reduce((sum, g) => sum + g.p.available, 0)
  const usedAll = groups.reduce((sum, g) => sum + g.p.used, 0)
  const totalAll = groups.reduce((sum, g) => sum + g.p.total, 0)
  const nextSeatRaw = String(bal.seatPointsNextUpdate ?? "").trim()
  const isMember = seat.total > 0
  const planBits = [isMember ? `会员 · 席位 ${Math.round(seat.total).toLocaleString("en-US")} 分/月` : "Free"]
  if (/^\d{4}-\d{2}-\d{2}/.test(nextSeatRaw)) {
    planBits.push(`下期 ${nextSeatRaw.slice(5, 10)} 补满`)
  }

  return {
    plan: planBits.join(" · "),
    balance: `${availableAll.toFixed(2)} 积分`,
    windows: [
      // The pools draw on the same points, so only their combined total may
      // gate routing: a spent gift pool must not hide a seat pool that still
      // has points. The per-pool rows below stay visible as aside detail.
      ...(totalAll > 0
        ? [
            {
              name: "总积分",
              used: (100 * usedAll) / totalAll,
              display: `${usedAll.toFixed(2)} / ${totalAll.toFixed(2)}`,
              amount: usedAll,
              limit: totalAll,
              unit: "points",
            },
          ]
        : []),
      ...groups.map((g) => ({
        name: g.name,
        used: (100 * g.p.used) / g.p.total,
        display: `${g.p.used.toFixed(2)} / ${g.p.total.toFixed(2)}`,
        amount: g.p.used,
        limit: g.p.total,
        unit: "points",
        aside: true,
      })),
    ],
    user: userLabel || "Comate",
    signIn: "kept",
  }
}

export function createUsageReader({ host = DEFAULT_HOST, fetchImpl, now = () => Date.now() } = {}) {
  const memCache = new Map()

  return async function readUsage(getAuth, { signal } = {}) {
    let auth
    try {
      auth = await getAuth()
    } catch (err) {
      return { error: String(err?.message || "登录态读取失败").slice(0, 200), signIn: "expired" }
    }
    const cookies = Array.isArray(auth?.cookies) ? auth.cookies : []
    if (!cookies.length) {
      return {
        plan: "License 直连（模型可用）",
        user: auth?.name || auth?.accountId || "Comate",
        error: "积分卡片需百度网页 Cookie（含 BDUSS），可用「粘贴 Cookie」登录解锁",
        signIn: "kept",
      }
    }

    const cookieHeader = buildCookieHeader(cookies)
    const cached = memCache.get(cookieHeader)
    if (cached && now() - cached.at < CACHE_TTL_MS) {
      return cached.data
    }

    try {
      const bal = await fetchComateWebJson("/api/user/agent/balance", cookieHeader, { host, fetchImpl, signal })
      if (!bal) throw new Error("Comate 积分接口返回空数据")
      const data = formatUsageData(bal, auth?.name || auth?.accountId || "Comate")
      memCache.set(cookieHeader, { at: now(), data })
      return data
    } catch (err) {
      const expired = err?.signIn === "expired"
      if (cached && !expired) {
        return {
          ...cached.data,
          error: String(err?.message || "Comate 暂时限流，当前显示上次缓存额度").slice(0, 200),
        }
      }
      return {
        error: String(err?.message || "Comate 积分查询失败").slice(0, 200),
        signIn: expired ? "expired" : "kept",
      }
    }
  }
}
