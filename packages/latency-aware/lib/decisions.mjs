// What this routing decided lately, filtered out of magpie's own records.
//
// Two sources, each for what only it has:
//
//   GET /v1/magpie/trace                 which groups route with this plugin,
//                                        and the order it weighed the seats in
//                                        (the last 60 requests only)
//   GET /v1/magpie/usage/requests        the day's ledger: every request, the
//                                        seat that answered it, how long to the
//                                        first token, and the session it was
//                                        part of
//
// The ledger is the one that answers "which sessions did this routing touch,
// and how often did a conversation change seats": it keeps the whole day,
// while the trace forgets after 60 requests. A row belongs to this routing
// when the model it asked for (row.req) is a group this routing serves — as
// the trace names it, or (when the trace has already rolled it out) as
// providers.json in magpie's settings folder does. Nothing here is
// recomputed: the seat that answered is the ledger's, the order is the
// trace's.
//
// The module is pure, so its tests run without a server or a gateway.

export const ROUTING = "latency-aware/pace"

// the most decisions one page lists
export const SHOWN = 20

// servedBy is whether this request's routing was made by the plugin: the
// group it asked names it, or one of that group's inner groups does (a
// weight group over a pace group, say).
function servedBy(route, routing) {
  const g = route && route.group
  if (!g) return false
  if (g.routing === routing) return true
  return (g.subs || []).some((s) => s && s.routing === routing)
}

// groups is the routing groups this plugin serves, as the trace names them:
// ref is what an agent asks for (auto/deepseek-v4.1-flash) and what a usage
// row's req holds, name is what a person reads.
export function groups(trace, routing = ROUTING) {
  const out = new Map()
  for (const r of (trace && trace.routes) || []) {
    if (!servedBy(r, routing)) continue
    const g = r.group
    if (g && g.ref && !out.has(g.ref)) out.set(g.ref, { ref: g.ref, name: g.name || g.ref })
  }
  return [...out.values()]
}

// orders is the trace's order per request id: the seats it weighed, first
// first. Only the last 60 requests are in it, so a decision older than that
// has none.
export function orders(trace, routing = ROUTING) {
  const out = new Map()
  for (const r of (trace && trace.routes) || []) {
    if (!servedBy(r, routing)) continue
    const order = (r.order || []).map((s) => (s && s.id) || "").filter(Boolean)
    out.set(String(r.id), order)
  }
  return out
}

// routed keeps the ledger's rows whose request was for one of refs.
export function routed(rows, refs) {
  const set = new Set(refs || [])
  return (rows || []).filter((r) => r && set.has(r.req))
}

function byTime(a, b) {
  return String(a.t || "").localeCompare(String(b.t || ""))
}

// sessions groups the requests by conversation: how many calls it made, which
// seats answered them, and how many times the answer changed seat. A switch
// is the request after one answered by a different provider than the one
// before it — what a conversation pays for a routing change, in a vendor
// cache read again rather than hit.
export function sessions(rows) {
  const by = new Map()
  for (const r of (rows || []).slice().sort(byTime)) {
    const key = r.session || ""
    let s = by.get(key)
    if (!s) {
      by.set(key, (s = { session: key, agent: r.agent || "", calls: 0, seats: [], switches: 0, since: r.t || "", until: r.t || "", prev: "" }))
    }
    s.calls++
    s.until = r.t || s.until
    const seat = r.provider || ""
    if (!seat) continue
    if (s.prev && s.prev !== seat) s.switches++
    s.prev = seat
    const hit = s.seats.find((x) => x.id === seat)
    if (hit) hit.calls++
    else s.seats.push({ id: seat, calls: 1 })
  }
  const out = [...by.values()]
  for (const s of out) {
    delete s.prev
    s.seats.sort((a, b) => b.calls - a.calls)
  }
  // the ones a routing change cost the most come first
  return out.sort((a, b) => b.switches - a.switches || b.calls - a.calls)
}

