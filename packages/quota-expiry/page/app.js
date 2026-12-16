const POLL_MS = 30_000
const RETRY_MS = 2_000
const DAY_MS = 86_400_000
const SOON_DAYS = 3
// 厂商的到期时刻带秒，给第 3 天边界留 2 小时，避免刚好跨过 72 小时的条目被漏掉。
const SOON_MS = SOON_DAYS * DAY_MS + 2 * 3_600_000
const FUTURE_WINDOW_MS = 60 * 60 * 1000 // 过期事件已过去一小时内仍列出
const WINDOW_NAMES = {
  "Credits": "积分",
  "Extra credits": "额外积分",
  "Total credits": "总积分",
  "Prepaid credits": "预付积分",
  "5 hours": "5 小时",
  "7 days": "7 天",
}
const WORKBUDDY_WINDOW_NAMES = { ...WINDOW_NAMES, "Credits": "套餐积分" }
const PLAN_NAMES = {
  "Free plan": "免费套餐",
  "Free Plan": "免费套餐",
  "Free": "免费",
  "Credits": "积分",
  "Personal API key": "个人 API 密钥",
}
// These plugins report every live batch as its own display-only window,
// which the expiring table below lists; the window table keeps the totals.
const BATCH_PROVIDERS = new Set(["trae-cn", "trae-global", "workbuddy", "workbuddy-ai"])
// A batch row is one package: it carries its count as display text, with no
// share of a total, and it is only ever shown in the expiring table.
function batchRow(w) {
  return w.aside === true && !!w.runsOutAt && !w.amount && !w.limit && !!w.display
}

const PROVIDER_NAMES = {
  "raccoon": "商汤小浣熊",
  "trae-cn": "Trae CN",
  "trae-global": "Trae Global",
  "workbuddy": "WorkBuddy",
  "workbuddy-ai": "WorkBuddy AI",
  "sensenova-token-plan": "商汤日日新",
  "intern-inkstone": "书生·端砚",
}
// The plugins name their units in English; the page says them in Chinese
// where it has a word, and leaves the vendor's own spelling otherwise.
const UNIT_NAMES = {
  credit: "积分",
  credits: "积分",
  token: "Token",
  tokens: "Token",
  usd: "美元",
  cny: "元",
}

const PROVIDER_ICONS = {}
const PAGE_KEY = document.querySelector('meta[name="magpie-quota-key"]')?.content || ""

const app = document.getElementById("app")
const sub = document.getElementById("sub")
const stats = document.getElementById("stats")
const toolbar = document.getElementById("toolbar")
const sortSelect = document.getElementById("sort")
const onlyExpiring = document.getElementById("only-expiring")
const refreshButton = document.getElementById("refresh")

let loading = false
let waitingTimer = 0
let waitAttempts = 0

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))

const count = (n) => {
  if (n === null || n === undefined || !Number.isFinite(n)) return ""
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

const time = (value) => (value ? new Date(value).getTime() : NaN)
const unitLabel = (unit) => UNIT_NAMES[String(unit ?? "").toLowerCase()] || String(unit ?? "")
const windowLabel = (name, provider) => {
  const names = provider === "workbuddy" || provider === "workbuddy-ai" ? WORKBUDDY_WINDOW_NAMES : WINDOW_NAMES
  return names[name] || name
}
const planLabel = (name) => PLAN_NAMES[name] || name

function fmtAbs(value) {
  if (!value) return ""
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  })
}

// fmtWhen is the same moment in two short lines, "2026/12/19" and
// "00:00:44", so a column of them stays narrow and still lines up. With
// short, the year is left out ("12/19"): the countdown beside it says how
// far off it is, and a window table has four columns to fit.
function fmtWhen(value, short = false) {
  if (!value) return ""
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ""
  const opts = short
    ? { month: "2-digit", day: "2-digit" }
    : { year: "numeric", month: "2-digit", day: "2-digit" }
  return {
    day: d.toLocaleDateString("zh-CN", opts),
    time: d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }),
  }
}

