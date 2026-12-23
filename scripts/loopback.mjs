// What the packages' no-network test guards (gcp-ai/test/network.mjs and
// the nonet.mjs files) let through: this machine's own loopback only.
// bun test runs every package's files in one process, so a guard one
// package installs also judges every other package's fetches (plugins#2061:
// page-usage-board's probe of http://[::FFFF:7F00:1] read as network).
//
// The address is parsed, not matched by spelling. fetch's host comes
// through new URL(), which lowercases it and writes IPv6 compressed
// ([0:0:0:0:0:FFFF:127.0.0.1] → [::ffff:7f00:1]); net.connect's and
// dns.lookup's arrive as the caller wrote them.
import { isIPv4, isIPv6 } from "node:net"

// The eight 16-bit words of an IPv6 address, or null when it isn't one
// (a zone id like %lo0 included).
export function ipv6Words(text) {
  if (!isIPv6(text) || text.includes("%")) return null
  const halves = text.split("::")
  if (halves.length > 2) return null
  const words = (part) => {
    if (part === "") return []
    const out = []
    for (const group of part.split(":")) {
      if (isIPv4(group)) {
        const [a, b, c, d] = group.split(".").map(Number)
        out.push((a << 8) | b, (c << 8) | d)
      } else if (/^[0-9a-f]{1,4}$/i.test(group)) out.push(parseInt(group, 16))
      else return null
    }
    return out
  }
  const head = words(halves[0])
  const tail = halves.length === 2 ? words(halves[1]) : []
  if (!head || !tail) return null
  const fill = 8 - head.length - tail.length
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null
  return [...head, ...Array(fill).fill(0), ...tail]
}

// loopback(host): localhost, 127.0.0.0/8, ::1, or 127.0.0.0/8 mapped into
// IPv6 (::ffff:127.x.x.x), bracketed or not, in any case. A missing host is
// localhost, as net.connect takes it. Anything else, 0.0.0.0 and other
// mapped addresses included, is network.
export function loopback(host) {
  let h = String(host ?? "localhost").toLowerCase()
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1)
  if (h === "localhost") return true
  if (isIPv4(h)) return h.split(".")[0] === "127"
  const w = ipv6Words(h)
  if (!w) return false
  if (w.slice(0, 5).some((x) => x !== 0)) return false
  if (w[5] === 0 && w[6] === 0) return w[7] === 1 // ::1
  return w[5] === 0xffff && w[6] >> 8 === 0x7f // ::ffff:127.x.x.x
}

// loopbackURL(u): an http(s) URL (string, URL or Request) whose host is
// loopback.
export function loopbackURL(u) {
  let url
  try { url = new URL(typeof u === "object" && u && "url" in u ? u.url : String(u)) } catch { return false }
  return (url.protocol === "http:" || url.protocol === "https:") && loopback(url.hostname)
}
