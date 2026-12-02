const I18N = {
  en: {
    title: "Cache TTL", lede: "Observed prompt-cache retention from your own Magpie usage history, for every provider.", toggleLabel: "\u4e2d\u6587",
    keepWarm: "KEEP WARM", keepWarmTitle: "Keep the cache warm", keepDescription: "After a reply that used a cache, replay the same request through Magpie just before the vendor's TTL ends, with one output token. Off by default: each ping is billed as a cache read of the whole context.", keepEnable: "Keep warm", keepProviders: "Providers", keepMax: "Max pings", keepInterval: "Interval (s, 0 = auto)", keepSaved: "Saved", keepError: "Could not save", keepActive: "warm conversations", keepPings: "pings", keepCached: "cached tokens", keepNoStatus: "No hook status yet. Restart Magpie after installing, then leave a session idle.", keepRecent: "Recent", keepStopped: "stopped", keepAuto: "auto", keepPrivacy: "Request bodies stay in memory only; no prompt, account or key is written to disk.", keepNoProviders: "No cache-capable provider in this period.", keepShortened: "Shortened by the earliest miss this page has seen.",

    refresh: "Refresh", important: "Important:", notice: "This is an observed range, not a vendor guarantee. A hit proves the cache survived a gap; a later miss at least five minutes after cache activity on a continuous prompt bounds it. Eviction, routing and prompt changes can widen the range.",
    period: "Period", provider: "Provider", account: "Account", model: "Model", observed: "OBSERVED RETENTION", groups: "Provider groups",
    method: "METHOD", how: "How the estimate works",
    hitTitle: "Hit = lower bound", hitBody: "The longest gap between continuous calls in one session with cache_read > 0 shows that at least some cached prefix survived.",
    missTitle: "Miss = upper bound", missBody: "The shortest gap after cache activity with cache_read = 0 bounds retention, when the prompt did not shrink like a compaction and the gap is at least five minutes. A shorter miss means the prompt prefix changed or another backend answered, so it is evidence but not a bound.", missFloor: "A miss under five minutes is not counted: the prompt prefix changed, or another backend answered.",
    declaredTitle: "Declared TTLs stay separate", declaredBody: "The vendor's published lifetime and the writes your calls reported are shown beside the observed range, never merged into it. A split of 1-hour and 5-minute writes is reported by the API; a write with no split is only called the vendor's default where its billing guarantees one.",
    vendors: "VENDORS", vendorTitle: "What each vendor publishes", vendorGroups: "groups",
    warm: "magpie warm window", source: "source", mechanism: "cache", explicit: "explicit TTL", automatic: "automatic", unknown: "not documented",
    notDocumented: "No TTL published", notCounted: "The vendor counts no cache tokens", notCountedNote: "Kiro caches but reports only credits; a zero here is not a miss.",
    unreported: "writes · TTL not reported", via: "via", otherVendors: "Other providers",
    kind_default: "default", kind_extended: "extended", kind_optional: "optional", kind_inMemory: "in memory", kind_measured: "measured", kind_cleared: "cleared", kind_bestEffort: "best effort", kind_explicit: "explicit", kind_implicit: "implicit", ttlHoursDays: "hours–days", ttlPeriodic: "periodic",
    privacy: "Reads usage.jsonl only. No prompt text, request bodies, transcripts or credentials are read or stored.",
    loading: "Reading usage history…", empty: "No continuous-session cache evidence in this period.", error: "Could not read usage history",
    calls: "calls", hitRate: "cache hit rate", pairs: "hit / miss pairs", group: "groups", confidence: "confidence", sessions: "sessions",
    declared: "declared", evidence: "Show recent evidence", gap: "gap", result: "result", prompt: "prompt tokens", cacheRead: "cache read", cacheWrite: "cache write",
    range: "observed range", lower: "lower bound", upper: "upper bound", insufficient: "not enough evidence", conflict: "conflicting evidence", notCountedStatus: "not counted",
    conflictNote: "Misses as early as {upper} conflict with hits. The usage ledger cannot prove the prompt prefix was identical, so only the hit lower bound is shown.",
    high: "high", medium: "medium", low: "low", hit: "hit", miss: "miss", allProviders: "all providers", allAccounts: "all accounts", allModels: "all models",
  },
  zh: {
    title: "Cache TTL", lede: "从你本机的 Magpie 历史用量，观察每家服务商的 Prompt Cache 实际保留时间。", toggleLabel: "English",
    keepWarm: "保持缓存", keepWarmTitle: "让缓存保持有效", keepDescription: "在用过缓存的回复之后，于服务商 TTL 到期前通过 Magpie 重放同一请求，只生成 1 个 token。默认关闭：每次 ping 都按整段上下文的缓存读取计费。", keepEnable: "保持有效", keepProviders: "服务商", keepMax: "最多 ping 次数", keepInterval: "间隔（秒，0 = 自动）", keepSaved: "已保存", keepError: "保存失败", keepActive: "个热会话", keepPings: "次 ping", keepCached: "个缓存 token", keepNoStatus: "还没有 hook 状态。安装后重启 Magpie，再让一个会话闲置一段时间。", keepRecent: "最近", keepStopped: "停止原因", keepAuto: "自动", keepPrivacy: "请求体只留在内存里；不向磁盘写入 prompt、账号或密钥。", keepNoProviders: "这个时间范围内没有支持缓存的服务商。", keepShortened: "已按页面观察到的最早未命中缩短。",

    refresh: "刷新", important: "重要：", notice: "这里是历史观察区间，不是服务商保证值。命中证明缓存在某个间隔后仍存活；连续 prompt 在缓存活动至少 5 分钟后的未命中给出上界。驱逐、路由变化和 prompt 变化都会让区间变宽。",
    period: "时间范围", provider: "服务商", account: "账号", model: "模型", observed: "观察到的保留时间", groups: "服务商分组",
    method: "方法", how: "这个估计是怎么算的",
    hitTitle: "命中 = 下界", hitBody: "同一会话中，连续请求间隔最长且 cache_read > 0 的一次，说明至少有一段缓存前缀存活了这么久。",
    missTitle: "未命中 = 上界", missBody: "缓存活动之后，cache_read = 0 且间隔至少 5 分钟的最短间隔给出上界；prompt 没有像压缩那样明显缩小。更短的未命中说明前缀变了或换了后端，只作证据，不作上界。", missFloor: "5 分钟内的未命中不算过期：prompt 前缀变了，或换了后端。",
    declaredTitle: "声明 TTL 单独显示", declaredBody: "服务商公布的时长和你的调用实际报告的写入，单独显示在观察区间旁边，不混入区间。API 报告了 1h / 5m 拆分的，按拆分显示；没有拆分的写入，只有在计费规则能确定默认时长时才按默认值显示。",
    vendors: "服务商", vendorTitle: "各家服务商公布的缓存规则", vendorGroups: "个分组",
    warm: "Magpie 保温窗口", source: "来源", mechanism: "缓存方式", explicit: "显式 TTL", automatic: "自动", unknown: "未记录",
    notDocumented: "未公布时长", notCounted: "服务商不统计缓存 token", notCountedNote: "Kiro 有缓存，但只报告 credits；这里的 0 不是未命中。",
    unreported: "写入 · TTL 未报告", via: "经由", otherVendors: "其他服务商",
    kind_default: "默认", kind_extended: "扩展", kind_optional: "可选", kind_inMemory: "内存", kind_measured: "实测", kind_cleared: "清理", kind_bestEffort: "尽力而为", kind_explicit: "显式", kind_implicit: "隐式", ttlHoursDays: "数小时–数天", ttlPeriodic: "周期清理",
    privacy: "只读取 usage.jsonl；不读取、不保存 prompt 正文、请求体、会话记录或凭据。",
    loading: "正在读取历史用量…", empty: "这个时间范围内没有连续会话的缓存证据。", error: "无法读取历史用量",
    calls: "次调用", hitRate: "缓存命中率", pairs: "命中 / 未命中对", group: "个分组", confidence: "置信度", sessions: "会话",
    declared: "声明", evidence: "查看最近证据", gap: "间隔", result: "结果", prompt: "prompt tokens", cacheRead: "cache read", cacheWrite: "cache write",
    range: "观察区间", lower: "下界", upper: "上界", insufficient: "证据不足", conflict: "证据冲突", notCountedStatus: "未统计",
    conflictNote: "最早 {upper} 的未命中与命中冲突。用量账本无法证明 prompt 前缀完全相同，因此只显示命中下界。",
    high: "高", medium: "中", low: "低", hit: "命中", miss: "未命中", allProviders: "全部服务商", allAccounts: "全部账号", allModels: "全部模型",
  },
}