function fmtRel(value) {
  const t = time(value)
  if (!Number.isFinite(t)) return ""
  const past = t < Date.now()
  const ms = Math.abs(t - Date.now())
  const days = Math.floor(ms / DAY_MS)
  const hours = Math.floor((ms % DAY_MS) / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1000)
  let text
  if (days) text = `${days} 天 ${hours} 小时`
  else if (hours) text = `${hours} 小时 ${minutes} 分`
  else if (minutes) text = `${minutes} 分 ${seconds} 秒`
  else text = `${seconds} 秒`
  return past ? `已过 ${text}` : `${text}后`
}

// 剩余时间越短颜色越重；每秒随 tick 重新判定
function urgency(value) {
  const t = time(value)
  if (!Number.isFinite(t)) return ""
  const ms = t - Date.now()
  if (ms < 0) return "past"
  if (ms < DAY_MS) return "urgent"
  if (ms < 7 * DAY_MS) return "soon"
  return ""
}

function cd(value) {
  return `<span class="cd ${urgency(value)}" data-at="${esc(value)}">${fmtRel(value)}</span>`
}

// stamp is a moment as two lines: the date, then the clock. It keeps the
// narrow time columns from breaking a date across lines.
function stamp(value, extra = "", short = false) {
  const when = fmtWhen(value, short)
  if (!when) return ""
  return `<span class="abs"><span class="date">${esc(when.day)}</span><span class="clock">${esc(when.time)}${extra}</span></span>`
}

function kindLabel(kind) {
  switch (kind) {
    case "subscription": return "订阅"
    case "plan": return "套餐"
    case "balance": return "余额"
    default: return kind || ""
  }
}

function accountName(a) {
  return a.alias || a.user || a.name || a.provider || "账号"
}

const providerName = (a) => a.providerName || a.name || PROVIDER_NAMES[a.provider] || a.provider || "?"
function providerIcon(a) {
  return a.providerIcon || PROVIDER_ICONS[a.provider] || ""
}

function providerMark(a, className = "provider") {
  const icon = providerIcon(a)
  // A single-colour SVG (Trae) is painted by the page's theme colour; a
  // provider's own bitmap keeps its colours.
  const image = icon
    ? `<img class="provider-icon${a.providerIconMono ? " mono" : ""}" src="${esc(icon)}" alt="">`
    : ""
  return `<span class="${className}${icon ? " with-icon" : ""}">${image}${esc(providerName(a))}</span>`
}

function eventsOf(accounts) {
  const out = []
  for (const a of accounts) {
    const who = accountName(a)
    const provider = a.providerName || a.name || PROVIDER_NAMES[a.provider] || a.provider || ""
    const providerId = a.provider || ""
    const details = expiryGroupsOf(a)?.rows ?? null
    for (const w of a.windows || []) {
      const win = windowLabel(w.name || "额度", providerId)
      if (w.resetsAt) out.push({ at: w.resetsAt, type: "reset", provider, who, win })
      if (w.runsOutAt && !details) out.push({ at: w.runsOutAt, type: "expire", provider, who, win, amount: w.runsOut, unit: w.unit })
    }
    if (details) {
      for (const e of details) out.push({ at: e.at, type: "expire", provider, who, win: e.name, amount: e.amount, unit: e.unit })
    }
    if (a.until) out.push({ at: a.until, type: "until", provider, who, win: "" })
  }
  return out
    .filter((e) => Number.isFinite(time(e.at)))
    .sort((x, y) => time(x.at) - time(y.at))
}

