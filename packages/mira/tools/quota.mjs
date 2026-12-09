// What the remaining credit budget buys, per model, per account.
//
//   node tools/quota.mjs
//
// Credits come from GET /v1/limits (30d window), prices from the roster, and
// the relay bills list price x 100 (1 credit = $0.01) x the model's
// quotaFactor. Measured against real requests: claude/grok/kimi/deepseek-flash
// charge half, codex charges a tenth, gemini/glm/minimax charge list.
import { internals } from "../provider.mjs"
import { stopSidecar } from "../egress.mjs"

const entries = await internals.catalog()
const accounts = internals.listAccounts()
if (!accounts.length) {
  console.error("no Mira account imported")
  process.exit(1)
}

const fmt = (n) => {
  if (!Number.isFinite(n)) return "-"
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return n.toFixed(0)
}

const money = (n) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2))

for (const account of accounts) {
  const limits = await internals.limitsFor(account)
  const win = limits?.windows?.find((w) => w.name === "30d") ?? limits?.windows?.[0]
  if (!win) {
    console.log(`${account.userId}  ${account.name ?? ""}  no limit window`)
    continue
  }
  const used = Number(win.used ?? win.amount ?? 0)
  const budget = Number(win.budget ?? win.limit ?? 0)
  const left = Math.max(0, budget - used)
  const pct = budget ? ((used / budget) * 100).toFixed(2) : "0"
  const flags = [limits.suspended && "suspended", limits.unmetered && "unmetered", limits.degraded && "degraded", limits.paid && "paid"]
    .filter(Boolean)
    .join(" ")
  console.log(
    `\n${account.userId}  ${account.name ?? ""}  plan ${account.plan ?? "?"}${flags ? `  [${flags}]` : ""}` +
      `\n  used ${used.toFixed(4)} / ${budget} credits (${pct}%)` +
      `  left ${left.toFixed(2)} credits  (~$${(left / 100).toFixed(2)})`,
  )
  console.log(
    `  ${"model".padEnd(24)} ${"in$/M".padStart(6)} ${"out$/M".padStart(6)} ${"x".padStart(5)}` +
      ` ${"out tokens".padStart(10)} ${"in tokens".padStart(10)} ${"1k+500 calls".padStart(13)}`,
  )
  const rows = [...entries].sort((a, b) => (a.pricing?.output ?? 0) - (b.pricing?.output ?? 0))
  for (const e of rows) {
    const p = e.pricing
    if (!p) continue
    const q = e.quotaFactor ?? 1
    const perM = (v) => (v ?? 0) * 100 * q
    const outTok = perM(p.output) ? (left / perM(p.output)) * 1e6 : Infinity
    const inTok = perM(p.input) ? (left / perM(p.input)) * 1e6 : Infinity
    const callCost = ((1000 * (p.input ?? 0) + 500 * (p.output ?? 0)) / 1e6) * 100 * q
    const calls = callCost ? left / callCost : Infinity
    console.log(
      `  ${e.id.padEnd(24)} ${money(p.input).padStart(6)} ${money(p.output).padStart(6)} ${q.toFixed(2).padStart(5)}` +
        ` ${fmt(outTok).padStart(10)} ${fmt(inTok).padStart(10)} ${fmt(calls).padStart(13)}`,
    )
  }
}

const total = accounts.reduce((n, a) => n + 1, 0)
console.log(`\n${total} account(s); each has its own 30d budget, so the numbers above add up across accounts.`)
console.log("out tokens = budget spent on output only; 1k+500 calls = one request with a 1k prompt and 500 output tokens.")

stopSidecar()
setTimeout(() => process.exit(0), 150)
