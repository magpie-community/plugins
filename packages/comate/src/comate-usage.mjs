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

/** "2027-01-30 23:59:59" / ISO / "+08:00" → UTC ISO；无法解析返回 "" */
function parseExpiryIso(value) {
  const s = String(value ?? "").trim()
  if (!s) return ""
  let t = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) ? s.replace(" ", "T") : s
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(t)) t += "+08:00"
  const ms = Date.parse(t)
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString()
}

/**
 * 把一桶的可用积分按“最早到期先消耗”分摊到各发放批次，返回最早仍有余额批次
 * 的到期时刻与该批剩余。上游 detail 只给发放记录、不给每批已用，这是依据社区
 * 同钱包（DuMate）实测一致的推断规则；拿不到详情时返回 null，绝不臆造。
 */
function inferLapsing(records, available) {
  const rows = (records ?? [])
    .map((r) => ({
      at: parseExpiryIso(r?.expireTime),
      points: Math.max(0, Number(r?.points ?? r?.point ?? r?.amount) || 0),
    }))
    .filter((r) => r.at && r.points > 0)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  if (!rows.length) return null
  const total = rows.reduce((s, r) => s + r.points, 0)
  let toConsume = Math.max(0, total - Math.max(0, Number(available) || 0))
  const remaining = rows.map((r) => ({ at: r.at, left: r.points }))
  for (const r of remaining) {
    if (toConsume <= 0) break
    const take = Math.min(r.left, toConsume)
    r.left -= take
    toConsume -= take
  }
  const lapsing = remaining.filter((r) => r.left > 0)
  if (!lapsing.length) return null
  const at = lapsing[0].at
  return {
    runsOutAt: at,
    runsOut: Math.round(lapsing.filter((r) => r.at === at).reduce((s, r) => s + r.left, 0) * 100) / 100,
  }
}

export function formatUsageData(bal, userLabel, details = {}) {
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
  const totalAll = groups.reduce((sum, g) => sum + g.p.total, 0)
  const nextSeatRaw = String(bal.seatPointsNextUpdate ?? "").trim()
  const nextSeatIso = parseExpiryIso(nextSeatRaw)
  const isMember = seat.total > 0
  const planBits = [isMember ? `会员 · 席位 ${Math.round(seat.total).toLocaleString("en-US")} 分` : "Free"]
  if (nextSeatIso) planBits.push(`下期 ${nextSeatRaw.slice(0, 10)} 补满`)

  // 各桶到期作废信息：赠品/增购按批次推断，仅在有余额批次时写 runsOutAt/runsOut。
  const lapsingList = []
  if (gift.total > 0 && gift.available > 0) {
    const l = inferLapsing(details.gift, gift.available)
    if (l) lapsingList.push({ ...l, pool: "gift" })
  }
  if (addon.total > 0 && addon.available > 0) {
    const l = inferLapsing(details.addon, addon.available)
    if (l) lapsingList.push({ ...l, pool: "addon" })
  }
  let routedLapsing = null
  if (lapsingList.length) {
    const earliest = lapsingList.map((l) => l.runsOutAt).sort()[0]
    routedLapsing = {
      runsOutAt: earliest,
      runsOut: Math.round(lapsingList.filter((l) => l.runsOutAt === earliest).reduce((s, l) => s + l.runsOut, 0) * 100) / 100,
    }
  }

  return {
    plan: planBits.join(" · "),
    balance: `${availableAll.toFixed(2)} 积分`,
    windows: [
      // 四桶同属一个积分账户，可抵扣余额是各桶 available 之和；只有这个合计窗口
      // 参与路由。用 balance（按剩余路由，0 才算用尽）而不是 usedPoints 的百分比：
      // 上游 usedPoints 是累计口径，实测会出现 used > total 而 available > 0 的
      // 形态（本机 8721.28/8000 但还有 1000 可用），按百分比会把账号误判成用尽。
      ...(totalAll > 0
        ? [
            {
              name: "总积分",
              balance: availableAll,
              balanceText: `${availableAll.toFixed(2)} 积分可用`,
              unit: "points",
              display: `${availableAll.toFixed(2)} 积分可用`,
              ...(routedLapsing ? { runsOutAt: routedLapsing.runsOutAt, runsOut: routedLapsing.runsOut } : {}),
            },
          ]
        : []),
      ...groups.map((g) => {
        // 百分比行只作展示：已用按 total - available 重算（与同钱包 DuMate 一致），
        // 避免 usedPoints 累计口径导致 >100% 的假条。
        const shown = Math.max(0, Math.min(g.p.total, g.p.total - g.p.available))
        const row = {
          name: g.name,
          used: g.p.total ? (100 * shown) / g.p.total : 0,
          display: `${shown.toFixed(2)} / ${g.p.total.toFixed(2)}`,
          amount: shown,
          limit: g.p.total,
          unit: "points",
          aside: true,
        }
        if (g.name === "席位积分") {
          // 唯一按订阅周期刷新的桶：到期语义是“下期补满”，不是作废。
          if (nextSeatIso) row.resetsAt = nextSeatIso
          if (nextSeatRaw) row.display += ` · 下期 ${nextSeatRaw.slice(0, 10)} 刷新（订阅周期）`
        } else if (g.name === "赠送积分") {
          // 每日发放一批、30 天有效、可累积（还混有新人一次性 5000 / 7 天）：不重置，到期作废。
          row.display += " · 每日发放 500，30 天有效，可累积"
          const l = inferLapsing(details.gift, g.p.available)
          if (l) {
            row.runsOutAt = l.runsOutAt
            row.runsOut = l.runsOut
            row.display += ` · 最早 ${l.runsOutAt.slice(0, 10)} 到期`
          }
        } else if (g.name === "增购积分") {
          // 购买包：到期作废（detail 有 expireTime 且余额>0 时才给时间）。
          row.display += " · 到期作废"
          const l = inferLapsing(details.addon, g.p.available)
          if (l) {
            row.runsOutAt = l.runsOutAt
            row.runsOut = l.runsOut
            row.display += ` · 最早 ${l.runsOutAt.slice(0, 10)} 到期`
          }
        } else {
          // 独立积分包：接口无到期字段（官方页面标“永久有效”，定价文档称一个月，待核），不臆造时间。
          row.display += " · 官方页面标永久有效"
        }
        return row
      }),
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
      const details = {}
      const gift = packOf(bal.giftPoints)
      const addon = packOf(bal.addonPoints)
      if (gift.total > 0 && gift.available > 0) {
        details.gift = await fetchComateWebJson("/api/user/agent/gift/detail", cookieHeader, { host, fetchImpl, signal }).catch(() => null)
      }
      if (addon.total > 0 && addon.available > 0) {
        details.addon = await fetchComateWebJson("/api/user/agent/addon/detail", cookieHeader, { host, fetchImpl, signal }).catch(() => null)
      }
      const data = formatUsageData(bal, auth?.name || auth?.accountId || "Comate", details)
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