function expiryGroupsOf(a, now = Date.now()) {
  // 插件把每个到期批次写成一个 aside 窗口；汇总窗口也带着最早的 runsOutAt，
  // 一起列会把同一批积分说两遍。有批次时只列批次，没有时退回汇总。
  const all = (a.windows || []).filter((w) => w.runsOutAt)
  const batches = all.filter(batchRow)
  const aside = all.filter((w) => w.aside)
  const rows = (batches.length ? batches : aside.length ? aside : all)
    .map((w) => ({ name: windowLabel(w.name, a.provider), at: w.runsOutAt, amount: w.runsOut, unit: w.unit, provider: a.provider }))
  const future = rows.filter((e) => Number.isFinite(time(e.at)) && time(e.at) >= now)
  future.sort((x, y) => time(x.at) - time(y.at))
  // Trae 客户端只列最近到期的 3 个积分包，这里照做。
  if (a.provider === "trae-cn" || a.provider === "trae-global") {
    const nearest = future.slice(0, 3)
    if (!nearest.length) return null
    return {
      within: nearest,
      later: [],
      rows: nearest,
      withinTitle: "最近到期的积分（最多 3 条）",
      laterTitle: "",
    }
  }
  const within = future.filter((e) => time(e.at) <= now + SOON_MS)
  const later = future.filter((e) => time(e.at) > now + SOON_MS).slice(0, 3)
  if (!within.length && !later.length) return null
  return {
    within,
    later,
    rows: [...within, ...later],
    withinTitle: `${SOON_DAYS} 天内到期的积分`,
    laterTitle: "之后最近到期（最多 3 条）",
  }
}

function soonestOf(a) {
  const times = []
  for (const w of a.windows || []) {
    if (w.resetsAt) times.push(time(w.resetsAt))
    if (w.runsOutAt) times.push(time(w.runsOutAt))
  }
  if (a.until) times.push(time(a.until))
  return times.length ? Math.min(...times) : Infinity
}

function maxUsedOf(a) {
  let max = -1
  for (const w of a.windows || []) {
    const wallet = w.balance !== null && w.balance !== undefined && !w.amount && !w.limit
    if (wallet || w.unlimited) continue
    if (Number.isFinite(w.used)) max = Math.max(max, w.used)
  }
  return max
}

const hasExpiry = (a) => (a.windows || []).some((w) => w.runsOutAt)

// 账户上最早的一个到期时刻；没有就返回 Infinity，排在最后。
function nextExpiryOf(a) {
  let at = Infinity
  for (const w of a.windows || []) {
    const t = time(w.runsOutAt)
    if (Number.isFinite(t) && t < at) at = t
  }
  return at
}

// 过滤：搜索词、平台、到期范围、只看有作废，四者取交集。
function filteredAccounts(accounts, now = Date.now()) {
  const q = String(queryInput?.value || "").trim().toLowerCase()
  const platform = platformSelect?.value || ""
  const days = Number(withinSelect?.value || 0)
  const limit = days > 0 ? now + days * DAY_MS : Infinity
  return accounts.filter((a) => {
    if (onlyExpiring.checked && !hasExpiry(a)) return false
    if (platform && a.provider !== platform) return false
    if (q) {
      const hay = [accountName(a), a.providerName, a.provider, a.name, a.plan].join(" ").toLowerCase()
      if (!hay.includes(q)) return false
    }
    if (days > 0) {
      const at = nextExpiryOf(a)
      if (!(at <= limit)) return false
    }
    return true
  })
}

// 平台下拉只列出当前真的有的供应商，换数据后保留用户的选择。
function fillPlatforms(accounts) {
  if (!platformSelect) return
  const keep = platformSelect.value
  const seen = new Map()
  for (const a of accounts) {
    if (!a.provider) continue
    if (!seen.has(a.provider)) seen.set(a.provider, providerName(a))
  }
  const options = [...seen.entries()].sort((x, y) => x[1].localeCompare(y[1], "zh-CN"))
  platformSelect.innerHTML = `<option value="">全部平台</option>` +
    options.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join("")
  platformSelect.value = seen.has(keep) ? keep : ""
}

function clearFilters() {
  if (queryInput) queryInput.value = ""
  if (platformSelect) platformSelect.value = ""
  if (withinSelect) withinSelect.value = ""
  onlyExpiring.checked = false
  render()
}

function tile(label, value, note) {
  return `<div class="tile">
    <span class="tile-label">${esc(label)}</span>
    <span class="tile-value">${value}</span>
    <span class="tile-note">${note}</span>
  </div>`
}

