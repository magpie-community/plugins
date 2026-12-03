import { creditBalance } from './client.mjs'

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export function usageFromBalance(data, { user } = {}) {
  const free = num(data?.free_credits)
  const pro = num(data?.pro_credits)
  const total = num(data?.total ?? free + pro)
  const windows = [{
    name: 'Infinall credits',
    used: 0,
    amount: 0,
    limit: 0,
    unit: 'credits',
    display: `${total} credits left`,
    aside: true,
  }]
  return {
    ...(user ? { user } : {}),
    signIn: 'kept',
    windows,
  }
}

export async function infinallUsage(session, { signal } = {}) {
  try {
    const [balance, user] = await Promise.all([
      creditBalance(session, { signal }),
      session.loadUser({ signal }).catch(() => null),
    ])
    const out = usageFromBalance(balance, { user: user?.email || user?.name || '' })
    const plan = String(user?.plan || '').trim()
    if (plan) out.plan = plan[0].toUpperCase() + plan.slice(1)
    return out
  } catch (e) {
    if (e?.kind === 'auth') return { error: 'Infinall 登录态已失效，请重新登录', signIn: 'expired' }
    return { error: `用量查询失败：${String(e?.message ?? e).slice(0, 240)}` }
  }
}
