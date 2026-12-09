// Reads the plugin's order lines out of magpie's log. A line the gateway
// writes looks like:
//   2026/12/09 19:43:50 middleware <path> [info]: latency-aware order: a=3.3s > b=untried > c=21.9s*
// `=` separates a seat's key from how it was weighed, so a key with a space
// in it (an account name) still reads back whole. A trailing `*` marks a
// seat measured slow; `untried` and `resting` are the other two.

const LINE = "latency-aware order"

function parseLine(line) {
  const at = line.indexOf(LINE)
  if (at < 0) return null
  const rest = line.slice(at + LINE.length)
  const pace = rest.startsWith(" (pace):")
  if (!pace && !rest.startsWith(":")) return null
  const body = rest.slice(pace ? " (pace):".length : 1).trim()
  if (!body) return null
  const seats = body.split(" > ").map((part) => {
    const eq = part.lastIndexOf("=")
    if (eq < 0) return { key: part.trim(), how: "", slow: false }
    const key = part.slice(0, eq).trim()
    let how = part.slice(eq + 1).trim()
    const slow = how.endsWith("*")
    if (slow) how = how.slice(0, -1)
    return { key, how, slow }
  })
  const when = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})/.exec(line.slice(0, at))
  return { at: when ? when[1] : "", pace, seats }
}

// parseOrders is the last `limit` orders in text, newest first.
export function parseOrders(text, limit = 10) {
  const out = []
  for (const line of String(text || "").split("\n")) {
    const got = parseLine(line)
    if (got) out.push(got)
  }
  return out.slice(-limit).reverse()
}

export function howLabel(how, lang) {
  if (how === "untried") return lang === "zh" ? "还没测过" : "not measured yet"
  if (how === "resting") return lang === "zh" ? "休息中" : "resting"
  return how
}