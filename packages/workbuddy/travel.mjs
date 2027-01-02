export function buddyClient(a, domain, agent, request = fetch) {
  const headers = { Authorization: `Bearer ${a.access}`, "X-User-Id": a.uid, "X-Domain": domain,
    "X-Product": "SaaS", "X-IDE-Type": "WorkBuddy", "User-Agent": agent, Accept: "application/json", "Content-Type": "application/json" }
  return async function call(path, method = "GET", payload) {
    const res = await request("https://copilot.tencent.com" + path, { method, headers, signal: AbortSignal.timeout(10_000), redirect: "error", body: JSON.stringify(payload) })
    if (!res.ok) throw Error("travel unavailable")
    const body = await res.json()
    if (body.code !== 0) throw Error("travel refused")
    return body.data
  }
}

const base = "/activity/growth/buddy/travel/"
export async function cycle(call, active = () => true) {
  let state = await call(base + "status")
  if (state.daily_limit_reached === true) return state
  const previous = state.location?.id
  if (state.state === "arrived") {
    if (!active()) return state
    await call(base + "claim", "POST", {})
    state = await call(base + "status")
  }
  if (state.state !== "idle" || state.daily_limit_reached !== false) return state
  const { locations, server_now } = await call(base + "config")
  const available = locations.filter(loc => Number.isSafeInteger(loc.id) && loc.id > 0 &&
    (!loc.expire_at || Date.parse(loc.expire_at) > server_now * 1000))
  const next = available.find(loc => loc.id === previous) ?? available[0]
  if (!next || !active()) return state
  await call(base + "depart", "POST", { location_id: next.id })
  return call(base + "status")
}
