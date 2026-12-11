import { maskMatches } from "./util.mjs"

// `/v1/dashboard/billing/subscription` reports this sentinel for keys without a quota.
export const UNLIMITED_LIMIT = 100000000

const UNLIMITED_TEXT = "不限额"

// Management API amounts are already USD; anything missing, negative or non-numeric is 0.
function usd(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function walletFrom(body) {
  const data = body && typeof body === "object" ? (body.data ?? body) : {}
  const src = data && typeof data === "object" ? data : {}
  const topUp = usd(src.topUpBalance)
  const voucher = usd(src.voucherEfficientAmount)
  return {
    topUp,
    voucher,
    total: topUp + voucher,
    spentTopUp: usd(src.toppedUpSpent),
    spentVoucher: usd(src.voucherSpent),
  }
}

export function walletWindows(wallet, keyItem) {
  const topUp = usd(wallet?.topUp)
  const voucher = usd(wallet?.voucher)
  const total = usd(wallet?.total)
  const windows = [{
    name: "钱包余额",
    balance: total,
    unit: "USD",
    balanceText: `$${total.toFixed(2)}（充值 $${topUp.toFixed(2)} + 代金券 $${voucher.toFixed(2)}）`,
  }]
  if (!keyItem || typeof keyItem !== "object") return windows
  if (keyItem.unlimited_quota) {
    windows.push({ name: "当前 Key", display: UNLIMITED_TEXT, aside: true })
    return windows
  }
  const used = usd(keyItem.used_quota)
  const remain = usd(keyItem.remain_quota)
  const limit = used + remain
  if (limit > 0) {
    windows.push({
      name: "当前 Key 额度",
      used: used / limit * 100,
      amount: used,
      limit,
      unit: "USD",
    })
  }
  return windows
}

export function fallbackWindows(subscription, usage) {
  const hard = usd(subscription?.hard_limit_usd)
  if (hard >= UNLIMITED_LIMIT) {
    return { windows: [{ name: "当前 Key", display: UNLIMITED_TEXT, aside: true }] }
  }
  if (hard > 0) {
    // The usage endpoint reports cents; dollars keep the two sides comparable.
    const used = usd(usage?.total_usage) / 100
    const remaining = Math.max(0, hard - used)
    return {
      windows: [{
        name: "Key 额度",
        used: Math.min(100, used / hard * 100),
        amount: used,
        limit: hard,
        unit: "USD",
        display: `剩余 $${remaining.toFixed(2)}`,
      }],
    }
  }
  return { windows: [], error: "读不到 Key 额度" }
}

export function findKey(items, apiKey) {
  if (!Array.isArray(items)) return null
  for (const item of items) {
    if (item && typeof item.key === "string" && maskMatches(apiKey, item.key)) return item
  }
  return null
}