// stats sums the day up: the calls it routed, the conversations it touched,
// how often an answer changed seat, and each seat's share of the answers —
// what the lists below count one at a time.
export function stats(rows) {
  const seats = new Map()
  const sessions = new Set()
  const prev = new Map()
  let switches = 0
  for (const r of (rows || []).slice().sort(byTime)) {
    const seat = r.provider || ""
    if (!seat) continue
    seats.set(seat, (seats.get(seat) || 0) + 1)
    // one unnamed caller (an empty session) is a session too, as the list says
    const key = r.session || ""
    sessions.add(key)
    const last = prev.get(key)
    if (last && last !== seat) switches++
    prev.set(key, seat)
  }
  const share = [...seats.entries()]
    .map(([id, calls]) => ({ id, calls }))
    .sort((a, b) => b.calls - a.calls)
  return { calls: (rows || []).length, sessions: sessions.size, switches, seats: share }
}

// decisions is the newest requests, with the order the trace still holds for
// them (none for one older than its last 60).
export function decisions(rows, orderBy, limit = SHOWN) {
  return (rows || [])
    .slice()
    .sort((a, b) => byTime(b, a))
    .slice(0, limit)
    .map((r) => ({
      at: r.t || "",
      agent: r.agent || "",
      session: r.session || "",
      group: r.req || "",
      provider: r.provider || "",
      model: r.model || "",
      status: Number(r.status) || 0,
      ttft: Number(r.ttft_ms) || 0,
      ms: Number(r.ms) || 0,
      order: (orderBy && orderBy.get(String(r.route_id))) || [],
    }))
}

// inEffect is the speed choice the saved options make, as the page states
// it: pace alone, or fast with the two numbers that decide slow.
export function inEffect(options) {
  const o = options || {}
  if (o.prefer === "pace") return { speed: false }
  const factor = Number(o.factor) > 0 ? Number(o.factor) : 2
  const slow = Number(o.slowMs) > 0 ? Number(o.slowMs) / 1000 : 15
  return { speed: true, factor, slow }
}

const WORDS = {
  en: {
    title: "Latency-Aware Pace",
    subtitle: "what it decided lately",
    speedOn: (f, s) => "Speed first: a seat is slow when its first token takes over " + s + " s, or over " + f + "× the fastest — whichever is lower.",
    speedOff: "Speed is off: the allowance alone decides.",
    serves: (n) => (n === 1 ? "1 group routes with it: " : n + " groups route with it: "),
    from: (n) => "Read from magpie's own records — today's requests for those groups, " + n + " of them — refreshed every 30 s. Read-only.",
    sessions: "Sessions it routed",
    decisions: "Decisions, newest first",
    sum: (c, s, w) => c + (c === 1 ? " call" : " calls") + " · " + s + (s === 1 ? " session" : " sessions") + " · " + w + (w === 1 ? " switch" : " switches"),
    none: "No request for those groups today.",
    calls: (n) => n + (n === 1 ? " call" : " calls"),
    switches: (n) => (n === 0 ? "no switch" : n + (n === 1 ? " switch" : " switches")),
    seats: (list) => list.map((s) => s.id + " " + s.calls).join(" · "),
    answered: (seat, ttft, ms) => seat + " answered in " + ms + " s (" + ttft + " s to the first token)",
    noAnswer: "no answer",
    failed: (status) => "failed (" + status + ")",
    elsewhere: (first, tried) => "The routing put " + first + " first; " + tried + " answered.",
    order: "Order",
    older: "Older than the gateway's last 60 requests: the order it weighed is gone, the answer is not.",
    failedRead: "The gateway didn't answer",
    back: "← Back to the settings",
    lang: "中文",
  },
  zh: {
    title: "延迟感知额度路由",
    subtitle: "最近做了什么决定",
    speedOn: (f, s) => "速度优先：首字超过 " + s + " 秒、或比最快的慢 " + f + " 倍，任一条超过就算慢。",
    speedOff: "速度优先已关：只按额度排。",
    serves: (n) => "有 " + n + " 个组用它路由：",
    from: (n) => "读自 magpie 自己的记录：今天这些组的请求，共 " + n + " 条，每 30 秒刷新一次。只读。",
    sessions: "它路由过的会话",
    decisions: "决定，最新的在前",
    sum: (c, s, w) => c + " 次调用 · " + s + " 个会话 · 切换 " + w + " 次",
    none: "今天没有走这些组的请求。",
    calls: (n) => n + " 次",
    switches: (n) => (n === 0 ? "没有切换" : "切换 " + n + " 次"),
    seats: (list) => list.map((s) => s.id + " " + s.calls).join(" · "),
    answered: (seat, ttft, ms) => seat + " 应答，共 " + ms + " 秒（首字 " + ttft + " 秒）",
    noAnswer: "没有应答",
    failed: (status) => "失败（" + status + "）",
    elsewhere: (first, tried) => "路由把 " + first + " 排第一，实际由 " + tried + " 应答。",
    order: "顺序",
    older: "比网关最近 60 个请求更早：当时排的顺序已经滚出去了，应答记录还在。",
    failedRead: "网关没有应答",
    back: "← 回到设置",
    lang: "English",
  },
}

