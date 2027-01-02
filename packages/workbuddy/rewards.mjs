import { randomUUID } from "node:crypto"

const base = "/activity/growth/"
async function redeem(call, enabled) {
  const { redemption_status: status } = await call(base + "streak")
  for (const tier of ["28d", "14d", "7d"]) {
    if (status?.[`tier_${tier}_status`] !== "available" || !enabled()) continue
    await call(base + "redeem", "POST", { tier, client_token: `redeem-${tier}-${randomUUID()}` })
    console.info(`[workbuddy] streak reward: ${tier}`)
  }
}

async function draw(call, enabled) {
  let previous = Infinity
  while (enabled()) {
    const { chances, module } = await call(base + "lottery/summary")
    if (module?.enabled !== true || !Number.isSafeInteger(chances) || chances <= 0 || chances >= previous) return
    if (!enabled()) return
    await call(base + "lottery/draw", "POST", { client_token: `draw-${randomUUID()}` })
    previous = chances
    console.info("[workbuddy] free draw completed; check prizes in WorkBuddy")
  }
}

async function openBoxes(call, enabled) {
  let previous = Infinity
  while (enabled()) {
    const { balance, cost_per_open, affordable } = await call(base + "buddy/quota")
    if (cost_per_open !== 10 || !Number.isSafeInteger(balance) || balance < 10 || balance >= previous ||
        !Number.isSafeInteger(affordable) || affordable < 1 || !enabled()) return
    await call(base + "buddy/open", "POST", { count: 1 })
    previous = balance
    console.info("[workbuddy] opened one Buddy box")
  }
}

export async function collect(client, enabled, boxes = () => false) {
  if (enabled()) await redeem(client(), enabled)
  if (enabled()) await draw(client(), enabled)
  const spend = () => enabled() && boxes()
  if (spend()) await openBoxes(client(), spend)
}