const $ = (selector) => document.querySelector(selector)
const token = $('meta[name="cache-ttl-token"]')?.content || ""
function storedLanguage() {
  try { return localStorage.getItem("cache-ttl-lang") } catch { return null }
}
function storeLanguage(value) {
  try { localStorage.setItem("cache-ttl-lang", value) } catch {}
}
const query = new URLSearchParams(location.search)
const queryLang = query.get("lang")
let lang = queryLang === "zh" ? "zh" : queryLang === "en" ? "en" : storedLanguage() === "zh" ? "zh" : "en"
if (query.get("theme") === "light" || query.get("theme") === "dark") document.documentElement.dataset.theme = query.get("theme")
let current = null
let keepalive = null
let loading = false

function t(key) { return I18N[lang][key] || I18N.en[key] || key }
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]))
}
function number(value) { return new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US").format(value || 0) }
function percent(value) { return `${((value || 0) * 100).toFixed(1)}%` }
function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—"
  const s = Math.round(seconds)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}
function ttlText(ttl) {
  if (ttl === "hours-days") return t("ttlHoursDays")
  if (ttl === "periodic") return t("ttlPeriodic")
  return ttl
}
function confidenceText(value) {
  const word = t(value)
  return lang === "zh" ? `${word}${t("confidence")}` : `${word} ${t("confidence")}`
}
function kindText(kind) {
  if (!kind) return ""
  return t(`kind_${kind.replace(/-([a-z])/g, (_, c) => c.toUpperCase())}`)
}
function observedText(observed) {
  if (!observed) return "—"
  if (observed.status === "range") return `${duration(observed.lowerSeconds)} – ${duration(observed.upperSeconds)}`
  if (observed.status === "lower-bound") return `≥ ${duration(observed.lowerSeconds)}`
  if (observed.status === "upper-bound") return `≤ ${duration(observed.upperSeconds)}`
  if (observed.status === "conflict") return `≥ ${duration(observed.lowerSeconds)}`
  return "—"
}
function observedLabel(observed) {
  const status = observed?.status
  if (status === "lower-bound") return t("lower")
  if (status === "upper-bound") return t("upper")
  if (status === "conflict") return t("conflict")
  if (status === "range") return t("range")
  if (status === "not-counted") return t("notCountedStatus")
  return t("insufficient")
}
function declaredNote(profile, item) {
  const found = (profile?.declared || []).find((entry) => entry.ttl === item.ttl)
  return found?.note || (item.source === "reported" ? t("kind_measured") : "")
}
function profileLabel(group) {
  return group.profile?.label || group.provider || t("otherVendors")
}
function applyLanguage() {
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en"
  document.querySelectorAll("[data-i18n]").forEach((element) => { element.textContent = t(element.dataset.i18n) })
  $("#lang").textContent = t("toggleLabel")
  $("#provider").placeholder = t("allProviders")
  $("#account").placeholder = t("allAccounts")
  $("#model").placeholder = t("allModels")
  if (current) render(current)
}
function evidenceRows(group) {
  if (!group.evidence?.length) return ""
  return `<details><summary>${escapeHtml(t("evidence"))} (${group.evidence.length})</summary><table><thead><tr><th>${escapeHtml(t("gap"))}</th><th>${escapeHtml(t("result"))}</th><th>${escapeHtml(t("prompt"))}</th><th>${escapeHtml(t("cacheRead"))}</th><th>${escapeHtml(t("cacheWrite"))}</th></tr></thead><tbody>${group.evidence.slice(-20).reverse().map((item) => `<tr><td>${escapeHtml(duration(item.gapSeconds))}</td><td><span class="dot ${item.outcome}${item.counted === false ? " uncounted" : ""}"${item.counted === false ? ` title="${escapeHtml(t("missFloor"))}"` : ""}></span>${escapeHtml(t(item.outcome))}</td><td>${number(item.promptTokens)}</td><td>${number(item.cacheRead)}</td><td>${number(item.cacheWrite)}</td></tr>`).join("")}</tbody></table></details>`
}
function ttlChips(group) {
  const chips = []
  for (const item of group.declaredTtls || []) {
    const note = declaredNote(group.profile, item)
    const title = note ? ` title="${escapeHtml(note)}"` : ""
    chips.push(`<span class="chip"${title}>${escapeHtml(t("declared"))} ${escapeHtml(item.ttl)} · ${number(item.tokens)} tok</span>`)
  }
  if (group.unreportedWriteTokens > 0) {
    chips.push(`<span class="chip unknown-ttl">${number(group.unreportedWriteTokens)} tok · ${escapeHtml(t("unreported"))}</span>`)
  }
  return chips.length ? `<div class="declared">${chips.join("")}</div>` : ""
}
function mechanismChip(profile) {
  if (!profile) return ""
  return `<span class="mech ${escapeHtml(profile.mechanism)}">${escapeHtml(t(profile.mechanism))}</span>`
}
function notCountedNote(group) {
  if (group.observed?.status !== "not-counted") return ""
  return `<p class="not-counted">${escapeHtml(t("notCountedNote"))}</p>`
}
function groupCard(group) {
  const observed = group.observed || { status: "insufficient", confidence: "low" }
  const conflict = observed.status === "conflict" ? `<p class="conflict-note">${escapeHtml(t("conflictNote").replace("{upper}", duration(observed.upperSeconds)))}</p>` : ""
  const route = group.upstream ? `${group.provider} <span class="muted">${escapeHtml(t("via"))}</span> ${group.upstream}` : group.provider
  return `<article class="group">
    <div class="group-top">
      <div class="group-name"><h3>${escapeHtml(profileLabel(group))} <span class="badge ${observed.confidence}">${escapeHtml(confidenceText(observed.confidence))}</span> ${mechanismChip(group.profile)}</h3><p>${escapeHtml(route)} · ${escapeHtml(group.account || "—")} · ${escapeHtml(group.model)}</p></div>
      <div class="ttl"><strong>${escapeHtml(observedText(observed))}</strong><span>${escapeHtml(observedLabel(observed))}</span></div>
    </div>
    <div class="metrics"><span><b>${number(group.calls)}</b> ${escapeHtml(t("calls"))}</span><span><b>${percent(group.hitRate)}</b> ${escapeHtml(t("hitRate"))}</span><span><b>${number(observed.hitSamples)} / ${number(observed.missSamples)}</b> ${escapeHtml(t("pairs"))}</span><span><b>${number(observed.sessions)}</b> ${escapeHtml(t("sessions"))}</span></div>
    ${notCountedNote(group)}${conflict}${ttlChips(group)}${evidenceRows(group)}
  </article>`
}
function vendorKey(group) {
  return group.profile?.id === "other" ? `other:${group.provider}` : group.profile?.id || `other:${group.provider}`
}
function vendorCard(profile, groups, provider) {
  const label = profile.label || provider || t("otherVendors")
  const declared = profile.declared?.length
    ? profile.declared.map((item) => `<span class="chip"${item.note ? ` title="${escapeHtml(item.note)}"` : ""}>${escapeHtml(ttlText(item.ttl))}${item.kind ? ` · ${escapeHtml(kindText(item.kind))}` : ""}</span>`).join("")
    : `<span class="muted">${escapeHtml(t("notDocumented"))}</span>`
  const source = profile.source ? ` <a href="${escapeHtml(profile.source)}" target="_blank" rel="noreferrer noopener">${escapeHtml(t("source"))}</a>` : ""
  const noteText = profile.note?.[lang] || profile.note?.en || ""
  const note = noteText ? `<p class="vendor-note">${escapeHtml(noteText)}</p>` : ""
  return `<article class="vendor">
    <div class="vendor-top"><div><h3>${escapeHtml(label)} ${mechanismChip(profile)}</h3><p class="muted">${number(groups)} ${escapeHtml(t("vendorGroups"))}</p></div><div class="vendor-warm"><span>${escapeHtml(t("warm"))}</span><strong>${profile.warmSeconds ? escapeHtml(duration(profile.warmSeconds)) : "—"}</strong></div></div>
    <div class="declared">${declared}</div>${note}<p class="vendor-source">${source}</p>
  </article>`
}
function keepProfiles() {
  const by = new Map()
  for (const group of current?.groups || []) {
    const profile = group.profile
    if (!profile || !(profile.keepaliveSeconds > 0)) continue
    const vendor = profile.keepaliveSeconds
    let seconds = vendor
    const upper = group.observed?.upperSeconds
    if (Number.isFinite(upper) && upper > 0) seconds = Math.min(seconds, Math.max(120, Math.round(upper * 0.8)))
    const seen = by.get(profile.id)
    if (!seen) by.set(profile.id, { id: profile.id, label: profile.label || group.provider, seconds, vendor })
    else {
      seen.seconds = Math.min(seen.seconds, seconds)
      seen.vendor = Math.min(seen.vendor, vendor)
    }
  }
  return [...by.values()].sort((a, b) => a.label.localeCompare(b.label))
}
function renderKeepalive(data) {
  const box = $("#keepalive")
  if (!box) return
  const settings = data?.settings || {}
  const status = data?.status || null
  const providers = keepProfiles()
  const providerRows = providers.length ? providers.map((profile) => `<label class="keep-check"><input type="checkbox" data-keep-provider="${escapeHtml(profile.id)}" ${settings.providers?.[profile.id] === true ? "checked" : ""}> <span>${escapeHtml(profile.label)}</span> <span class="muted"${profile.seconds < profile.vendor ? ` title="${escapeHtml(t("keepShortened"))}"` : ""}>${escapeHtml(duration(profile.seconds))}</span></label>`).join("") : `<span class="muted">${escapeHtml(t("keepNoProviders"))}</span>`
  const totals = status?.totals || {}
  const recent = (status?.recent || []).slice(-5).reverse()
  const statusLine = status
    ? `<div class="keep-status">${number(status.conversations?.length || 0)} ${escapeHtml(t("keepActive"))} · ${number(totals.pings || 0)} ${escapeHtml(t("keepPings"))} · ${number(totals.cacheRead || 0)} ${escapeHtml(t("keepCached"))}</div>`
    : `<div class="keep-status muted">${escapeHtml(t("keepNoStatus"))}</div>`
  const recentRows = recent.length ? `<div class="keep-recent"><span class="muted">${escapeHtml(t("keepRecent"))}</span>${recent.map((item) => `<span class="keep-chip">${escapeHtml(item.profile || item.provider)}/${escapeHtml(item.model)} · ${number(item.pings)} ${escapeHtml(t("keepPings"))} · ${escapeHtml(item.stopped || "")}</span>`).join("")}</div>` : ""
  box.innerHTML = `<div class="keep-head">
      <label class="keep-toggle"><input type="checkbox" id="keep-enabled" ${settings.enabled ? "checked" : ""}> <strong>${escapeHtml(t("keepEnable"))}</strong></label>
      <span id="keep-save-status" class="muted"></span>
    </div>
    <p class="keep-warning">${escapeHtml(t("keepDescription"))}</p>
    <div class="keep-fields">
      <label><span>${escapeHtml(t("keepMax"))}</span><input id="keep-max" type="number" min="1" max="50" value="${number(settings.maxPings || 6)}"></label>
      <label><span>${escapeHtml(t("keepInterval"))}</span><input id="keep-interval" type="number" min="0" max="86400" value="${number(settings.intervalOverride || 0)}" placeholder="${escapeHtml(t("keepAuto"))}"></label>
    </div>
    <div class="keep-providers"><span class="muted">${escapeHtml(t("keepProviders"))}</span>${providerRows}</div>
    ${statusLine}${recentRows}
    <p class="keep-privacy">${escapeHtml(t("keepPrivacy"))}</p>`
  for (const field of box.querySelectorAll("input")) field.addEventListener("change", saveKeepalive)
}
async function saveKeepalive() {
  const providers = { ...(keepalive?.settings?.providers || {}) }
  document.querySelectorAll("[data-keep-provider]").forEach((field) => { providers[field.dataset.keepProvider] = field.checked })
  const settings = {
    enabled: $("#keep-enabled")?.checked === true,
    providers,
    maxPings: Number($("#keep-max")?.value) || 6,
    intervalOverride: Number($("#keep-interval")?.value) || 0,
  }
  try {
    const response = await fetch("api/keepalive", {
      method: "POST",
      headers: { "x-cache-ttl-token": token, "content-type": "application/json" },
      body: JSON.stringify(settings),
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`)
    keepalive = { ...keepalive, settings: body.settings }
    renderKeepalive(keepalive)
    const saved = $("#keep-save-status")
    if (saved) saved.textContent = t("keepSaved")
  } catch (error) {
    const saved = $("#keep-save-status")
    if (saved) saved.textContent = `${t("keepError")}: ${error.message}`
  }
}
async function loadKeepalive() {
  try {
    const response = await fetch("api/keepalive", { headers: { "x-cache-ttl-token": token } })
    if (!response.ok) return
    keepalive = await response.json()
    renderKeepalive(keepalive)
  } catch {}
}
function render(body) {
  current = body
  const totals = body.totals
  $("#overview").innerHTML = [
    [number(totals.usableRows), t("calls")],
    [percent(totals.usableRows ? (body.groups.reduce((sum, group) => sum + group.cacheRead, 0) / Math.max(1, body.groups.reduce((sum, group) => sum + group.promptTokens, 0))) : 0), t("hitRate")],
    [`${number(totals.hitPairs)} / ${number(totals.missPairs)}`, t("pairs")],
    [number(body.groups.length), t("group")],
  ].map(([value, label]) => `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("")
  $("#group-count").textContent = `${number(body.groups.length)} ${t("group")}`
  $("#groups").innerHTML = body.groups.length ? body.groups.map(groupCard).join("") : `<div class="empty">${escapeHtml(t("empty"))}</div>`
  const vendors = new Map()
  for (const group of body.groups) {
    const key = vendorKey(group)
    const item = vendors.get(key) || { profile: group.profile, provider: group.provider, groups: 0 }
    item.groups++
    vendors.set(key, item)
  }
  const vendorList = [...vendors.values()].sort((a, b) => b.groups - a.groups || (a.profile?.label || a.provider).localeCompare(b.profile?.label || b.provider))
  $("#vendors").innerHTML = vendorList.length ? vendorList.map((item) => vendorCard(item.profile, item.groups, item.provider)).join("") : `<div class="empty">${escapeHtml(t("empty"))}</div>`
  $("#source").textContent = body.source?.usageFile ? `${body.source.usageFile}${body.source.parseErrors ? ` · ${body.source.parseErrors} parse errors` : ""}` : ""
  renderKeepalive(keepalive || { settings: {}, status: null })
}
async function load() {
  if (loading) return
  loading = true
  $("#status").textContent = t("loading")
  const params = new URLSearchParams({ days: $("#days").value })
  for (const key of ["provider", "account", "model"]) if ($(`#${key}`).value.trim()) params.set(key, $(`#${key}`).value.trim())
  try {
    const response = await fetch(`api/summary?${params}`, { headers: { "x-cache-ttl-token": token } })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`)
    render(body)
    await loadKeepalive()
    $("#status").textContent = new Date(body.generatedAt).toLocaleString()
  } catch (error) {
    $("#status").textContent = `${t("error")}: ${error.message}`
  } finally {
    loading = false
  }
}
$("#refresh").addEventListener("click", load)
$("#lang").addEventListener("click", () => { lang = lang === "zh" ? "en" : "zh"; storeLanguage(lang); applyLanguage() })
for (const id of ["days", "provider", "account", "model"]) $(`#${id}`).addEventListener("change", load)
applyLanguage()
load()
setInterval(load, 60_000)