function statsHTML(accounts, events) {
  const now = Date.now()
  const nextReset = events.find((e) => e.type === "reset" && time(e.at) >= now)
  const nextExpire = events.find((e) => e.type === "expire" && time(e.at) >= now)
  const soon = events.filter((e) => time(e.at) >= now && time(e.at) - now < DAY_MS).length
  const expiring = accounts.filter(hasExpiry).length

  return [
    tile("账户", `${accounts.length}`, expiring ? `其中 ${expiring} 个有积分会作废` : "没有会作废的积分"),
    tile("最近重置", nextReset ? cd(nextReset.at) : "—", nextReset ? `${esc(nextReset.who)} · ${esc(nextReset.win)}` : "没有已知重置时间"),
    tile("最近作废", nextExpire ? cd(nextExpire.at) : "—",
      nextExpire
        ? `${esc(nextExpire.who)} · ${esc(nextExpire.win)}${Number.isFinite(nextExpire.amount) ? ` · 剩 ${count(nextExpire.amount)}${nextExpire.unit ? " " + esc(unitLabel(nextExpire.unit)) : ""}` : ""}`
        : "没有会作废的积分"),
    tile("24 小时内", `${soon}`, soon ? "个到期事件" : "没有到期事件"),
  ].join("")
}

function eventLine(e) {
  const tags = { reset: ["重置", "reset"], expire: ["积分作废", "expire"], until: ["套餐到期", "until"] }
  const [label, cls] = tags[e.type]
  const amount = e.type === "expire" && Number.isFinite(e.amount) ? ` · 剩 ${count(e.amount)}${e.unit ? " " + esc(unitLabel(e.unit)) : ""}` : ""
  const provider = e.provider && e.provider !== e.who ? `<span class="win">${esc(e.provider)}</span>` : ""
  const win = e.win ? windowLabel(e.win, e.provider) : ""
  return `<li class="ev ${cls}">
    <span class="tag ${cls}">${label}</span>
    <span class="who">${esc(e.who)}</span>
    ${provider}
    ${win ? `<span class="win">${esc(win)}</span>` : ""}
    <span class="when">${cd(e.at)}<small>${fmtAbs(e.at)}${amount}</small></span>
  </li>`
}

function usedCell(w) {
  const wallet = w.balance !== null && w.balance !== undefined && !w.amount && !w.limit
  if (w.unlimited) return `<span class="used-text">无限</span>`
  if (wallet) return `<span class="used-text">—</span>`
  // A text-only window ("50 RPM · 2,000,000 TPM") has no share to draw;
  // the vendor's own words are the whole reading.
  if (w.text && w.display) return `<span class="used-text muted text">${esc(w.display)}</span>`
  if (!Number.isFinite(w.used)) return `<span class="used-text">—</span>`

  const pct = Math.min(100, Math.max(0, w.used))
  const level = pct >= 90 ? "high" : pct >= 75 ? "mid" : "low"
  const notes = []
  if (w.display) notes.push(esc(w.display))
  if (w.aside) notes.push("不影响使用")
  if (w.credits) notes.push("用完可继续用积分")
  return `<div class="meter ${level}"><span style="width:${pct}%"></span></div>
    <span class="used-text">${Math.round(w.used)}%</span>
    ${notes.length ? `<span class="note">${notes.join(" · ")}</span>` : ""}`
}

function windowRow(w, provider, detailBelow = false) {
  const reset = w.resetsAt
    ? `${cd(w.resetsAt)}${stamp(w.resetsAt, "", true)}`
    : `<span class="muted">不重置</span>`

  let expire = `<span class="muted">—</span>`
  if (w.runsOutAt && detailBelow) {
    // 每个批次已经在下面逐条列出，汇总再写一次最早的日期会像多出一笔。
    expire = `<span class="muted">见下方明细</span>`
  } else if (w.runsOutAt) {
    expire = `${cd(w.runsOutAt)}${stamp(w.runsOutAt, "", true)}`
  }

  const balance = w.balance !== null && w.balance !== undefined
    ? `<span class="balance">${esc(w.balanceText || count(w.balance))}${w.unit ? " " + esc(unitLabel(w.unit)) : ""}</span>`
    : `<span class="muted">—</span>`
  // 重置后仍保留的额度：写在余额下面，说明这笔不会随重置消失。
  const kept = Number.isFinite(w.outlasts) && w.outlasts > 0
    ? `<span class="note">重置后保留 ${count(w.outlasts)}${w.unit ? " " + esc(unitLabel(w.unit)) : ""}</span>`
    : ""

  return `<tr>
    <td class="win-name">${esc(windowLabel(w.name || "额度", provider))}</td>
    <td class="used">${usedCell(w)}</td>
    <td class="rel">${reset}</td>
    <td class="rel">${expire}</td>
    <td class="num">${balance}${kept}</td>
  </tr>`
}