export function words(lang) {
  return WORDS[lang === "zh" ? "zh" : "en"]
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function secs(ms) {
  return (Number(ms) / 1000).toFixed(1)
}

// ownPath is where "back to the settings" goes: the settings page's own
// address, which it passes in. It is this computer's magpie — wails:// in the
// desktop window, http://127.0.0.1:<port> through magpie web — and a page of
// a plugin there, and nothing else: this view links nowhere it wasn't sent.
function ownPath(value) {
  const s = String(value || "")
  if (!s || s.includes("..") || /[\s"'<>]/.test(s)) return ""
  const abs = /^([a-z]+):\/\/([^/]+)(\/.*)?$/i.exec(s)
  if (abs) {
    const host = abs[2].toLowerCase()
    const local = host === "localhost" || host === "wails.localhost" || /^(127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    return local && abs[3] && abs[3].startsWith("/_magpie/plugin/") ? s : ""
  }
  return s.startsWith("/_magpie/plugin/") ? s : ""
}

function clock(iso) {
  const s = String(iso || "")
  return s.length >= 19 ? s.slice(11, 19) : s
}

function sessionItem(w, s) {
  const name = s.session ? s.session.slice(0, 8) : "—"
  return "<li><span class=\"who\">" + esc(name) + "</span> " +
    "<span class=\"muted\">" + esc(s.agent) + " · " + esc(w.calls(s.calls)) + " · " + esc(w.switches(s.switches)) + "</span>" +
    "<span class=\"seats\">" + esc(w.seats(s.seats)) + "</span></li>"
}

function decisionItem(w, d, changed) {
  const seat = d.provider
  const answer = !seat ? w.noAnswer : d.status >= 400 ? w.failed(d.status) : w.answered(seat, secs(d.ttft), secs(d.ms))
  let text = answer
  if (d.order.length && seat && d.order[0] !== seat) text += " " + w.elsewhere(d.order[0], seat)
  // one line a decision; the order joins in only where it changed, and the
  // note that the trace forgot shows once, at the oldest decision it holds
  const when = [clock(d.at), d.session ? d.session.slice(0, 8) : ""].filter(Boolean).join(" · ")
  const order = !d.order.length
    ? changed ? "<p class=\"order\">" + esc(w.older) + "</p>" : ""
    : changed ? "<p class=\"order\">" + esc(w.order) + " · " + esc(d.order.join(" › ")) + "</p>" : ""
  return "<li><p><span class=\"who\">" + esc(text) + "</span> <span class=\"muted\">" + esc(when) + "</span></p>" + order + "</li>"
}

// page renders the whole view. model is {options, groups, sessions,
// decisions, read, error}; error is why the gateway could not be read.
export function page(model, lang) {
  const m = model || {}
  const w = words(lang)
  const other = lang === "zh" ? "en" : "zh"
  const speed = inEffect(m.options)
  const head = speed.speed ? w.speedOn(speed.factor, speed.slow) : w.speedOff
  const list = m.groups || []
  const rows = m.sessions || []
  const decided = m.decisions || []
  const sum = m.stats
  const back = ownPath(m.back)

  let body
  if (m.error) {
    body = "<p class=\"box error\">" + esc(w.failedRead) + ": " + esc(m.error) + "</p>"
  } else if (!decided.length) {
    body = "<p class=\"box\">" + esc(w.none) + "</p>"
  } else {
    body = (sum ? "<p class=\"stats\">" + esc(w.sum(sum.calls, sum.sessions, sum.switches)) +
      (sum.seats.length ? "<span class=\"seats\">" + esc(w.seats(sum.seats)) + "</span>" : "") + "</p>" : "") +
      "<h2>" + esc(w.sessions) + "</h2><ul class=\"sessions\">" +
      rows.map((s) => sessionItem(w, s)).join("") + "</ul>" +
      "<h2>" + esc(w.decisions) + "</h2><ul class=\"decisions\">" +
      decided.map((d, i) => {
        // changed: the newest decision, or this order differs from the newer one
        const changed = i === 0 || String(d.order.join("\u0001")) !== String(decided[i - 1].order.join("\u0001"))
        return decisionItem(w, d, changed)
      }).join("") + "</ul>"
  }

  return "<!doctype html><html lang=\"" + (lang === "zh" ? "zh-CN" : "en") + "\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<meta http-equiv=\"refresh\" content=\"30\">" +
    "<title>" + esc(w.title) + " — " + esc(w.subtitle) + "</title>" +
    "<style>" + STYLE + "</style></head><body><main>" +
    (back ? "<p class=\"back\"><a href=\"" + esc(back) + "\">" + esc(w.back) + "</a></p>" : "") +
    "<header><h1>" + esc(w.title) + "</h1><p class=\"sub\">" + esc(w.subtitle) + "</p></header>" +
    "<p class=\"speed\">" + esc(head) + "</p>" +
    (list.length ? "<p class=\"serves\">" + esc(w.serves(list.length)) + list.map((g) => esc(g.name)).join(", ") + "</p>" : "") +
    (m.error ? "" : "<p class=\"from\">" + esc(w.from(Number(m.read) || 0)) + "</p>") +
    body +
    "<footer><a href=\"?lang=" + other + (back ? "&amp;back=" + encodeURIComponent(back) : "") + "\">" + esc(w.lang) + "</a></footer>" +
    "</main></body></html>"
}

const STYLE = [
  ":root{--paper:#f4f6f8;--surface:#fff;--ink:#1b2330;--muted:#5b6776;--line:#d9dfe8;--accent:#2f6fed;--danger:#b03a3a}",
  "@media (prefers-color-scheme:dark){:root{--paper:#15181d;--surface:#1c2027;--ink:#e6e9ee;--muted:#9aa4b2;--line:#2b313a;--accent:#6b9bff;--danger:#e07a7a}}",
  "body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.55 ui-sans-serif,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif}",
  "main{max-width:780px;margin:0 auto;padding:28px 22px 40px}",
  "h1{margin:0 0 2px;font-size:20px;letter-spacing:-.01em}",
  ".sub{margin:0 0 18px;color:var(--muted);font-size:13px}",
  ".speed{margin:0 0 4px;font-size:13.5px}",
  ".serves{margin:0 0 2px;color:var(--muted);font-size:12.5px}",
  ".from{margin:0 0 14px;color:var(--muted);font-size:12.5px}",
  ".stats{margin:0 0 22px;padding:10px 14px;border:1px solid var(--line);border-radius:10px;background:var(--surface);font-variant-numeric:tabular-nums}",
  ".stats .seats{display:block;color:var(--muted);font-size:12.5px;word-break:break-word}",
  "h2{margin:26px 0 8px;font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}",
  "ul{margin:0;padding:0;list-style:none;border:1px solid var(--line);border-radius:10px;background:var(--surface);overflow:hidden}",
  "li{padding:10px 14px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}",
  "li:first-child{border-top:0}",
  "li p{margin:0}",
  ".who{font-weight:600}",
  ".muted{color:var(--muted)}",
  ".seats{display:block;color:var(--muted);font-size:12.5px;word-break:break-word}",
  ".when{color:var(--muted);font-size:12.5px}",
  ".order{color:var(--muted);font-size:12.5px;word-break:break-word}",
  ".box{padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}",
  ".error{color:var(--danger)}",
  ".back{margin:0 0 14px}",
  "footer{margin-top:26px}",
  "a{color:var(--accent);font-size:13px}",
].join("")
