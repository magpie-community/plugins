// The Vibe month a key has, as Vibe's own CLI reads it
// (mistralai/mistral-vibe, vibe/app_server/_billing.py and _account.py),
// ported from magpie's internal/provider/mistral_plan.go:
//
// - console.mistral.ai/api/vibe/whoami tells the key's kind: plan_type
//   "chat" for a Vibe key (a Le Chat plan's), "api" for a Studio key;
// - api.mistral.ai/v1/billing/budget the organization's vibe_budget and
//   api_budget (a Vibe key spends the first, a Studio key the second);
// - /v1/billing/subscription the plan and whether pay as you go is on.
//
// Each is a GET with the key as a bearer; none spends anything.
import { consoleAPI } from "./signin.mjs"

const BILLING_API = "https://api.mistral.ai/v1"

export const PLAN_TITLES = { FREE: "Free", INDIVIDUAL: "Pro", EDU: "Student", TEAM: "Team" }

function billingAPI(env = process.env) {
  return (env.VIBE_BRIDGE_BILLING || "").trim().replace(/\/+$/, "") || BILLING_API
}

class Refused extends Error {}

async function get(url, key, signal) {
  const res = await fetch(url, { signal, headers: { Accept: "application/json", Authorization: `Bearer ${key}` } })
  const text = await res.text()
  if (res.status === 401) throw new Refused("Mistral refused the key: sign in again")
  if (!res.ok) throw new Error(`Mistral answered ${res.status} for ${new URL(url).pathname}`)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Mistral's ${new URL(url).pathname} isn't JSON`)
  }
}

// budgetWindow is one budget's window: the share used, in the currency
// billing names, resetting at reset_at, a month long. With pay as you go
// on, what goes past it is billed rather than stopped, so it is aside.
export function budgetWindow(b, name, payg) {
  if (!b || typeof b !== "object" || !(Number(b.initial_budget) > 0)) return null
  const used = Math.max(0, Number(b.usage_percentage) || 0)
  const limit = Number(b.initial_budget)
  const w = {
    name,
    used: Math.min(100, used),
    limit,
    amount: (limit * used) / 100,
    unit: String(b.currency || "").trim().toUpperCase(),
  }
  const reset = Date.parse(b.reset_at || "")
  if (Number.isFinite(reset)) {
    const t = new Date(reset)
    const start = new Date(reset)
    start.setUTCMonth(start.getUTCMonth() - 1)
    w.resetsAt = t.toISOString()
    w.span = (t - start) / 1000
  }
  const on = typeof b.payg_enabled === "boolean" ? b.payg_enabled : payg
  if (on === true) w.aside = true
  return w
}

// readUsage is the card for a key: its plan and the month its kind spends.
export async function readUsage(key, { env = process.env, signal } = {}) {
  if (!key) return { windows: [], error: "not signed in", signIn: "expired" }
  try {
    const who = await get(consoleAPI(env) + "/vibe/whoami", key, signal)
    const kind = String(who?.plan_type ?? "").trim().toLowerCase()
    if (kind !== "chat" && kind !== "api") return { windows: [] }
    const budget = await get(billingAPI(env) + "/billing/budget", key, signal)
    let sub = null
    try {
      sub = await get(billingAPI(env) + "/billing/subscription", key, signal)
    } catch (error) {
      if (error instanceof Refused) throw error
    }
    const payg = kind === "api" ? sub?.payg_enabled : sub?.vibe_payg_enabled
    const w = kind === "api"
      ? budgetWindow(budget?.api_budget, "API · Month", payg)
      : budgetWindow(budget?.vibe_budget, "Month", payg)
    const name = String(sub?.plan_name || "").trim()
    return { plan: PLAN_TITLES[name.toUpperCase()] || name, windows: w ? [w] : [] }
  } catch (error) {
    if (error instanceof Refused) return { windows: [], error: error.message, signIn: "expired" }
    throw error
  }
}