function accountCard(a) {
  const meta = []
  if (a.plan) meta.push(esc(planLabel(a.plan)))
  if (a.from) meta.push(`来自 ${esc(a.from)}`)
  if (a.until) meta.push(`套餐至 ${fmtAbs(a.until)}`)
  if (a.renew === "auto") meta.push("自动续费")
  if (a.renew === "off") meta.push("不续费")
  const groups = expiryGroupsOf(a)
  // 批次只在下面的到期表里出现一次；窗口表保留汇总和不属于批次的窗口。
  const shown = new Set((groups?.rows || []).map((e) => `${e.at}\n${e.amount}`))
  const windows = (a.windows || []).filter((w) =>
    !(batchRow(w) && (BATCH_PROVIDERS.has(a.provider) || shown.has(`${w.runsOutAt}\n${w.runsOut}`))))
  const batchesListed = windows.some((w) => !batchRow(w)) && (a.windows || []).some(batchRow)
  const rows = windows.map((w) => windowRow(w, a.provider, batchesListed && !batchRow(w))).join("") ||
    `<tr><td colspan="5" class="muted">这个账号没有给出额度窗口</td></tr>`
  const error = a.error ? `<tr><td colspan="5" class="muted">读取失败：${esc(a.error)}</td></tr>` : ""
  const expiring = groups ? expiryTable(groups) : ""
  return `<article class="card">
    <header>
      ${providerMark(a)}
      <span class="name">${esc(accountName(a))}</span>
      <span class="kind">${esc(kindLabel(a.kind))}</span>
      <span class="meta">${meta.join(" · ")}</span>
    </header>
    <div class="table-wrap">
      <table class="windows">
        <thead><tr><th>窗口</th><th>已用</th><th>重置</th><th>积分作废</th><th>余额</th></tr></thead>
        <tbody>${rows}${error}</tbody>
      </table>
    </div>
    ${expiring}
  </article>`
}

// expiryTable is the batches in a table of their own: a source, the moment
// it lapses, what is left and one short status. The window table's last
// column is too narrow for "作废" (it was set one character to a line), and
// the counts read better lined up than folded into a time cell.
function expiryTable(groups) {
  const body = (title, rows) => `<tbody>
    <tr class="group"><td colspan="4">${esc(title)}</td></tr>
    ${rows.length
      ? rows.map(expiringRow).join("")
      : `<tr class="expiring-empty"><td colspan="4" class="muted">没有已知的到期积分</td></tr>`}
  </tbody>`
  return `<section class="expiry">
    <div class="table-wrap">
      <table class="expiry-table">
        <thead><tr><th>来源</th><th>到期时间</th><th class="num">剩余</th><th class="status">状态</th></tr></thead>
        ${body(groups.withinTitle, groups.within)}
        ${groups.later.length ? body(groups.laterTitle, groups.later) : ""}
      </table>
    </div>
  </section>`
}

function expiringRow(e) {
  const amount = Number.isFinite(e.amount)
    ? `${count(e.amount)}${e.unit ? " " + esc(unitLabel(e.unit)) : ""}`
    : `<span class="muted">—</span>`
  return `<tr class="expiring-row">
    <td class="src">${esc(windowLabel(e.name || "积分", e.provider))}</td>
    <td class="when">${cd(e.at)}${stamp(e.at)}</td>
    <td class="num">${amount}</td>
    <td class="status"><span class="badge">作废</span></td>
  </tr>`
}

function sortedAccounts(accounts) {
  const list = [...accounts]
  switch (sortSelect.value) {
    case "provider":
      return list.sort((x, y) => (x.provider || "").localeCompare(y.provider || "") || accountName(x).localeCompare(accountName(y)))
    case "used":
      return list.sort((x, y) => maxUsedOf(y) - maxUsedOf(x))
    default:
      return list.sort((x, y) => soonestOf(x) - soonestOf(y))
  }
}

function waiting(message) {
  app.innerHTML = `<section class="empty">
    <div class="spinner" aria-hidden="true"></div>
    <h2>正在等待额度数据</h2>
    <p>${esc(message || "插件宿主启动后会提供额度数据。")}</p>
  </section>`
  clearTimeout(waitingTimer)
  waitingTimer = setTimeout(loadData, Math.min(RETRY_MS * 2 ** waitAttempts, 30_000))
  waitAttempts += 1
}

function render() {
  const data = window.__MAGPIE_QUOTA_EXPIRY__
  if (!data) {
    sub.textContent = "等待插件宿主…"
    stats.hidden = true
    toolbar.hidden = true
    waiting()
    return
  }
  clearTimeout(waitingTimer)
  waitAttempts = 0

  const accounts = Array.isArray(data.accounts) ? data.accounts : null
  const generated = fmtAbs(data.generatedAt) || "未知时间"
  sub.textContent = accounts
    ? `更新于 ${generated} · ${accounts.length} 个账户`
    : `更新于 ${generated} · 读取失败`

  if (!accounts) {
    stats.hidden = true
    toolbar.hidden = true
    // 错误信息留在页面上：等待区不能把它覆盖掉，否则用户永远看不到原因。
    app.innerHTML = `<div class="banner">${esc(data.error || "没能从网关读到额度。")}</div>
      <section class="empty">
        <div class="spinner" aria-hidden="true"></div>
        <h2>正在等待额度数据</h2>
        <p>确认 magpie 的网关正在运行；页面每 30 秒会再试一次。</p>
      </section>`
    clearTimeout(waitingTimer)
    waitingTimer = setTimeout(loadData, Math.min(RETRY_MS * 2 ** waitAttempts, 30_000))
    waitAttempts += 1
    return
  }

  const events = eventsOf(accounts)
  const now = Date.now()
  const upcoming = events.filter((e) => time(e.at) >= now - FUTURE_WINDOW_MS)

  stats.innerHTML = statsHTML(accounts, events)
  stats.hidden = false
  toolbar.hidden = false

  const banner = data.error
    ? `<div class="banner">上次读取失败：${esc(data.error)}。下面是上一次的读数。</div>`
    : ""

  const next = `<section class="next">
    <h2>最近的到期</h2>
    ${upcoming.length
      ? `<ul class="events">${upcoming.slice(0, 6).map(eventLine).join("")}</ul>`
      : `<p class="muted">没有已知的重置、作废或套餐到期时间。</p>`}
  </section>`

  const cards = sortedAccounts(accounts)
  const list = cards.length
    ? `<section class="cards">${cards.map(accountCard).join("")}</section>`
    : `<section class="empty"><p>没有账户带积分作废时间。</p></section>`

  app.innerHTML = banner + next + list
}

async function loadData(force = false) {
  if (loading) return
  loading = true
  try {
    // 相对地址：页面被 magpie web 挂在带路径前缀的反向代理下时，绝对路径会指错。
    const response = await fetch(force ? "api/data?refresh=1" : "api/data", {
      cache: "no-store",
      headers: { "x-page-token": PAGE_KEY },
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    window.__MAGPIE_QUOTA_EXPIRY__ = await response.json()
  } catch (error) {
    if (!window.__MAGPIE_QUOTA_EXPIRY__) {
      window.__MAGPIE_QUOTA_EXPIRY__ = {
        generatedAt: new Date().toISOString(),
        error: String(error?.message || error),
        accounts: null,
      }
    }
  } finally {
    loading = false
  }
  render()
}

function tick() {
  for (const el of document.querySelectorAll("[data-at]")) {
    el.textContent = fmtRel(el.dataset.at)
    el.className = `cd ${urgency(el.dataset.at)}`
  }
}

function start() {
  loadData()
  setInterval(loadData, POLL_MS)
  setInterval(tick, 1000)
}

refreshButton.addEventListener("click", () => loadData(true))
sortSelect.addEventListener("change", render)
onlyExpiring.addEventListener("change", render)
start()
