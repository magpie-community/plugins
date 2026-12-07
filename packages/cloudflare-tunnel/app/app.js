/* Cloudflare Tunnel — the page. Plain classic script on purpose: the page
   lives in magpie's opaque-origin sandbox, where module scripts need CORS. */
;(function () {
  "use strict"

  // ---------------------------------------------------------------- setup --
  const q = new URLSearchParams(location.search)
  const meta = document.querySelector('meta[name="cft-token"]')
  const TOKEN = meta ? meta.getAttribute("content") : ""
  const rawLang = String(q.get("lang") || navigator.language || "en").toLowerCase()
  const isZh = /^zh(?:-|$)/.test(rawLang) && !/^zh-(tw|hk|mo|hant)\b/.test(rawLang)

  const S = {
    lang: isZh ? "zh" : "en",
    theme: q.get("theme") === "dark" ? "dark" : q.get("theme") === "light" ? "light" : null,
    view: (location.hash || "#overview").replace(/^#/, "") || "overview",
    data: null,
    schema: null,
    tunnels: null,
    detected: null,
    zones: null,
    records: null,
    zoneId: "",
    ui: {
      newShare: false,
      shareMode: "quick",
      expanded: {},
      tab: {},
      tunnelLogTimer: null,
      shareLogTimer: null,
      loading: {},
      error: "",
      lastRender: 0
    }
  }

  const L = (zh, en) => (S.lang === "zh" ? zh : en)

  if (S.theme) document.documentElement.setAttribute("data-theme", S.theme)
  else S.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"

  // ---------------------------------------------------------------- utils --
  const $ = (sel, root) => (root || document).querySelector(sel)
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel))

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  }

  function fmtRel(ts) {
    if (!ts) return ""
    const d = Date.now() - Number(ts)
    if (d < 0) return L("刚刚", "just now")
    const s = Math.round(d / 1000)
    if (s < 45) return L(`${s} 秒前`, `${s}s ago`)
    const m = Math.round(s / 60)
    if (m < 60) return L(`${m} 分钟前`, `${m}m ago`)
    const h = Math.round(m / 60)
    if (h < 24) return L(`${h} 小时前`, `${h}h ago`)
    return L(`${Math.round(h / 24)} 天前`, `${Math.round(h / 24)}d ago`)
  }

  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    if (m < 60) return `${m}m ${s % 60}s`
    return `${Math.floor(m / 60)}h ${m % 60}m`
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname
    } catch {
      return url
    }
  }

  function copyText(text) {
    const done = (ok) => {
      if (ok) toast(L("已复制", "Copied"), "ok")
      else {
        openModal({
          title: L("复制这段文字", "Copy this text"),
          body: `<p class="muted small">${L("页面无法直接写入剪贴板，请手动复制：", "The page cannot write to the clipboard here; copy it by hand:")}</p><textarea class="textarea" rows="4" readonly data-select>${esc(text)}</textarea>`,
          footer: `<button class="btn" data-act="modal-close">${L("关闭", "Close")}</button>`
        })
        setTimeout(() => {
          const t = $("#modal-root textarea")
          if (t) {
            t.focus()
            t.select()
          }
        }, 40)
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(fallbackCopy(text)))
    } else done(fallbackCopy(text))
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement("textarea")
      ta.value = text
      ta.style.position = "fixed"
      ta.style.opacity = "0"
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand("copy")
      ta.remove()
      return ok
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- icons --
  const ICONS = {
    overview: '<path d="M4 13h6V4H4v9Zm10 7h6V11h-6v9ZM4 20h6v-4H4v4Zm10-13h6V4h-6v3Z"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
    tunnel: '<path d="M4 18V9a8 8 0 0 1 16 0v9"/><path d="M8 18v-7a4 4 0 0 1 8 0v7"/><path d="M2 18h20"/>',
    port: '<rect x="4" y="4" width="16" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z"/>',
    network: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M5 16v-4h14v4"/>',
    pulse: '<path d="M3 12h4l2-6 3 12 2-6h7"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 4.6 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 11.5 4a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 22 11a2 2 0 1 1 0 4Z"/>',
    play: '<path d="M7 4.5v15l12-7.5-12-7.5Z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    restart: '<path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8"/><path d="M21 3v5h-5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/><path d="M10 11v5M14 11v5"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    external: '<path d="M14 3h7v7M21 3l-9 9"/><path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/>',
    chev: '<path d="m9 6 6 6-6 6"/>',
    alert: '<path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5M12 17h.01"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7h.01M7 16h.01"/>',
    shield: '<path d="M12 3 5 6v6c0 4.4 3 8 7 9 4-1 7-4.6 7-9V6l-7-3Z"/>',
    terminal: '<path d="m5 7 5 5-5 5M13 17h6"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
    edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.7"/><path d="M20 4v7h-7"/>',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .3-8A5.7 5.7 0 0 0 6.4 9 4 4 0 0 0 7 18Z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    logs: '<path d="M4 5h16M4 10h16M4 15h10M4 20h7"/>'
  }

  function ic(name, cls) {
    const p = ICONS[name] || ICONS.cloud
    return `<svg class="${cls || ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
  }

  // ---------------------------------------------------------------- api ----
  async function api(path, opts) {
    const o = opts || {}
    // magpie serves the page under /_magpie/plugin/<hash>/_magpie/service/, so
    // resolve against the document's own directory instead of the origin.
    const u = new URL(String(path).replace(/^\/+/, ""), document.baseURI)
    u.searchParams.set("k", TOKEN)
    if (o.query) for (const [k, v] of Object.entries(o.query)) if (v !== undefined && v !== null) u.searchParams.set(k, v)
    const res = await fetch(u.toString(), {
      method: o.method || "GET",
      headers: { "content-type": "application/json", "x-cft-token": TOKEN },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      credentials: "omit",
      cache: "no-store"
    })
    let data = null
    try {
      data = await res.json()
    } catch {
      data = {}
    }
    if (res.status === 403 && data && data.reload) {
      location.reload()
      throw new Error("reloading")
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || res.statusText || "request failed")
      err.status = res.status
      err.data = data
      throw err
    }
    return data
  }

  // --------------------------------------------------------------- toast --
  function toast(msg, kind, ms) {
    const el = document.createElement("div")
    el.className = "toast " + (kind || "")
    el.innerHTML = `${ic(kind === "err" ? "alert" : "check")}<span class="grow">${esc(msg)}</span>`
    $("#toasts").appendChild(el)
    setTimeout(() => {
      el.style.opacity = "0"
      el.style.transform = "translateY(4px)"
      el.style.transition = "opacity .2s, transform .2s"
      setTimeout(() => el.remove(), 220)
    }, ms || 3600)
  }

  function fail(e) {
    toast((e && e.message) || String(e), "err", 6000)
  }

  // --------------------------------------------------------------- modal --
  function openModal(cfg) {
    const root = $("#modal-root")
    root.hidden = false
    root.innerHTML = `<div class="modal ${cfg.wide ? "wide" : ""}" role="dialog" aria-modal="true">
      <div class="modal-h"><b>${esc(cfg.title)}</b><span class="grow"></span>${cfg.head || ""}<button class="btn ghost icon sm" data-act="modal-close" aria-label="${L("关闭", "Close")}">${ic("x")}</button></div>
      <div class="modal-b">${cfg.body || ""}</div>
      ${cfg.footer ? `<div class="modal-f">${cfg.footer}</div>` : ""}
    </div>`
    setTimeout(() => {
      const first = $("#modal-root .modal-b input, #modal-root .modal-b select, #modal-root .modal-b textarea")
      if (first) first.focus()
    }, 50)
  }

  function closeModal() {
    const root = $("#modal-root")
    root.hidden = true
    root.innerHTML = ""
  }

  // ------------------------------------------------------- schema fields --
  const GROUP_LABEL = {
    network: L("连接", "Connection"),
    connection: L("连接", "Connection"),
    logs: L("日志与指标", "Logs & metrics"),
    tls: L("TLS", "TLS"),
    http: L("HTTP", "HTTP"),
    access: L("Access 校验", "Access validation"),
    advanced: L("高级", "Advanced")
  }

  function fieldHtml(f, value) {
    const id = "f_" + f.key + "_" + Math.random().toString(36).slice(2, 7)
    const label = L(f.label.zh, f.label.en)
    const help = f.help ? `<span class="hint">${esc(L(f.help.zh, f.help.en))}</span>` : ""
    let control = ""
    if (f.type === "bool") {
      control = `<label class="switch"><input type="checkbox" data-k="${esc(f.key)}" data-t="bool" ${value ? "checked" : ""}><span class="track"></span><span>${value ? L("开启", "On") : L("关闭", "Off")}</span></label>`
      return `<div class="field"><label>${esc(label)}</label>${control}${help}</div>`
    }
    if (f.type === "enum") {
      const opts = (f.values || []).map((v) => `<option value="${esc(v.value)}" ${String(value) === String(v.value) ? "selected" : ""}>${esc(v.label || v.value)}</option>`).join("")
      control = `<select class="select" id="${id}" data-k="${esc(f.key)}" data-t="enum">${opts}</select>`
    } else if (f.type === "int") {
      control = `<input class="input" id="${id}" type="number" data-k="${esc(f.key)}" data-t="int" value="${esc(value)}" min="${f.min == null ? "" : f.min}" max="${f.max == null ? "" : f.max}">`
    } else if (f.type === "list") {
      control = `<textarea class="textarea" id="${id}" data-k="${esc(f.key)}" data-t="list" rows="2" placeholder="${esc(f.placeholder || "")}">${esc((value || []).join("\n"))}</textarea>`
    } else if (f.type === "map") {
      const text = Object.entries(value || {}).map(([k, v]) => `${k}=${v}`).join("\n")
      control = `<textarea class="textarea" id="${id}" data-k="${esc(f.key)}" data-t="map" rows="2" placeholder="key=value">${esc(text)}</textarea>`
    } else {
      control = `<input class="input" id="${id}" type="text" data-k="${esc(f.key)}" data-t="${esc(f.type)}" value="${esc(value)}" placeholder="${esc(f.placeholder || "")}" spellcheck="false">`
    }
    return `<div class="field"><label for="${id}">${esc(label)}</label>${control}${help}</div>`
  }

  function fieldsHtml(fields, values, opts) {
    const o = opts || {}
    const groups = new Map()
    for (const f of fields) {
      if (o.skip && o.skip.includes(f.key)) continue
      const g = f.group || "advanced"
      if (f.advanced && !o.advanced) continue
      if (!groups.has(g)) groups.set(g, [])
      groups.get(g).push(f)
    }
    let html = ""
    for (const [g, list] of groups) {
      const open = o.openGroups ? o.openGroups.includes(g) : g !== "advanced"
      html += `<details class="block" ${open ? "open" : ""}>
        <summary>${ic("chev", "chev")} ${esc(GROUP_LABEL[g] || g)}</summary>
        <div class="body"><div class="form-grid">${list.map((f) => fieldHtml(f, values[f.key])).join("")}</div></div>
      </details>`
    }
    return html
  }

  function readFields(root, fields) {
    const out = {}
    for (const f of fields) {
      const el = root.querySelector(`[data-k="${f.key}"]`)
      if (!el) continue
      if (f.type === "bool") out[f.key] = Boolean(el.checked)
      else if (f.type === "int") out[f.key] = el.value === "" ? f.default : Number(el.value)
      else if (f.type === "list") out[f.key] = el.value.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean)
      else if (f.type === "map") {
        const m = {}
        for (const line of el.value.split("\n")) {
          const s = line.trim()
          if (!s) continue
          const i = s.indexOf("=")
          if (i > 0) m[s.slice(0, i).trim()] = s.slice(i + 1).trim()
        }
        out[f.key] = m
      } else out[f.key] = el.value
    }
    return out
  }

  // ---------------------------------------------------------------- nav ---
  const NAV = [
    { id: "overview", zh: "概览", en: "Overview", icon: "overview" },
    { id: "shares", zh: "分享", en: "Shares", icon: "share" },
    { id: "tunnels", zh: "隧道", en: "Tunnels", icon: "tunnel" },
    { id: "ports", zh: "端口", en: "Ports", icon: "port" },
    { id: "dns", zh: "DNS", en: "DNS", icon: "globe" },
    { id: "private", zh: "私有网络", en: "Private network", icon: "network" },
    { id: "diagnostics", zh: "诊断", en: "Diagnostics", icon: "pulse" },
    { id: "settings", zh: "设置", en: "Settings", icon: "settings" }
  ]

  function navHtml() {
    const counts = (S.data && S.data.counts) || {}
    const badge = { shares: counts.running ? String(counts.running) : "", tunnels: counts.tunnels ? String(counts.tunnels) : "", ports: counts.ports ? String(counts.ports) : "" }
    return NAV.map(
      (n) => `<a href="#${n.id}" class="${S.view === n.id ? "active" : ""}" data-view="${n.id}">
        ${ic(n.icon)}<span>${esc(L(n.zh, n.en))}</span>${badge[n.id] ? `<span class="badge">${esc(badge[n.id])}</span>` : ""}</a>`
    ).join("")
  }

  function sideFoot() {
    const d = S.data
    const cf = d && d.cloudflared
    const rt = d ? Object.values(d.runtime || {}) : []
    const running = rt.filter((r) => r.status === "running").length
    return `
      <div class="row"><span class="dot ${running ? "ok" : ""}"></span><span class="txt">${running ? L(`${running} 个连接运行中`, `${running} running`) : L("没有运行中的隧道", "Nothing running")}</span></div>
      <div class="row"><span class="dot ${cf && cf.ok ? "ok" : "err"}"></span><span class="txt mono" title="${esc(cf && cf.path)}">${esc(cf && cf.ok ? "cloudflared " + cf.version : L("未找到 cloudflared", "cloudflared missing"))}</span></div>
      <div class="row"><span class="dot ${d && d.loggedIn ? "ok" : "warn"}"></span><span class="txt">${d && d.loggedIn ? L("已登录 Cloudflare", "Signed in to Cloudflare") : L("未登录 Cloudflare", "Not signed in")}</span></div>`
  }

  function topbar(title, sub, actions) {
    return `<h1>${esc(title)}</h1>
      <div class="acts">${actions || ""}
      <button class="btn ghost icon" data-act="toggle-theme" title="${L("切换亮暗", "Toggle theme")}">${ic(S.theme === "dark" ? "sun" : "moon")}</button>
      <button class="btn ghost icon" data-act="refresh" title="${L("刷新", "Refresh")}">${ic("refresh")}</button></div>
      <div class="sub">${esc(sub || "")}</div>`
  }

  // ------------------------------------------------------------- render ---
  function render() {
    const d = S.data
    if (!d) return
    document.documentElement.lang = S.lang === "zh" ? "zh-CN" : "en"
    $("#nav").innerHTML = navHtml()
    $("#side-foot").innerHTML = sideFoot()
    const view = VIEWS[S.view] || VIEWS.overview
    $("#top").innerHTML = topbar(view.title(), view.sub(), view.actions ? view.actions() : "")
    $("#content").innerHTML = view.body()
    if (view.after) view.after()
    S.ui.lastRender = Date.now()
  }

  function go(view) {
    if (!VIEWS[view]) view = "overview"
    S.view = view
    if (location.hash !== "#" + view) history.replaceState(null, "", "#" + view)
    render()
    $("#content").scrollTop = 0
    if (view === "tunnels" && !S.tunnels) loadTunnels()
    if (view === "ports" && !S.detected) loadDetected()
  }

  // ------------------------------------------------------------- pieces ---
  function pill(kind, text) {
    return `<span class="pill ${kind}">${text}</span>`
  }

  function runtimePill(rt) {
    if (!rt) return pill("", L("已停止", "Stopped"))
    if (rt.status === "running") return pill("ok", `<span class="dot ok"></span>${L("运行中", "Running")}`)
    if (rt.status === "starting") return pill("warn", `<span class="dot warn"></span>${L("启动中", "Starting")}`)
    if (rt.status === "restarting") return pill("warn", `<span class="dot warn"></span>${L("重启中", "Restarting")}`)
    if (rt.status === "external") return pill("info", L("外部运行", "Running elsewhere"))
    if (rt.status === "error") return pill("err", `<span class="dot err"></span>${L("出错", "Error")}`)
    return pill("", L("已停止", "Stopped"))
  }

  function dnsPill(state) {
    if (state === "created") return pill("ok", "DNS ✓")
    if (state === "error") return pill("err", "DNS ✕")
    if (state === "none") return pill("warn", L("DNS 未创建", "No DNS"))
    return pill("", "DNS ?")
  }

  function modePill(mode) {
    return mode === "custom" ? pill("accent", L("自定义域名", "Custom domain")) : pill("info", L("随机域名", "Random address"))
  }

  function urlBox(url, { stale = false, copy = true } = {}) {
    if (!url) return ""
    return `<div class="url ${stale ? "stale" : ""}">
      ${ic("link")}
      <a class="grow" href="${esc(url)}" target="_blank" rel="noreferrer" data-act="open-url" data-url="${esc(url)}">${esc(url)}</a>
      ${stale ? `<span class="small">${L("上次的临时地址", "last address")}</span>` : ""}
      ${copy ? `<button class="btn ghost icon sm" data-act="copy" data-text="${esc(url)}" title="${L("复制", "Copy")}">${ic("copy")}</button>` : ""}
    </div>`
  }

  function logsBox(lines, empty) {
    if (!lines || !lines.length) return `<div class="logs">${empty ? `<div class="l">${esc(empty)}</div>` : ""}</div>`
    return `<div class="logs">${lines
      .map((l) => {
        const cls = /\bERR\b|error|failed/i.test(l) ? "err" : /\bWRN\b|warn/i.test(l) ? "warn" : /^\$ /.test(l) ? "cmd" : ""
        return `<div class="l ${cls}">${esc(l)}</div>`
      })
      .join("")}</div>`
  }

  function setting(key, def) {
    const st = S.data && S.data.settings
    return st && st[key] !== undefined ? st[key] : def
  }

  function tunnelSelect(name, selected, emptyLabel) {
    const list = (S.data && S.data.tunnels) || []
    return `<select class="select" name="${name}">
      ${emptyLabel ? `<option value="">${esc(emptyLabel)}</option>` : ""}
      ${list.map((t) => `<option value="${esc(t.id)}" ${t.id === selected ? "selected" : ""}>${esc(t.name)}${t.management === "remote" ? " (remote)" : ""}</option>`).join("")}
    </select>`
  }

  // -------------------------------------------------------------- views ---
  const VIEWS = {}

  // ---- overview
  VIEWS.overview = {
    title: () => L("概览", "Overview"),
    sub: () => L("随机地址分享本地端口，或用自定义域名固定下来。", "Share a local port behind a random address, or pin it to your own domain."),
    actions: () => `<button class="btn primary" data-act="new-share" data-mode="quick">${ic("plus")} ${L("新建分享", "New share")}</button>`,
    body() {
      const d = S.data
      const pending = d.pendingAutostart || []
      const cf = d.cloudflared || {}
      const shares = d.shares || []
      const running = shares.filter((s) => s.runtime.status === "running")
      const counts = d.counts || {}
      let html = ""

      if (pending.length) {
        const shares = pending.filter((p) => p.kind === "share").length
        const tunnels = pending.length - shares
        const what = tunnels && shares ? L(`${shares} 个分享和 ${tunnels} 个隧道`, `${shares} share${shares === 1 ? "" : "s"} and ${tunnels} tunnel${tunnels === 1 ? "" : "s"}`) : tunnels ? L(`${tunnels} 个隧道`, `${tunnels} tunnel${tunnels === 1 ? "" : "s"}`) : L(`${shares} 个分享`, `${shares} share${shares === 1 ? "" : "s"}`)
        html += `<div class="banner">
          ${ic("clock")}
          <div class="grow"><b>${L(`${what}设了自动启动`, `${what} ${pending.length === 1 ? "is" : "are"} set to start with magpie`)}</b>          <div class="muted small">${L("上次退出时它们还在运行。现在启动吗？", "They were running when magpie last quit. Start them now?")}</div></div>
          <button class="btn primary sm" data-act="pending-start">${L("启动", "Start")}</button>
          <button class="btn sm" data-act="pending-off">${L("本次不启动", "Keep off")}</button>
        </div>`
      }

      if (!cf.ok) {
        html += `<div class="notice err mb">${ic("alert")}<div class="grow"><b>${L("没有找到 cloudflared", "cloudflared was not found")}</b><div class="small">${L("安装 cloudflared 后，在设置里填写它的路径，或把它放进 PATH。", "Install cloudflared, then set its path in Settings or put it on PATH.")}</div></div><button class="btn sm" data-act="go" data-view="settings">${L("去设置", "Settings")}</button></div>`
      }

      html += `<div class="grid c4">
        <div class="card stat"><div class="ico">${ic("share")}</div><div class="body"><div class="k">${L("运行中的分享", "Running shares")}</div><div class="v">${counts.running || 0}</div><div class="d">${L(`共 ${counts.shares || 0} 个`, `${counts.shares || 0} total`)}</div></div></div>
        <div class="card stat"><div class="ico">${ic("tunnel")}</div><div class="body"><div class="k">${L("本机管理的隧道", "Local tunnels")}</div><div class="v">${counts.tunnels || 0}</div><div class="d">${L("含自定义域名", "including custom domains")}</div></div></div>
        <div class="card stat"><div class="ico">${ic("port")}</div><div class="body"><div class="k">${L("已保存端口", "Saved ports")}</div><div class="v">${counts.ports || 0}</div><div class="d">${L("用于快速分享", "ready to share")}</div></div></div>
        <div class="card stat"><div class="ico">${ic("cloud")}</div><div class="body"><div class="k">${L("Cloudflare", "Cloudflare")}</div><div class="v pillrow">${d.loggedIn ? pill("ok", L("已登录", "Signed in")) : pill("warn", L("未登录", "Signed out"))}</div><div class="d mono">${esc(cf.version || "")}</div></div></div>
      </div>`

      html += `<div class="card">
        <div class="card-h"><div class="grow"><h2>${L("用随机地址分享一个端口", "Share a port behind a random address")}</h2><div class="muted small">${L("无需 Cloudflare 账号，几秒拿到 trycloudflare.com 地址。临时地址，重启会变。", "No Cloudflare account needed. You get a trycloudflare.com address in seconds — temporary, and it changes on restart.")}</div></div></div>
        <div class="card-b">
          <form data-form="quick-share" class="qs">
            <div class="field"><label>${L("本地端口或地址", "Local port or URL")}</label><input class="input" name="target" placeholder="8088 / http://127.0.0.1:8088" value="${esc((d.ports[0] && d.ports[0].port) || "")}" spellcheck="false"></div>
            <div class="field"><label>${L("名称（可选）", "Label (optional)")}</label><input class="input" name="label" placeholder="${L("本地站点", "Local site")}" value="${esc(S.ui.prefillLabel || "")}"></div>
            <label class="check"><input type="checkbox" name="autostart" checked> ${L("随 magpie 启动", "Start with magpie")}</label>
            <button class="btn primary" type="submit">${ic("plus")} ${L("创建", "Create")}</button>
          </form>
          <div class="row small muted mt">${L("要固定地址？", "Need a stable address?")} <a class="link" data-act="new-share" data-mode="custom">${L("用自定义域名分享", "Share with a custom domain")}</a></div>
        </div>
      </div>`

      html += `<div class="card">
        <div class="card-h"><div class="grow"><h2>${L("分享", "Shares")}</h2></div><button class="btn ghost sm" data-act="go" data-view="shares">${L("全部", "All")} ${ic("chev")}</button></div>
        <div class="card-b${shares.length ? "" : " tight"}">${shares.length ? shares.slice(0, 6).map(shareCard).join("") : emptyHtml("share", L("还没有分享", "No shares yet"), L("在上面填一个端口，或者从端口页选一个。", "Fill in a port above, or pick one on the Ports page."))}</div>
      </div>`

      if (!running.length && shares.length) {
        html += `<div class="notice">${ic("clock")}<div class="grow">${L("分享都停着。启动一个，地址就会出现。", "Every share is stopped. Start one and its address appears.")}</div></div>`
      }
      return html
    }
  }

  function emptyHtml(icon, title, sub) {
    return `<div class="empty"><div class="ico">${ic(icon)}</div><div class="body"><b>${esc(title)}</b><span>${esc(sub || "")}</span></div></div>`
  }

  // ---- share card
  function shareCard(s) {
    const rt = s.runtime || {}
    const running = rt.status === "running" || (s.mode === "custom" && s.tunnelRuntime && s.tunnelRuntime.status === "running")
    const addr = s.mode === "quick" ? rt.url || s.quick.lastUrl : s.custom.hostname ? `https://${s.custom.hostname}` : ""
    const stale = s.mode === "quick" && !rt.url && Boolean(s.quick.lastUrl)
    const cls = rt.status === "error" ? "error" : running ? "running" : ""
    return `<div class="share ${cls}">
      <div class="main">
        <div class="title"><b>${esc(s.label || hostOf(s.target.url))}</b>${modePill(s.mode)}${runtimePill(s.mode === "custom" ? s.tunnelRuntime || { status: "stopped" } : rt)}${s.mode === "custom" ? dnsPill(s.custom.dns) : ""}${s.autostart ? pill("", L("自动", "auto")) : ""}</div>
        <div class="meta"><span class="mono">${esc(s.target.url)}</span>${s.custom && s.custom.path ? `<span class="mono">${esc(s.custom.path)}</span>` : ""}${s.createdAt ? `<span>${esc(fmtRel(Date.parse(s.createdAt)))}</span>` : ""}</div>
      </div>
      <div class="acts">
        ${running ? `<button class="btn sm" data-act="share-stop" data-id="${esc(s.id)}">${ic("stop")} ${L("停止", "Stop")}</button>` : `<button class="btn primary sm" data-act="share-start" data-id="${esc(s.id)}">${ic("play")} ${L("启动", "Start")}</button>`}
        <button class="btn sm" data-act="share-restart" data-id="${esc(s.id)}" title="${L("重启", "Restart")}">${ic("restart")}</button>
        ${addr ? `<button class="btn sm icon" data-act="open-url" data-url="${esc(addr)}" title="${L("打开", "Open")}">${ic("external")}</button>` : ""}
        <button class="btn sm icon" data-act="share-logs" data-id="${esc(s.id)}" title="${L("日志", "Logs")}">${ic("logs")}</button>
        <button class="btn sm icon" data-act="share-edit" data-id="${esc(s.id)}" title="${L("编辑", "Edit")}">${ic("edit")}</button>
        <button class="btn sm icon danger" data-act="share-delete" data-id="${esc(s.id)}" title="${L("删除", "Delete")}">${ic("trash")}</button>
      </div>
      ${addr ? `<div class="addr">${urlBox(addr, { stale })}</div>` : rt.status === "starting" ? `<div class="addr small muted">${L("正在向 Cloudflare 申请地址…", "Asking Cloudflare for an address…")}</div>` : ""}
      ${rt.error ? `<div class="addr notice err">${ic("alert")}<div class="grow">${esc(rt.error)}</div></div>` : ""}
      ${s.mode === "custom" && s.custom.dns === "error" && s.custom.dnsMessage ? `<div class="addr notice warn">${ic("alert")}<div class="grow">${esc(s.custom.dnsMessage)}</div><button class="btn sm" data-act="share-dns" data-id="${esc(s.id)}">${L("重试 DNS", "Retry DNS")}</button></div>` : ""}
    </div>`
  }

  // ---- shares view
  VIEWS.shares = {
    title: () => L("分享", "Shares"),
    sub: () => L("每个分享把一个本地服务接到一个地址上，默认是随机地址。", "Each share maps a local service to an address — random by default."),
    actions: () => `<button class="btn primary" data-act="new-share" data-mode="${esc(setting("defaultShareMode", "quick"))}">${ic("plus")} ${L("新建分享", "New share")}</button>`,
    body() {
      const shares = S.data.shares || []
      let html = ""
      if (S.ui.newShare) html += newShareForm()
      if (!shares.length) {
        html += `<div class="card"><div class="card-b tight">${emptyHtml("share", L("还没有分享", "No shares yet"), L("新建一个，默认得到随机地址。", "Create one; you get a random address by default."))}</div></div>`
      } else {
        const running = shares.filter((s) => s.runtime.status === "running" || (s.tunnelRuntime && s.tunnelRuntime.status === "running"))
        const stopped = shares.filter((s) => !(s.runtime.status === "running" || (s.tunnelRuntime && s.tunnelRuntime.status === "running")))
        if (running.length) html += `<div class="divider-text">${L("运行中", "Running")}</div><div class="mb"></div>` + running.map(shareCard).join("")
        if (stopped.length) html += `<div class="divider-text mt">${L("已停止", "Stopped")}</div><div class="mb"></div>` + stopped.map(shareCard).join("")
      }
      return html
    }
  }

  function newShareForm() {
    const mode = S.ui.shareMode
    const ports = (S.data.ports || []).map((p) => `<option value="${p.port}">${p.port}${p.label ? " · " + esc(p.label) : ""}</option>`).join("")
    const tunnels = (S.data.tunnels || []).map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")
    const defaultsRun = (S.data.settings.defaults && S.data.settings.defaults.run) || {}
    const defaultsOrigin = (S.data.settings.defaults && S.data.settings.defaults.origin) || {}
    return `<div class="card">
      <div class="card-h"><div class="grow"><h2>${L("新建分享", "New share")}</h2><div class="muted small">${L("先用随机地址，之后可以一键换成自定义域名。", "Start with a random address; you can switch it to your own domain later.")}</div></div><button class="btn ghost icon sm" data-act="new-share-close">${ic("x")}</button></div>
      <form data-form="create-share">
        <div class="card-b col" style="gap:14px">
          <div class="row wrap">
            <div class="seg">
              <button type="button" class="${mode === "quick" ? "on" : ""}" data-act="share-mode" data-mode="quick">${ic("cloud")} ${L("随机域名", "Random address")}</button>
              <button type="button" class="${mode === "custom" ? "on" : ""}" data-act="share-mode" data-mode="custom">${ic("globe")} ${L("自定义域名", "Custom domain")}</button>
            </div>
            <span class="hint">${mode === "quick" ? L("trycloudflare.com，无需账号，地址临时", "trycloudflare.com, no account, temporary") : L("需要已登录 Cloudflare 且域名在该账号", "Needs a Cloudflare login and a zone on the account")}</span>
          </div>
          <div class="form-grid">
            <div class="field"><label>${L("本地端口或地址", "Local port or URL")}</label><input class="input" name="target" list="cft-ports" placeholder="8088 或 http://127.0.0.1:8088" spellcheck="false" required value="${esc(S.ui.prefillTarget || "")}"><datalist id="cft-ports">${ports}</datalist></div>
            <div class="field"><label>${L("名称（可选）", "Label (optional)")}</label><input class="input" name="label" placeholder="${L("本地站点", "Local site")}" value="${esc(S.ui.prefillLabel || "")}"></div>
            ${mode === "custom" ? `
              <div class="field"><label>${L("域名", "Hostname")}</label><input class="input" name="hostname" placeholder="demo.example.com" spellcheck="false"></div>
              <div class="field"><label>${L("路径正则（可选）", "Path regex (optional)")}</label><input class="input" name="path" placeholder="^/app" spellcheck="false"></div>
              <div class="field"><label>${L("隧道", "Tunnel")}</label><select class="select" name="tunnelId"><option value="">${L("自动创建 / 使用受管隧道", "Create or reuse the managed tunnel")}</option>${tunnels}</select></div>
              <div class="field"><label>${L("受管隧道名", "Managed tunnel name")}</label><input class="input" name="tunnelName" value="${esc(setting("managedTunnelName", "magpie"))}" spellcheck="false"></div>
              <label class="check" style="align-self:end;height:30px"><input type="checkbox" name="createDns" checked> ${L("创建 DNS 记录", "Create the DNS record")}</label>
              <label class="check" style="align-self:end;height:30px"><input type="checkbox" name="dnsOverwrite"> ${L("覆盖已有记录", "Overwrite an existing record")}</label>
            ` : ""}
            <label class="check" style="align-self:end;height:30px"><input type="checkbox" name="autostart" ${setting("defaultShareMode", "quick") === mode ? "checked" : ""}> ${L("随 magpie 启动", "Start with magpie")}</label>
            <label class="check" style="align-self:end;height:30px"><input type="checkbox" name="start" checked> ${L("创建后立即启动", "Start right after creating")}</label>
          </div>
          <details class="block"><summary>${ic("chev", "chev")} ${L("运行与来源参数（可选）", "Run and origin parameters (optional)")}</summary>
            <div class="body col" style="gap:10px">
              <div class="small muted">${L("这些参数会写到这次运行的 cloudflared 命令或生成的配置里。", "These are written to this run's cloudflared command or the generated config.")}</div>
              <div class="form-grid">${(S.schema.run || []).filter((f) => !f.advanced).map((f) => fieldHtml(f, defaultsRun[f.key])).join("")}</div>
              <div class="form-grid">${(S.schema.origin || []).filter((f) => !f.advanced).map((f) => fieldHtml(f, defaultsOrigin[f.key])).join("")}</div>
            </div>
          </details>
        </div>
        <div class="card-f row"><span class="grow"></span><button type="button" class="btn" data-act="new-share-close">${L("取消", "Cancel")}</button><button class="btn primary" type="submit">${ic("plus")} ${L("创建分享", "Create share")}</button></div>
      </form>
    </div>`
  }

  // ---- ports view
  VIEWS.ports = {
    title: () => L("端口", "Ports"),
    sub: () => L("保存常用的本地端口，并查看此刻谁在监听。", "Keep the local ports you use, and see what is listening right now."),
    actions: () => `<button class="btn" data-act="refresh-detected">${ic("refresh")} ${L("重新检测", "Detect again")}</button>`,
    body() {
      const saved = S.data.ports || []
      const det = S.detected
      let html = `<div class="card">
        <div class="card-h"><div class="grow"><h2>${L("已保存的端口", "Saved ports")}</h2></div></div>
        <div class="card-b">
          <form data-form="add-port" class="row wrap" style="align-items:flex-end;gap:10px">
            <div class="field" style="width:110px"><label>${L("端口", "Port")}</label><input class="input" name="port" type="number" min="1" max="65535" required></div>
            <div class="field grow" style="min-width:160px"><label>${L("名称", "Label")}</label><input class="input" name="label" placeholder="${L("本地站点", "Local site")}" value="${esc(S.ui.prefillLabel || "")}"></div>
            <div class="field grow" style="min-width:180px"><label>${L("备注", "Note")}</label><input class="input" name="note" placeholder="${L("可选", "optional")}"></div>
            <button class="btn primary" type="submit">${ic("plus")} ${L("保存", "Save")}</button>
          </form>
        </div>
        ${saved.length ? `<div class="table-scroll"><table class="table"><thead><tr><th>${L("端口", "Port")}</th><th>${L("名称", "Label")}</th><th>${L("备注", "Note")}</th><th>${L("监听", "Listening")}</th><th class="actions"></th></tr></thead><tbody>
          ${saved
            .map((p) => {
              const live = (det || []).find((x) => x.port === p.port)
              return `<tr><td class="mono">${p.port}</td><td>${esc(p.label)}</td><td class="muted">${esc(p.note)}</td>
                <td>${live ? pill("ok", L("是", "Yes")) + ` <span class="small muted">${esc(live.command || "")}</span>` : det ? pill("", L("否", "No")) : `<span class="faint">—</span>`}</td>
                <td class="actions">
                  <button class="btn sm" data-act="probe-port" data-port="${p.port}">${L("测试", "Test")}</button>
                  <button class="btn sm icon" data-act="edit-port" data-port="${p.port}" title="${L("编辑", "Edit")}">${ic("edit")}</button>
                  <button class="btn sm soft" data-act="share-port" data-port="${p.port}" data-label="${esc(p.label)}">${L("分享", "Share")}</button>
                  <button class="btn sm icon danger" data-act="delete-port" data-port="${p.port}" title="${L("删除", "Delete")}">${ic("trash")}</button>
                </td></tr>`
            })
            .join("")}
        </tbody></table></div>` : `<div class="card-b tight">${emptyHtml("port", L("没有保存的端口", "No saved ports"), L("在上面添加一个，或在下面的检测结果里直接保存。", "Add one above, or save one from the detected list below."))}</div>`}
      </div>`

      html += `<div class="card">
        <div class="card-h"><div class="grow"><h2>${L("本机正在监听的端口", "Listening on this machine")}</h2><div class="muted small">${L("只读取本机的监听表，不扫描其他主机。", "Reads this machine's listening table; nothing is scanned remotely.")}</div></div></div>
        <div class="card-b" id="detected-box">${det ? detectedTable(det, saved) : `<div class="col" style="gap:8px"><div class="skel" style="width:40%"></div><div class="skel" style="width:60%"></div><div class="skel" style="width:50%"></div></div>`}</div>
      </div>`
      return html
    },
    after() {
      if (!S.detected) loadDetected()
    }
  }

  function detectedTable(rows, saved) {
    const savedSet = new Set(saved.map((p) => p.port))
    if (!rows.length) return emptyHtml("port", L("没有检测到监听端口", "No listening ports found"), L("macOS 上用 lsof，Linux 上用 ss，Windows 上用 netstat。", "lsof on macOS, ss on Linux, netstat on Windows."))
    return `<div class="table-scroll"><table class="table"><thead><tr><th>${L("端口", "Port")}</th><th>${L("进程", "Process")}</th><th>${L("地址", "Address")}</th><th>${L("分享", "Shares")}</th><th class="actions"></th></tr></thead><tbody>
      ${rows
        .filter((r) => r.port >= 1024 || r.port === 80 || r.port === 443)
        .map(
          (r) => `<tr><td class="mono">${r.port}</td><td>${esc(r.command || (r.pid ? "pid " + r.pid : ""))}</td><td class="mono muted">${esc(r.address)}</td>
        <td>${(r.usedBy || []).length ? (r.usedBy || []).map((u) => pill("accent", esc(u.label || u.mode))).join(" ") : `<span class="faint">—</span>`}</td>
        <td class="actions">
          <button class="btn sm soft" data-act="share-port" data-port="${r.port}" data-label="${esc(r.command || "")}">${L("分享", "Share")}</button>
          ${savedSet.has(r.port) ? "" : `<button class="btn sm" data-act="save-detected" data-port="${r.port}" data-label="${esc(r.command || "")}">${L("保存", "Save")}</button>`}
        </td></tr>`
        )
        .join("")}
    </tbody></table></div>`
  }

  // ---- tunnels view
  VIEWS.tunnels = {
    title: () => L("隧道", "Tunnels"),
    sub: () => L("完整管理命名隧道：入口规则、运行参数、来源参数、DNS、日志与配置。", "The full console: ingress, run and origin settings, DNS, logs and the generated config."),
    actions: () => `<button class="btn" data-act="import-tunnel">${ic("folder")} ${L("导入", "Import")}</button><button class="btn primary" data-act="create-tunnel">${ic("plus")} ${L("创建隧道", "Create tunnel")}</button>`,
    body() {
      if (!S.tunnels) return `<div class="card"><div class="card-b col" style="gap:8px"><div class="skel" style="width:40%"></div><div class="skel" style="width:70%"></div><div class="skel" style="width:55%"></div></div></div>`
      const local = S.tunnels.local || []
      const external = S.tunnels.external || []
      let html = ""
      if (S.tunnels.error) html += `<div class="notice warn mb">${ic("alert")}<div class="grow">${esc(S.tunnels.error)}</div><button class="btn sm" data-act="load-tunnels" data-fresh="1">${L("重试", "Retry")}</button></div>`
      if (!S.data.loggedIn) html += `<div class="notice warn mb">${ic("lock")}<div class="grow">${L("命名隧道需要 Cloudflare 账号。登录后可以列出和创建隧道。", "Named tunnels need a Cloudflare account. Sign in to list and create them.")}</div><button class="btn sm" data-act="login-start">${L("登录", "Sign in")}</button></div>`
      if (!local.length && !external.length) {
        html += `<div class="card"><div class="card-b tight">${emptyHtml("tunnel", L("还没有管理中的隧道", "No tunnels managed here yet"), L("创建一个，或从账号里导入一个已有的。", "Create one, or import one that already exists in the account."))}</div></div>`
      }
      for (const t of local) html += tunnelCard(t)
      if (external.length) {
        html += `<div class="divider-text mt">${L("账号里其他隧道", "Elsewhere in the account")}</div><div class="mb"></div>`
        html += `<div class="card"><div class="table-scroll"><table class="table"><thead><tr><th>${L("名称", "Name")}</th><th>${L("连接", "Connectors")}</th><th>${L("ID", "ID")}</th><th class="actions"></th></tr></thead><tbody>${external
          .map((t) => `<tr><td>${esc(t.name)}</td><td>${t.connections}</td><td class="mono muted">${esc(t.id)}</td><td class="actions"><button class="btn sm" data-act="import-one" data-id="${esc(t.id)}">${L("导入", "Import")}</button></td></tr>`)
          .join("")}</tbody></table></div></div>`
      }
      return html
    },
    after() {
      if (!S.tunnels) loadTunnels()
    }
  }

  function tunnelCard(t) {
    const open = Boolean(S.ui.expanded[t.id])
    const tab = S.ui.tab[t.id] || "routes"
    const running = t.runtime && t.runtime.status === "running"
    return `<div class="tunnel">
      <div class="head" data-act="tunnel-toggle" data-id="${esc(t.id)}">
        ${ic("tunnel")}
        <div class="grow">
          <div class="row"><span class="nm">${esc(t.name)}</span>${runtimePill(t.runtime)}${t.autostart ? pill("", L("自动", "auto")) : ""}${t.management === "remote" ? pill("info", L("远程托管", "Remote")) : ""}${!t.inCloud ? pill("warn", L("云端不存在", "Not in cloud")) : ""}</div>
          <div class="sub mono">${esc(t.id)} · ${t.connections} ${t.connections === 1 ? L("个连接", "connector") : L("个连接", "connectors")} · ${t.routeCount} ${t.routeCount === 1 ? L("条路由", "route") : L("条路由", "routes")}${t.shares.length ? ` · ${t.shares.length} ${t.shares.length === 1 ? L("个分享", "share") : L("个分享", "shares")}` : ""}</div>
        </div>
        <div class="row" style="gap:6px">
          ${running ? `<button class="btn sm" data-act="tunnel-stop" data-id="${esc(t.id)}" title="${L("停止", "Stop")}">${ic("stop")} ${L("停止", "Stop")}</button>` : `<button class="btn sm primary" data-act="tunnel-start" data-id="${esc(t.id)}" title="${L("启动", "Start")}">${ic("play")} ${L("启动", "Start")}</button>`}
          <button class="btn sm icon" data-act="tunnel-restart" data-id="${esc(t.id)}" title="${L("重启", "Restart")}">${ic("restart")}</button>
          <button class="btn sm icon" data-act="tunnel-info" data-id="${esc(t.id)}" title="${L("连接器", "Connectors")}">${ic("server")}</button>
          <button class="btn sm icon danger" data-act="tunnel-delete" data-id="${esc(t.id)}" title="${L("删除", "Delete")}">${ic("trash")}</button>
          <button class="btn sm" data-act="tunnel-toggle" data-id="${esc(t.id)}">${L(open ? "收起" : "打开", open ? "Close" : "Open")} ${ic("chev")}</button>
        </div>
      </div>
      ${open ? `<div class="body">
        <div class="tabs">
          ${[["routes", L("入口规则", "Ingress")], ["run", L("运行参数", "Run")], ["origin", L("来源参数", "Origin")], ["manage", L("隧道设置", "Settings")], ["dns", "DNS"], ["logs", L("日志", "Logs")], ["config", L("配置", "Config")]].map(([k, label]) => `<button class="${tab === k ? "on" : ""}" data-act="tunnel-tab" data-id="${esc(t.id)}" data-tab="${k}">${esc(label)}</button>`).join("")}
        </div>
        ${tunnelTab(t, tab)}
      </div>` : ""}
    </div>`
  }

  function tunnelTab(t, tab) {
    const fields = S.schema || { run: [], origin: [] }
    const defaults = (S.data.settings && S.data.settings.defaults) || { run: {}, origin: {} }
    if (tab === "routes") {
      return `<div class="col" style="gap:10px">
        <div class="row wrap"><div class="grow small muted">${L("按顺序匹配，最后一条兜底。保存前会运行 ingress validate。", "Matched in order; the last rule catches everything else. ingress validate runs before saving.")}</div>
          <button class="btn sm" data-act="validate-tunnel" data-id="${esc(t.id)}">${ic("check")} ${L("校验", "Validate")}</button>
          <button class="btn sm" data-act="rule-test" data-id="${esc(t.id)}">${ic("search")} ${L("测试 URL", "Test URL")}</button>
          <button class="btn sm primary" data-act="route-add" data-id="${esc(t.id)}">${ic("plus")} ${L("加规则", "Add rule")}</button></div>
        <div class="table-scroll"><table class="table"><thead><tr><th>${L("域名", "Hostname")}</th><th>${L("路径", "Path")}</th><th>${L("服务", "Service")}</th><th>${L("状态", "State")}</th><th class="actions"></th></tr></thead><tbody>
          ${(t.routes || []).length ? t.routes.map((r, i) => `<tr>
            <td class="mono">${esc(r.hostname || "—")}</td><td class="mono muted">${esc(r.path || "—")}</td><td class="mono">${esc(r.service)}</td>
            <td>${r.enabled === false ? pill("", L("已停用", "Disabled")) : pill("ok", L("启用", "On"))}</td>
            <td class="actions">
              <button class="btn sm icon" data-act="route-up" data-id="${esc(t.id)}" data-route="${esc(r.id)}" ${i === 0 ? "disabled" : ""} title="${L("上移", "Move up")}">↑</button>
              <button class="btn sm icon" data-act="route-down" data-id="${esc(t.id)}" data-route="${esc(r.id)}" ${i === t.routes.length - 1 ? "disabled" : ""} title="${L("下移", "Move down")}">↓</button>
              <button class="btn sm icon" data-act="route-edit" data-id="${esc(t.id)}" data-route="${esc(r.id)}" title="${L("编辑", "Edit")}">${ic("edit")}</button>
              <button class="btn sm icon danger" data-act="route-delete" data-id="${esc(t.id)}" data-route="${esc(r.id)}" title="${L("删除", "Delete")}">${ic("trash")}</button>
            </td></tr>`).join("") : `<tr><td colspan="5"><div class="empty small">${L("还没有入口规则。加一条，或直接用一个分享。", "No ingress rules yet. Add one, or use a share.")}</div></td></tr>`}
        </tbody></table></div>
      </div>`
    }
    if (tab === "run") {
      return `<form data-form="save-tunnel-run" data-id="${esc(t.id)}">
        <div class="col" style="gap:10px">
          <div class="notice">${ic("alert")}<div class="grow">${L("保存后如果隧道正在运行，会用新参数重启。", "Saving restarts the tunnel if it is running.")}</div></div>
          ${fieldsHtml(fields.run, { ...defaults.run, ...t.run }, { advanced: false })}
          <details class="block"><summary>${ic("chev", "chev")} ${L("高级运行参数", "Advanced run parameters")}</summary><div class="body"><div class="form-grid">${fields.run.filter((f) => f.advanced).map((f) => fieldHtml(f, { ...defaults.run, ...t.run }[f.key])).join("")}</div></div></details>
        </div>
        <div class="row mt"><span class="grow"></span><button class="btn primary" type="submit">${L("保存运行参数", "Save run settings")}</button></div>
      </form>`
    }
    if (tab === "origin") {
      return `<form data-form="save-tunnel-origin" data-id="${esc(t.id)}">
        <div class="col" style="gap:10px">
          <div class="small muted">${L("作为该隧道所有路由的默认来源参数；单条路由可以自行覆盖。", "Defaults for every route on this tunnel; a single route can override them.")}</div>
          ${fieldsHtml(fields.origin, { ...defaults.origin, ...t.originRequest }, { advanced: false })}
          <details class="block"><summary>${ic("chev", "chev")} ${L("高级来源参数", "Advanced origin parameters")}</summary><div class="body"><div class="form-grid">${fields.origin.filter((f) => f.advanced).map((f) => fieldHtml(f, { ...defaults.origin, ...t.originRequest }[f.key])).join("")}</div></div></details>
        </div>
        <div class="row mt"><span class="grow"></span><button class="btn primary" type="submit">${L("保存来源参数", "Save origin settings")}</button></div>
      </form>`
    }
    if (tab === "manage") {
      const cf = S.data.cloudflared || {}
      return `<form data-form="save-tunnel-manage" data-id="${esc(t.id)}">
        <div class="col" style="gap:12px">
          <div class="form-grid">
            <div class="field"><label>${L("隧道名称", "Tunnel name")}</label><input class="input mono" value="${esc(t.name)}" readonly></div>
            <div class="field"><label>${L("隧道 ID", "Tunnel ID")}</label><input class="input mono" value="${esc(t.id)}" readonly></div>
            <div class="field"><label>${L("凭据文件", "Credentials file")}</label><input class="input mono" name="credentialsFile" value="${esc(t.credentialsFile || "")}" placeholder="~/.cloudflared/${esc(t.id)}.json" spellcheck="false"><span class="hint">${L("命名隧道的凭据 JSON；远端托管隧道不需要。", "The credentials JSON of a named tunnel; a remotely managed tunnel does not need one.")}</span></div>
            <div class="field"><label>${L("管理方式", "Managed by")}</label>
              <select class="select" name="management">
                <option value="local" ${t.management !== "remote" ? "selected" : ""}>${L("本地配置（本插件生成 YAML）", "Local config (this plugin writes the YAML)")}</option>
                <option value="remote" ${t.management === "remote" ? "selected" : ""}>${L("Cloudflare 远程配置（Token）", "Cloudflare remote config (token)")}</option>
              </select></div>
            <div class="field"><label>${L("兜底规则服务", "Catch-all service")}</label><input class="input mono" name="catchAllService" value="${esc((t.catchAll && t.catchAll.service) || "http_status:404")}" placeholder="http_status:404" spellcheck="false"><span class="hint">${L("入口规则的最后一条，匹配所有未命中的请求。", "The last ingress rule; it catches everything else.")}</span></div>
            <div class="field"><label>${L("兜底规则域名（可选）", "Catch-all hostname (optional)")}</label><input class="input mono" name="catchAllHostname" value="${esc((t.catchAll && t.catchAll.hostname) || "")}" placeholder="fallback.example.com" spellcheck="false"></div>
            <label class="check" style="align-self:end;height:30px"><input type="checkbox" name="autostart" ${t.autostart ? "checked" : ""}> ${L("随 magpie 启动", "Start with magpie")}</label>
          </div>
          <div class="row wrap" style="gap:8px">
            <button class="btn sm" type="button" data-act="tunnel-token" data-id="${esc(t.id)}">${ic("key")} ${L("查看 Token", "Show token")}</button>
            <button class="btn sm" type="button" data-act="tunnel-token-save" data-id="${esc(t.id)}">${ic("lock")} ${L("保存 Token", "Save token")}</button>
            <button class="btn sm" type="button" data-act="tunnel-remote-config" data-id="${esc(t.id)}">${ic("cloud")} ${L("远程配置", "Remote config")}</button>
            <button class="btn sm" type="button" data-act="tunnel-config-view" data-id="${esc(t.id)}">${ic("folder")} ${L("生成配置", "Build config")}</button>
            <button class="btn sm" type="button" data-act="tunnel-info" data-id="${esc(t.id)}">${ic("server")} ${L("连接器", "Connectors")}</button>
            <button class="btn sm" type="button" data-act="tunnel-cleanup" data-id="${esc(t.id)}">${ic("restart")} ${L("清理陈旧连接", "Clean up stale connectors")}</button>
            <button class="btn sm" type="button" data-act="tunnel-delete" data-id="${esc(t.id)}">${ic("trash")} ${L("删除隧道", "Delete tunnel")}</button>
          </div>
          ${t.management === "remote" ? `<div class="notice info">${ic("cloud")}<div class="grow">${L("远端配置由 Cloudflare 保存，运行用隧道 Token 而不是本地 YAML。入口规则与来源参数请用 API Token 在 Cloudflare 上改。", "A remote config lives on Cloudflare and runs from the tunnel token instead of a local YAML. Edit ingress and origin settings through the API token on Cloudflare.")}</div></div>` : ""}
        </div>
        <div class="row mt"><span class="grow"></span><button class="btn primary" type="submit">${L("保存隧道设置", "Save tunnel settings")}</button></div>
      </form>`
    }
    if (tab === "dns") {
      return `<div class="col" style="gap:12px">
        <div class="notice">${ic("globe")}<div class="grow">${L("为这个隧道创建一个指向 <id>.cfargotunnel.com 的 CNAME。已有记录时可以覆盖。", "Creates a CNAME to <id>.cfargotunnel.com for this tunnel. An existing record can be overwritten.")}</div></div>
        <form data-form="tunnel-dns" data-id="${esc(t.id)}" class="row wrap" style="align-items:flex-end;gap:10px">
          <div class="field grow" style="min-width:220px"><label>${L("域名", "Hostname")}</label><input class="input" name="hostname" placeholder="demo.example.com" spellcheck="false" required></div>
          <label class="check" style="height:30px"><input type="checkbox" name="overwrite"> ${L("覆盖已有记录", "Overwrite")}</label>
          <button class="btn primary" type="submit">${ic("plus")} ${L("创建 CNAME", "Create CNAME")}</button>
        </form>
        <div class="row"><button class="btn sm" data-act="go" data-view="dns">${ic("globe")} ${L("用 API Token 管理 DNS", "Manage DNS with an API token")}</button></div>
      </div>`
    }
    if (tab === "logs") {
      return `<div class="col" style="gap:10px">
        <div class="row"><span class="grow small muted">${L("实时读取本插件启动的这个隧道。", "Live output of the process this plugin started.")}</span><button class="btn sm" data-act="tunnel-logs-now" data-id="${esc(t.id)}">${ic("refresh")} ${L("刷新", "Refresh")}</button></div>
        <div id="tunnel-logs-${esc(t.id)}">${logsBox([], L("还没有输出。", "No output yet."))}</div>
      </div>`
    }
    if (tab === "config") {
      return `<div class="col" style="gap:10px">
        <div class="row"><span class="grow small muted">${L("这是运行时生成的 cloudflared 配置。", "The cloudflared configuration generated for this tunnel.")}</span><button class="btn sm" data-act="tunnel-config" data-id="${esc(t.id)}">${ic("refresh")} ${L("生成", "Build")}</button></div>
        <pre class="code" id="tunnel-config-${esc(t.id)}">${esc(L("# 点“生成”查看配置", "# Press Build to see the configuration"))}</pre>
      </div>`
    }
    return ""
  }

  // ---- dns view
  VIEWS.dns = {
    title: () => L("DNS", "DNS"),
    sub: () => L("用 Cloudflare API Token 查看和管理 DNS 记录。", "Read and manage DNS records with a Cloudflare API token."),
    actions: () => `${S.data.hasApiToken ? `<button class="btn" data-act="load-zones">${ic("refresh")} ${L("刷新", "Refresh")}</button>` : ""}`,
    body() {
      if (!S.data.hasApiToken) {
        return `<div class="card"><div class="card-b col" style="gap:12px">
          <div class="notice warn">${ic("key")}<div class="grow"><b>${L("还没有 Cloudflare API Token", "No Cloudflare API token yet")}</b><div class="small">${L("没有 Token 也能创建 CNAME（通过 cloudflared）。Token 用于列出 Zone、读取和删除 DNS 记录、管理远程托管隧道。", "CNAMEs can be created through cloudflared without a token. A token adds zone listing, reading and deleting records, and remote tunnel configuration.")}</div></div></div>
          <div><button class="btn primary" data-act="go" data-view="settings">${ic("settings")} ${L("去设置 Token", "Add a token")}</button></div>
        </div></div>`
      }
      if (!S.zones) {
        return `<div class="card"><div class="card-b"><div class="row"><button class="btn primary" data-act="load-zones">${ic("globe")} ${L("加载 Zone", "Load zones")}</button><span class="muted small">${L("读取该 Token 可见的域名。", "Lists the zones this token can see.")}</span></div></div></div>`
      }
      const zones = S.zones || []
      const zone = zones.find((z) => z.id === S.zoneId) || zones[0]
      if (!zone) return `<div class="card"><div class="card-b tight">${emptyHtml("globe", L("这个 Token 看不到任何 Zone", "This token sees no zones"), L("检查 Token 的权限。", "Check the token's permissions."))}</div></div>`
      return `<div class="card">
        <div class="card-h"><div class="grow"><h2>${L("DNS 记录", "DNS records")}</h2></div>
          <select class="select" data-change="pick-zone" style="width:200px">${zones.map((z) => `<option value="${esc(z.id)}" ${z.id === zone.id ? "selected" : ""}>${esc(z.name)}</option>`).join("")}</select>
          <button class="btn" data-act="load-records">${ic("refresh")} ${L("读取", "Load")}</button>
          <button class="btn primary" data-act="dns-create">${ic("plus")} ${L("新建 CNAME", "New CNAME")}</button>
        </div>
        <div class="card-b">${S.records ? recordsTable(S.records) : `<div class="row"><button class="btn" data-act="load-records">${L("读取记录", "Load records")}</button><span class="muted small">${L(`Zone：${zone.name}`, `Zone: ${zone.name}`)}</span></div>`}</div>
      </div>`
    }
  }

  function recordsTable(rows) {
    if (!rows.length) return emptyHtml("globe", L("没有记录", "No records"), "")
    return `<div class="table-scroll"><table class="table"><thead><tr><th>${L("类型", "Type")}</th><th>${L("名称", "Name")}</th><th>${L("内容", "Content")}</th><th>${L("代理", "Proxied")}</th><th class="actions"></th></tr></thead><tbody>
      ${rows
        .map(
          (r) => `<tr><td class="mono">${esc(r.type)}</td><td class="mono">${esc(r.name)}</td><td class="mono muted wrap">${esc(r.content)}</td><td>${r.proxied ? pill("accent", "proxied") : pill("", "DNS only")}</td>
        <td class="actions"><button class="btn sm icon" data-act="dns-edit" data-zone="${esc(r.zoneId || S.zoneId)}" data-record="${esc(r.id)}" data-name="${esc(r.name)}" data-content="${esc(r.content)}" data-proxied="${r.proxied ? "1" : "0"}" title="${L("编辑", "Edit")}">${ic("edit")}</button><button class="btn sm icon danger" data-act="dns-delete" data-zone="${esc(r.zoneId || S.zoneId)}" data-record="${esc(r.id)}" title="${L("删除", "Delete")}">${ic("trash")}</button></td></tr>`
        )
        .join("")}
    </tbody></table></div>`
  }

  // ---- private network
  VIEWS.private = {
    title: () => L("私有网络", "Private network"),
    sub: () => L("把内网网段通过隧道交给 WARP 客户端；同一 CIDR 可以分到不同虚拟网络。", "Expose private CIDRs through a tunnel to WARP clients; overlapping CIDRs can live in separate virtual networks."),
    actions: () => `<button class="btn" data-act="load-private">${ic("refresh")} ${L("读取", "Refresh")}</button>`,
    body() {
      const vnets = (S.data.settings && S.data.settings.__vnets) || S.vnets || []
      const routes = S.privateRoutes || (S.data && S.data.privateRoutes) || []
      return `<div class="card">
        <div class="card-h"><div class="grow"><h2>${L("虚拟网络", "Virtual networks")}</h2></div><button class="btn sm primary" data-act="vnet-add">${ic("plus")} ${L("新建", "New")}</button></div>
        <div class="card-b">${vnets.length ? `<div class="table-scroll"><table class="table"><thead><tr><th>${L("名称", "Name")}</th><th>${L("默认", "Default")}</th><th>${L("备注", "Comment")}</th><th class="actions"></th></tr></thead><tbody>${vnets
          .map((v) => `<tr><td class="mono">${esc(v.name)}</td><td>${v.isDefault ? pill("accent", L("默认", "default")) : ""}</td><td class="muted">${esc(v.comment)}</td><td class="actions"><button class="btn sm icon" data-act="vnet-edit" data-id="${esc(v.id)}" data-name="${esc(v.name)}" data-comment="${esc(v.comment)}" data-default="${v.isDefault ? "1" : "0"}" title="${L("编辑", "Edit")}">${ic("edit")}</button><button class="btn sm icon danger" data-act="vnet-delete" data-id="${esc(v.id)}">${ic("trash")}</button></td></tr>`)
          .join("")}</tbody></table></div>` : emptyHtml("network", L("尚未读取虚拟网络", "Virtual networks not loaded"), L("点右上角读取，或新建一个。", "Refresh, or create one."))}</div>
      </div>
      <div class="card">
        <div class="card-h"><div class="grow"><h2>${L("IP 路由", "IP routes")}</h2></div><button class="btn sm primary" data-act="route-ip-add">${ic("plus")} ${L("添加网段", "Add network")}</button></div>
        <div class="card-b">${routes.length ? `<div class="table-scroll"><table class="table"><thead><tr><th>CIDR</th><th>${L("隧道", "Tunnel")}</th><th>${L("虚拟网络", "VNet")}</th><th>${L("备注", "Comment")}</th><th class="actions"></th></tr></thead><tbody>${routes
          .map((r) => `<tr><td class="mono">${esc(r.cidr)}</td><td class="mono">${esc(r.tunnelName || r.tunnelId)}</td><td class="mono muted">${esc(r.vnetId || "default")}</td><td class="muted">${esc(r.comment)}</td><td class="actions"><button class="btn sm icon danger" data-act="route-ip-delete" data-id="${esc(r.id || r.cidr)}">${ic("trash")}</button></td></tr>`)
          .join("")}</tbody></table></div>` : emptyHtml("network", L("还没有 IP 路由", "No IP routes yet"), L("把内网网段加到一条隧道上。", "Add a private CIDR to a tunnel."))}</div>
      </div>`
    },
    after() {
      if (!S.vnets) loadPrivate()
    }
  }

  // ---- diagnostics
  VIEWS.diagnostics = {
    title: () => L("诊断", "Diagnostics"),
    sub: () => L("版本、登录、校验、命中规则与诊断包。", "Version, sign-in, validation, rule matching and the diagnostic bundle."),
    actions: () => `<button class="btn" data-act="diag-run">${ic("pulse")} ${L("运行诊断", "Run diagnostics")}</button>`,
    body() {
      const d = S.data
      const cf = d.cloudflared || {}
      return `<div class="grid c2">
        <div class="card"><div class="card-h"><div class="grow"><h2>${L("环境", "Environment")}</h2></div></div><div class="card-b"><dl class="kv">
          <dt>cloudflared</dt><dd class="mono">${esc(cf.version || L("未找到", "not found"))}</dd>
          <dt>${L("路径", "Path")}</dt><dd class="mono wrap" title="${esc(cf.path || "")}">${esc(cf.path || "—")}</dd>
          <dt>${L("登录", "Sign-in")}</dt><dd>${d.loggedIn ? pill("ok", L("已登录", "Signed in")) : pill("warn", L("未登录", "Signed out"))}</dd>
          <dt>${L("证书", "Certificate")}</dt><dd class="mono wrap" title="${esc(d.certPath)}">${esc(d.certPath)}</dd>
          <dt>${L("数据目录", "Data folder")}</dt><dd class="mono wrap" title="${esc(d.app.dataDir)}">${esc(d.app.dataDir)}</dd>
          <dt>${L("cloudflared 目录", "cloudflared folder")}</dt><dd class="mono wrap" title="${esc(d.app.cloudflaredDir)}">${esc(d.app.cloudflaredDir)}</dd>
        </dl></div></div>
        <div class="card"><div class="card-h"><div class="grow"><h2>${L("服务", "Service")}</h2></div></div><div class="card-b"><dl class="kv">
          <dt>${L("插件版本", "Plugin")}</dt><dd class="mono">${esc(d.app.version)}</dd>
          <dt>${L("本地服务", "Local service")}</dt><dd class="mono">127.0.0.1:${esc(d.app.port)}</dd>
          <dt>${L("分享", "Shares")}</dt><dd>${d.counts.shares} (${d.counts.running} ${L("运行中", "running")})</dd>
          <dt>${L("隧道", "Tunnels")}</dt><dd>${d.counts.tunnels}</dd>
          <dt>${L("私有路由", "Private routes")}</dt><dd>${d.counts.privateRoutes}</dd>
          <dt>API Token</dt><dd>${d.hasApiToken ? pill("ok", L("已保存", "saved")) : pill("", L("未设置", "not set"))}</dd>
        </dl></div></div>
      </div>
      <div class="card"><div class="card-h"><div class="grow"><h2>${L("入口规则校验与命中测试", "Ingress validation and rule testing")}</h2></div></div><div class="card-b col" style="gap:10px">
        <div class="row wrap" style="align-items:flex-end">
          <div class="field grow" style="min-width:200px"><label>${L("隧道", "Tunnel")}</label>${tunnelSelect("tunnelId", "", L("选择一个隧道", "Pick a tunnel"))}</div>
          <div class="field grow" style="min-width:240px"><label>${L("测试 URL", "Test URL")}</label><input class="input" id="diag-url" placeholder="https://demo.example.com/app" spellcheck="false"></div>
          <button class="btn" data-act="diag-validate">${ic("check")} ${L("校验", "Validate")}</button>
          <button class="btn" data-act="diag-rule">${ic("search")} ${L("命中哪条", "Match rule")}</button>
        </div>
        <pre class="code" id="diag-out">${esc(L("结果会显示在这里。", "Results appear here."))}</pre>
      </div></div>
      <div class="card"><div class="card-h"><div class="grow"><h2>${L("诊断包", "Diagnostic report")}</h2><div class="muted small">${L("cloudflared tunnel diag 会收集网络与连接信息，可能需要一点时间。", "cloudflared tunnel diag collects network and connection details; it takes a moment.")}</div></div></div>
        <div class="card-b"><pre class="code" id="diag-bundle">${S.ui.diag ? esc(S.ui.diag) : esc(L("尚未运行。", "Not run yet."))}</pre></div></div>`
    }
  }

  // ---- settings
  VIEWS.settings = {
    title: () => L("设置", "Settings"),
    sub: () => L("启动策略、默认参数、cloudflared 路径与 Cloudflare API Token。", "Launch policy, defaults, the cloudflared path and a Cloudflare API token."),
    actions: () => "",
    body() {
      const st = S.data.settings
      const defaults = st.defaults || { run: {}, origin: {} }
      const fields = S.schema || { run: [], origin: [] }
      const cf = S.data.cloudflared || {}
      return `<form data-form="save-settings">
        <div class="card"><div class="card-h"><div class="grow"><h2>${L("启动策略", "Launch policy")}</h2></div></div><div class="card-b">
          <div class="form-grid">
            <div class="field"><label>${L("magpie 启动时", "When magpie starts")}</label>
              <select class="select" name="launchMode">
                <option value="ask" ${st.launchMode === "ask" ? "selected" : ""}>${L("问我（推荐）", "Ask me (recommended)")}</option>
                <option value="auto" ${st.launchMode === "auto" ? "selected" : ""}>${L("自动启动标记的分享", "Start marked shares automatically")}</option>
                <option value="off" ${st.launchMode === "off" ? "selected" : ""}>${L("从不自动启动", "Never start automatically")}</option>
              </select><span class="hint">${L("“问我”会在概览页显示一个启动提示。", "\"Ask me\" shows a start banner on the overview.")}</span></div>
            <div class="field"><label>${L("默认分享方式", "Default share mode")}</label>
              <select class="select" name="defaultShareMode">
                <option value="quick" ${st.defaultShareMode === "quick" ? "selected" : ""}>${L("随机域名（推荐）", "Random address (recommended)")}</option>
                <option value="custom" ${st.defaultShareMode === "custom" ? "selected" : ""}>${L("自定义域名", "Custom domain")}</option>
              </select></div>
            <div class="field"><label>${L("受管隧道名", "Managed tunnel name")}</label><input class="input" name="managedTunnelName" value="${esc(st.managedTunnelName)}" spellcheck="false"><span class="hint">${L("创建自定义域名分享时自动创建或复用的隧道。", "Created or reused when a custom domain share is added.")}</span></div>
            <div class="field"><label>${L("cloudflared 路径", "cloudflared path")}</label><input class="input mono" name="cloudflaredPath" value="${esc(st.cloudflaredPath)}" placeholder="${esc(cf.path || "/opt/homebrew/bin/cloudflared")}" spellcheck="false"><span class="hint">${L("留空则自动查找 PATH 和常见位置。", "Leave empty to search PATH and usual locations.")}</span></div>
            <div class="field"><label>${L("账号 ID（可选）", "Account ID (optional)")}</label><input class="input mono" name="apiAccountId" value="${esc(st.apiAccountId)}" placeholder="e24b…" spellcheck="false"><span class="hint">${L("用于远程托管隧道配置；留空时从 Token 读取。", "Used for remote tunnel configuration; read from the token when empty.")}</span></div>
            <div class="field"><label>${L("日志保留行数", "Log retention (lines)")}</label><input class="input" type="number" name="logRetention" min="100" max="20000" value="${esc(st.logRetention)}"></div>
            <label class="check" style="align-self:end;height:30px"><input type="checkbox" name="autoRestart" ${st.autoRestart ? "checked" : ""}> ${L("异常退出时自动重启（最多 3 次）", "Restart after a crash (up to 3 times)")}</label>
          </div>
        </div></div>

        <div class="card"><div class="card-h"><div class="grow"><h2>${L("Cloudflare API Token", "Cloudflare API token")}</h2></div></div><div class="card-b col" style="gap:10px">
          <div class="notice">${ic("shield")}<div class="grow">${L("Token 只保存在本机 0600 的文件里，永不完整回显。建议权限：Zone 读取、DNS 编辑；远程托管隧道再加 Tunnel 编辑。", "The token lives in a 0600 file on this machine and is never shown whole. Suggested scopes: Zone read, DNS edit; Tunnel edit for remote tunnels.")}</div></div>
          <div class="row wrap" style="align-items:flex-end">
            <div class="field grow" style="min-width:240px"><label>${L("Token", "Token")}</label><input class="input mono" type="password" name="apiToken" placeholder="${S.data.hasApiToken ? L("已保存，输入新值可替换", "Saved; type a new one to replace") : "paste token"}" autocomplete="off"></div>
            <button class="btn" type="button" data-act="verify-token">${L("验证", "Verify")}</button>
            ${S.data.hasApiToken ? `<button class="btn danger" type="button" data-act="clear-token">${L("清除", "Clear")}</button>` : ""}
          </div>
          <div id="token-status" class="small"></div>
        </div></div>

        <div class="card"><div class="card-h"><div class="grow"><h2>${L("Cloudflare 登录", "Cloudflare sign-in")}</h2></div></div><div class="card-b col" style="gap:10px">
          <div class="row wrap">
            ${S.data.loggedIn ? pill("ok", L("已登录", "Signed in")) : pill("warn", L("未登录", "Signed out"))}
            <span class="mono small muted wrap">${esc(S.data.certPath)}</span>
            <span class="grow"></span>
            <button class="btn" type="button" data-act="login-start">${ic("key")} ${L("用浏览器登录", "Sign in with a browser")}</button>
          </div>
          <div id="login-status" class="small muted"></div>
        </div></div>

        <div class="card"><div class="card-h"><div class="grow"><h2>${L("默认运行参数", "Default run parameters")}</h2><div class="muted small">${L("新分享和新隧道继承这些值。", "New shares and tunnels inherit these.")}</div></div></div><div class="card-b col" style="gap:10px">
          ${fieldsHtml(fields.run, defaults.run, { advanced: false })}
          <details class="block"><summary>${ic("chev", "chev")} ${L("高级运行参数", "Advanced run parameters")}</summary><div class="body"><div class="form-grid">${fields.run.filter((f) => f.advanced).map((f) => fieldHtml(f, defaults.run[f.key])).join("")}</div></div></details>
        </div></div>

        <div class="card"><div class="card-h"><div class="grow"><h2>${L("默认来源参数", "Default origin parameters")}</h2><div class="muted small">${L("超时、TLS、Host 与连接池。", "Timeouts, TLS, Host and connection pool.")}</div></div></div><div class="card-b col" style="gap:10px">
          ${fieldsHtml(fields.origin, defaults.origin, { advanced: false })}
          <details class="block"><summary>${ic("chev", "chev")} ${L("高级来源参数", "Advanced origin parameters")}</summary><div class="body"><div class="form-grid">${fields.origin.filter((f) => f.advanced).map((f) => fieldHtml(f, defaults.origin[f.key])).join("")}</div></div></details>
        </div></div>

        <div class="row"><span class="grow"></span><button class="btn primary" type="submit">${L("保存设置", "Save settings")}</button></div>
      </form>
      <div class="card" style="margin-top:16px"><div class="card-h"><div class="grow"><h2>${L("重置插件数据", "Reset plugin data")}</h2></div></div><div class="card-b row">
        <div class="grow small muted">${L("删除分享、已保存端口、隧道设置与 Token。不会删除 Cloudflare 上的隧道。", "Removes shares, saved ports, tunnel settings and tokens. Tunnels on Cloudflare are untouched.")}</div>
        <button class="btn danger" data-act="reset">${L("重置", "Reset")}</button>
      </div></div>`
    }
  }

  // -------------------------------------------------------------- actions --
  const ACTIONS = {
    "toggle-theme"() {
      S.theme = S.theme === "dark" ? "light" : "dark"
      document.documentElement.setAttribute("data-theme", S.theme)
      render()
    },
    async refresh() {
      await loadOverview(true)
      if (S.view === "tunnels") await loadTunnels(true)
      if (S.view === "ports") await loadDetected()
      toast(L("已刷新", "Refreshed"), "ok", 1200)
    },
    go(el) {
      go(el.dataset.view)
    },
    "new-share"(el) {
      S.ui.newShare = true
      S.ui.shareMode = el.dataset.mode || setting("defaultShareMode", "quick")
      if (S.view !== "shares") go("shares")
      else render()
    },
    "new-share-close"() {
      S.ui.newShare = false
      render()
    },
    "share-mode"(el) {
      S.ui.shareMode = el.dataset.mode
      render()
    },
    "modal-close"() {
      closeModal()
    },
    async "pending-start"() {
      try {
        const r = await api("/api/autostart", { method: "POST", body: { start: true } })
        toast(L(`已启动 ${r.started} 个`, `Started ${r.started}`), "ok")
        await loadOverview(true)
      } catch (e) {
        fail(e)
      }
    },
    async "pending-off"() {
      try {
        await api("/api/autostart", { method: "POST", body: { start: false } })
        await loadOverview(true)
      } catch (e) {
        fail(e)
      }
    },
    "copy"(el) {
      copyText(el.dataset.text || "")
    },
    async "open-url"(el) {
      try {
        await api("/api/open", { method: "POST", body: { url: el.dataset.url } })
      } catch (e) {
        fail(e)
      }
    },
    async "share-start"(el) {
      const id = el.dataset.id
      await withBusy(el, async () => {
        try {
          await api(`/api/shares/${id}/start`, { method: "POST" })
          await loadOverview(true)
        } catch (e) {
          fail(e)
          await loadOverview(true)
        }
      })
    },
    async "share-stop"(el) {
      const id = el.dataset.id
      await withBusy(el, async () => {
        try {
          await api(`/api/shares/${id}/stop`, { method: "POST" })
          await loadOverview(true)
        } catch (e) {
          fail(e)
        }
      })
    },
    async "share-restart"(el) {
      const id = el.dataset.id
      await withBusy(el, async () => {
        try {
          const r = await api(`/api/shares/${id}/restart`, { method: "POST" })
          if (r.share && r.share.startError) toast(r.share.startError, "err", 7000)
          await loadOverview(true)
        } catch (e) {
          fail(e)
          await loadOverview(true)
        }
      })
    },
    async "share-logs"(el) {
      const id = el.dataset.id
      openLogsModal(L("分享日志", "Share logs"), `/api/shares/${id}/logs`)
    },
    async "share-edit"(el) {
      const s = (S.data.shares || []).find((x) => x.id === el.dataset.id)
      if (!s) return
      openShareEdit(s)
    },
    async "share-delete"(el) {
      const s = (S.data.shares || []).find((x) => x.id === el.dataset.id)
      if (!s) return
      confirmModal(L("删除这个分享？", "Delete this share?"), L(`会停止并移除 “${s.label}”。`, `This stops and removes “${s.label}”.`), async () => {
        await api(`/api/shares/${s.id}`, { method: "DELETE" })
        await loadOverview(true)
      })
    },
    async "share-dns"(el) {
      await withBusy(el, async () => {
        try {
          const r = await api(`/api/shares/${el.dataset.id}/dns`, { method: "POST", body: { overwrite: true } })
          toast(L("DNS 已创建", "DNS created"), "ok")
          await loadOverview(true)
        } catch (e) {
          fail(e)
        }
      })
    },
    async "save-detected"(el) {
      try {
        await api("/api/ports", { method: "POST", body: { port: Number(el.dataset.port), label: el.dataset.label || "" } })
        await loadOverview(true)
        await loadDetected()
      } catch (e) {
        fail(e)
      }
    },
    "edit-port"(el) {
      const port = Number(el.dataset.port)
      const p = (S.data.ports || []).find((x) => x.port === port)
      if (!p) return
      openModal({
        title: L(`编辑端口 ${port}`, `Edit port ${port}`),
        body: `<div class="form-grid">
          <div class="field"><label>${L("名称", "Label")}</label><input class="input" id="port-label" value="${esc(p.label)}"></div>
          <div class="field"><label>${L("备注", "Note")}</label><input class="input" id="port-note" value="${esc(p.note)}"></div>
        </div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="edit-port-save" data-port="${port}">${L("保存", "Save")}</button>`
      })
    },
    async "edit-port-save"(el) {
      await withBusy(el, async () => {
        try {
          await api(`/api/ports/${el.dataset.port}`, { method: "PATCH", body: { label: ($("#port-label") || {}).value || "", note: ($("#port-note") || {}).value || "" } })
          closeModal()
          await loadOverview(true)
          toast(L("已保存", "Saved"), "ok")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "delete-port"(el) {
      try {
        await api(`/api/ports/${el.dataset.port}`, { method: "DELETE" })
        await loadOverview(true)
      } catch (e) {
        fail(e)
      }
    },
    async "probe-port"(el) {
      await withBusy(el, async () => {
        try {
          const r = await api(`/api/ports/${el.dataset.port}/test`, { method: "POST", body: {} })
          toast(r.ok ? L(`可用 · HTTP ${r.status} · ${r.ms}ms`, `Up · HTTP ${r.status} · ${r.ms}ms`) : L(`不可用：${r.error || "HTTP " + r.status}`, `Down: ${r.error || "HTTP " + r.status}`), r.ok ? "ok" : "err")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "save-settings"(el) {
      // handled by form submit
    },
    async "verify-token"() {
      const box = $("#token-status")
      const typed = (($('input[name="apiToken"]') || {}).value || "").trim()
      if (box) box.innerHTML = `<span class="muted">${L("验证中…", "Checking…")}</span>`
      try {
        if (typed) await api("/api/settings", { method: "PATCH", body: { apiToken: typed } })
        const r = await api("/api/settings/token/verify", { method: "POST" })
        if (box) box.innerHTML = r.ok ? `<span class="pill ok">active</span> ${esc((r.accounts || []).map((a) => a.name).join(", "))}` : `<span class="pill err">${esc(r.error || "inactive")}</span>`
      } catch (e) {
        if (box) box.innerHTML = `<span class="pill err">${esc(e.message)}</span>`
      }
    },
    async "clear-token"() {
      try {
        await api("/api/settings", { method: "PATCH", body: { apiToken: "" } })
        S.zones = null
        S.records = null
        await loadOverview(true)
        toast(L("Token 已清除", "Token cleared"), "ok")
      } catch (e) {
        fail(e)
      }
    },
    async "reset"() {
      confirmModal(L("重置插件数据？", "Reset plugin data?"), L("分享、端口、隧道设置与 Token 都会被删除。Cloudflare 上的隧道不会被动。", "Shares, ports, tunnel settings and tokens are removed. Tunnels on Cloudflare stay."), async () => {
        await api("/api/reset", { method: "POST", body: { confirm: "reset" } })
        S.tunnels = null
        await loadOverview(true)
        toast(L("已重置", "Reset"), "ok")
      })
    },
    async "load-tunnels"(el) {
      await loadTunnels(el && el.dataset.fresh === "1")
    },
    "tunnel-toggle"(el) {
      const id = el.dataset.id
      S.ui.expanded[id] = !S.ui.expanded[id]
      render()
    },
    "tunnel-tab"(el) {
      const id = el.dataset.id
      S.ui.tab[id] = el.dataset.tab
      render()
      if (el.dataset.tab === "logs") refreshTunnelLogs(id)
      if (el.dataset.tab === "config") loadTunnelConfig(id)
    },
    async "tunnel-config"(el) {
      await loadTunnelConfig(el.dataset.id)
    },
    async "tunnel-logs-now"(el) {
      await refreshTunnelLogs(el.dataset.id)
    },
    async "create-tunnel"() {
      openModal({
        title: L("创建命名隧道", "Create a named tunnel"),
        body: `<div class="field"><label>${L("名称", "Name")}</label><input class="input" id="new-tunnel-name" placeholder="my-tunnel" spellcheck="false"><span class="hint">${L("小写字母、数字和连字符。", "Lowercase letters, digits and dashes.")}</span></div>
          <label class="check"><input type="checkbox" id="new-tunnel-autostart"> ${L("随 magpie 启动", "Start with magpie")}</label>
          <div class="notice">${ic("cloud")}<div class="grow">${L("会在 Cloudflare 账号里真正创建一个隧道，并在 ~/.cloudflared 写入凭据。", "This creates a real tunnel in your Cloudflare account and writes credentials in ~/.cloudflared.")}</div></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="create-tunnel-go">${L("创建", "Create")}</button>`
      })
    },
    async "create-tunnel-go"(el) {
      const name = ($("#new-tunnel-name") || {}).value || ""
      const autostart = Boolean(($("#new-tunnel-autostart") || {}).checked)
      await withBusy(el, async () => {
        try {
          await api("/api/tunnels", { method: "POST", body: { name, autostart } })
          closeModal()
          await loadTunnels(true)
          await loadOverview(true)
          toast(L("隧道已创建", "Tunnel created"), "ok")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "import-tunnel"() {
      openModal({
        title: L("导入账号里的隧道", "Import a tunnel"),
        body: `<div class="field"><label>${L("隧道 ID", "Tunnel ID")}</label><input class="input mono" id="import-id" placeholder="fe20bf0e-…" spellcheck="false"><span class="hint">${L("导入后本插件可以启动它并管理入口规则。需要凭据文件在 ~/.cloudflared。", "After importing, this plugin can run it and manage its ingress. Its credentials file must be in ~/.cloudflared.")}</span></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="import-tunnel-go">${L("导入", "Import")}</button>`
      })
    },
    async "import-tunnel-go"(el) {
      const id = (($("#import-id") || {}).value || "").trim()
      await withBusy(el, async () => {
        try {
          await api("/api/tunnels/import", { method: "POST", body: { id } })
          closeModal()
          await loadTunnels(true)
          toast(L("已导入", "Imported"), "ok")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "import-one"(el) {
      try {
        await api("/api/tunnels/import", { method: "POST", body: { id: el.dataset.id } })
        await loadTunnels(true)
        toast(L("已导入", "Imported"), "ok")
      } catch (e) {
        fail(e)
      }
    },
    async "tunnel-start"(el) {
      await withBusy(el, async () => {
        try {
          await api(`/api/tunnels/${el.dataset.id}/start`, { method: "POST" })
          await loadTunnels(true)
          await loadOverview(true)
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-stop"(el) {
      await withBusy(el, async () => {
        try {
          await api(`/api/tunnels/${el.dataset.id}/stop`, { method: "POST" })
          await loadTunnels(true)
          await loadOverview(true)
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-restart"(el) {
      await withBusy(el, async () => {
        try {
          await api(`/api/tunnels/${el.dataset.id}/restart`, { method: "POST" })
          await loadTunnels(true)
          await loadOverview(true)
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-cleanup"(el) {
      await withBusy(el, async () => {
        try {
          const r = await api(`/api/tunnels/${el.dataset.id}/cleanup`, { method: "POST", body: {} })
          toast(L("已清理连接", "Connections cleaned up"), "ok")
          await loadTunnels(true)
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-delete"(el) {
      const t = ((S.tunnels && S.tunnels.local) || []).find((x) => x.id === el.dataset.id)
      if (!t) return
      openModal({
        title: L("删除隧道", "Delete tunnel"),
        body: `<div class="notice err">${ic("alert")}<div class="grow">${L("默认只移除这里的设置，隧道本身留在 Cloudflare 上。勾选下面第一项才会真的从账号里删掉它。", "By default only the settings here are removed and the tunnel stays in the account. Tick the first box to really delete it on Cloudflare.")}</div></div>
          <label class="check"><input type="checkbox" id="del-tunnel-remote"> ${L("同时从 Cloudflare 删除", "Also delete on Cloudflare")}</label>
          <label class="check"><input type="checkbox" id="del-tunnel-force"> ${L("强制删除，即使还有连接", "Force, even if connectors are still attached")}</label>
          <div class="field mt"><label>${L(`输入隧道名 ${t.name} 确认`, `Type the tunnel name ${t.name} to confirm`)}</label><input class="input" id="del-tunnel-confirm" spellcheck="false"></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn danger" data-act="tunnel-delete-go" data-id="${esc(t.id)}" data-name="${esc(t.name)}">${L("删除", "Delete")}</button>`
      })
    },
    async "tunnel-delete-go"(el) {
      const confirm = (($("#del-tunnel-confirm") || {}).value || "").trim()
      const remote = Boolean(($("#del-tunnel-remote") || {}).checked)
      const force = Boolean(($("#del-tunnel-force") || {}).checked)
      await withBusy(el, async () => {
        try {
          await api(`/api/tunnels/${el.dataset.id}`, { method: "DELETE", body: { confirm, remote, force } })
          closeModal()
          await loadTunnels(true)
          await loadOverview(true)
          toast(L("隧道已删除", "Tunnel deleted"), "ok")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-token-save"(el) {
      const t = ((S.tunnels && S.tunnels.local) || []).find((x) => x.id === el.dataset.id)
      if (!t) return
      openModal({
        title: L("保存隧道 Token", "Save tunnel token"),
        wide: true,
        body: `<div class="notice info">${ic("info")}<div class="grow">${L("远端托管的隧道用 Token 运行，不再读取本地 YAML。留空并保存会清除已存的 Token。", "A remotely managed tunnel runs from its token instead of a local YAML. Save an empty value to clear the stored token.")}</div></div>
          <div class="field"><label>${L("隧道 Token", "Tunnel token")}</label><textarea class="textarea mono" id="tunnel-token-value" rows="4" spellcheck="false" placeholder="eyJhIjoi…"></textarea></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="tunnel-token-save-go" data-id="${esc(t.id)}">${L("保存", "Save")}</button>`
      })
    },
    async "tunnel-token-save-go"(el) {
      await withBusy(el, async () => {
        try {
          const token = (($("#tunnel-token-value") || {}).value || "").trim()
          const r = await api(`/api/tunnels/${el.dataset.id}/token`, { method: "PUT", body: { token } })
          closeModal()
          toast(r.saved ? L("Token 已保存", "Token saved") : L("Token 已清除", "Token cleared"), "ok")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-remote-config"(el) {
      const id = el.dataset.id
      const saved = (S.data.settings && S.data.settings.apiAccountId) || ""
      if (saved) return openRemoteConfig(id, saved)
      let accounts = []
      try {
        const v = await api("/api/settings/token/verify", { method: "POST" })
        if (!v.ok) throw new Error(v.error || "the API token is not active")
        accounts = v.accounts || []
      } catch (e) {
        return fail(e)
      }
      if (!accounts.length) return fail(new Error(L("这个 Token 看不到任何账号。", "This token cannot see any account.")))
      openModal({
        title: L("选择账号", "Choose an account"),
        body: `<div class="field"><label>${L("Cloudflare 账号", "Cloudflare account")}</label><select class="select" id="remote-account">${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</select></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="remote-account-go" data-id="${esc(id)}">${L("继续", "Continue")}</button>`
      })
    },
    async "remote-account-go"(el) {
      const account = ($("#remote-account") || {}).value || ""
      closeModal()
      if (account) await openRemoteConfig(el.dataset.id, account)
    },
    async "tunnel-config-view"(el) {
      const id = el.dataset.id
      try {
        const r = await api(`/api/tunnels/${id}/config`)
        openModal({
          title: L("生成的配置", "Generated config"),
          wide: true,
          body: `${r.file ? `<div class="hint mono">${esc(r.file)}</div>` : `<div class="hint">${L("这个隧道还没有写入配置文件；下面是启动时会写入的内容。", "No config file has been written yet; this is what will be written when it starts.")}</div>`}
            <textarea class="textarea mono" rows="18" readonly data-select>${esc(r.yaml)}</textarea>`,
          footer: `<button class="btn" data-act="copy" data-text="${esc(r.yaml)}">${ic("copy")} ${L("复制", "Copy")}</button><button class="btn" data-act="modal-close">${L("关闭", "Close")}</button>`
        })
      } catch (e) {
        fail(e)
      }
    },
    async "tunnel-token"(el) {
      const t = ((S.tunnels && S.tunnels.local) || []).find((x) => x.id === el.dataset.id)
      if (!t) return
      try {
        const r = await api(`/api/tunnels/${t.id}/token`)
        openModal({
          title: L("隧道 Token", "Tunnel token"),
          wide: true,
          body: `<div class="notice warn">${ic("lock")}<div class="grow">${L("Token 等同于运行这个隧道的权限，不要分享给不可信的人。", "The token grants the right to run this tunnel. Do not share it with anyone you do not trust.")}</div></div>
            <textarea class="textarea" rows="5" readonly data-select>${esc(r.token)}</textarea>
            <div class="hint">${L("来源：", "Source: ")}${esc(r.source)}</div>`,
          footer: `<button class="btn" data-act="copy" data-text="${esc(r.token)}">${ic("copy")} ${L("复制", "Copy")}</button><button class="btn" data-act="modal-close">${L("关闭", "Close")}</button>`
        })
      } catch (e) {
        fail(e)
      }
    },
    async "tunnel-info"(el) {
      const id = el.dataset.id
      openModal({
        title: L("连接器", "Connectors"),
        wide: true,
        body: `<div id="tunnel-info-body">${logsBox([], L("读取中…", "Loading…"))}</div>`,
        footer: `<button class="btn" data-act="modal-close">${L("关闭", "Close")}</button><button class="btn" data-act="tunnel-info-now" data-id="${esc(id)}">${ic("refresh")} ${L("刷新", "Refresh")}</button>`
      })
      await refreshTunnelInfo(id)
    },
    async "remote-config-save"(el) {
      await withBusy(el, async () => {
        try {
          const raw = (($("#remote-config-value") || {}).value || "").trim()
          let config
          try {
            config = raw ? JSON.parse(raw) : {}
          } catch {
            throw new Error(L("这段 JSON 无法解析。", "That JSON does not parse."))
          }
          await api(`/api/remote-config/${el.dataset.account}/${el.dataset.id}`, { method: "PUT", body: { config } })
          closeModal()
          toast(L("远程配置已保存", "Remote config saved"), "ok")
        } catch (e) {
          fail(e)
        }
      })
    },
    async "tunnel-info-now"(el) {
      await refreshTunnelInfo(el.dataset.id)
    },
    async "route-add"(el) {
      openRouteModal(el.dataset.id, null)
    },
    async "route-edit"(el) {
      const t = ((S.tunnels && S.tunnels.local) || []).find((x) => x.id === el.dataset.id)
      const r = t && t.routes.find((x) => x.id === el.dataset.route)
      if (t && r) openRouteModal(t.id, r)
    },
    async "route-delete"(el) {
      try {
        await api(`/api/tunnels/${el.dataset.id}/routes/${el.dataset.route}`, { method: "DELETE" })
        await loadTunnels(true)
      } catch (e) {
        fail(e)
      }
    },
    async "route-up"(el) {
      await moveRoute(el.dataset.id, el.dataset.route, -1)
    },
    async "route-down"(el) {
      await moveRoute(el.dataset.id, el.dataset.route, 1)
    },
    async "validate-tunnel"(el) {
      await withBusy(el, async () => {
        try {
          const r = await api(`/api/tunnels/${el.dataset.id}/validate`, { method: "POST", body: {} })
          openModal({ title: L("入口校验", "Ingress validation"), body: `<pre class="code">${esc(r.text || (r.ok ? "valid" : ""))}</pre>`, footer: `<button class="btn" data-act="modal-close">${L("关闭", "Close")}</button>` })
        } catch (e) {
          fail(e)
        }
      })
    },
    async "rule-test"(el) {
      openModal({
        title: L("测试 URL 命中", "Which rule matches"),
        body: `<div class="field"><label>${L("完整 URL", "Full URL")}</label><input class="input" id="rule-url" placeholder="https://demo.example.com/app/x" spellcheck="false"></div><div id="rule-out"></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("关闭", "Close")}</button><button class="btn primary" data-act="rule-test-go" data-id="${esc(el.dataset.id)}">${L("测试", "Test")}</button>`
      })
    },
    async "rule-test-go"(el) {
      const url = (($("#rule-url") || {}).value || "").trim()
      const out = $("#rule-out")
      try {
        const r = await api(`/api/tunnels/${el.dataset.id}/rule`, { method: "POST", body: { url } })
        if (out) out.innerHTML = `<pre class="code">${esc(r.text || (r.ok ? "matched" : "no rule"))}</pre>`
      } catch (e) {
        if (out) out.innerHTML = `<div class="notice err">${ic("alert")}<div class="grow">${esc(e.message)}</div></div>`
      }
    },
  }

  async function moveRoute(tunnelId, routeId, delta) {
    const t = ((S.tunnels && S.tunnels.local) || []).find((x) => x.id === tunnelId)
    if (!t) return
    const order = t.routes.map((r) => r.id)
    const i = order.indexOf(routeId)
    const j = i + delta
    if (i < 0 || j < 0 || j >= order.length) return
    ;[order[i], order[j]] = [order[j], order[i]]
    try {
      await api(`/api/tunnels/${tunnelId}/routes/reorder`, { method: "POST", body: { order } })
      await loadTunnels(true)
    } catch (e) {
      fail(e)
    }
  }

  function openRouteModal(tunnelId, route) {
    const fields = S.schema || { origin: [] }
    const origin = route ? route.originRequest : (S.data.settings.defaults || {}).origin || {}
    openModal({
      title: route ? L("编辑入口规则", "Edit ingress rule") : L("添加入口规则", "Add ingress rule"),
      wide: true,
      body: `<div class="form-grid">
        <div class="field"><label>${L("域名", "Hostname")}</label><input class="input" id="route-host" value="${esc(route ? route.hostname : "")}" placeholder="demo.example.com" spellcheck="false"></div>
        <div class="field"><label>${L("路径正则（可选）", "Path regex (optional)")}</label><input class="input" id="route-path" value="${esc(route ? route.path : "")}" placeholder="^/app" spellcheck="false"></div>
        <div class="field full"><label>${L("本地服务", "Local service")}</label><input class="input" id="route-service" value="${esc(route ? route.service : "http://127.0.0.1:8080")}" placeholder="http://127.0.0.1:8080 / tcp://localhost:22 / unix:/tmp/app.sock" spellcheck="false"></div>
        <label class="check full"><input type="checkbox" id="route-enabled" ${!route || route.enabled !== false ? "checked" : ""}> ${L("启用这条规则", "Enable this rule")}</label>
      </div>
      <details class="block"><summary>${ic("chev", "chev")} ${L("这条规则的来源参数", "Origin parameters for this rule")}</summary><div class="body"><div class="form-grid">${fields.origin.map((f) => fieldHtml(f, origin[f.key])).join("")}</div></div></details>`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="route-save" data-id="${esc(tunnelId)}" data-route="${esc(route ? route.id : "")}">${L("保存", "Save")}</button>`
    })
  }

  ACTIONS["route-save"] = async (el) => {
    const body = {
      hostname: ($("#route-host") || {}).value || "",
      path: ($("#route-path") || {}).value || "",
      service: ($("#route-service") || {}).value || "",
      enabled: Boolean(($("#route-enabled") || {}).checked),
      originRequest: readFields($("#modal-root"), (S.schema || { origin: [] }).origin)
    }
    const tunnelId = el.dataset.id
    const routeId = el.dataset.route
    await withBusy(el, async () => {
      try {
        if (routeId) await api(`/api/tunnels/${tunnelId}/routes/${routeId}`, { method: "PATCH", body })
        else await api(`/api/tunnels/${tunnelId}/routes`, { method: "POST", body })
        closeModal()
        await loadTunnels(true)
        toast(L("规则已保存", "Rule saved"), "ok")
      } catch (e) {
        fail(e)
      }
    })
  }

  ACTIONS["dns-create"] = () => {
    const tunnels = (S.data.tunnels || []).map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")
    openModal({
      title: L("新建 CNAME", "New CNAME"),
      body: `<div class="form-grid">
        <div class="field full"><label>${L("域名", "Hostname")}</label><input class="input" id="dns-host" placeholder="demo.example.com" spellcheck="false"></div>
        <div class="field full"><label>${L("指向隧道", "Point at tunnel")}</label><select class="select" id="dns-tunnel">${tunnels}</select></div>
        <label class="check full"><input type="checkbox" id="dns-overwrite"> ${L("覆盖已有记录", "Overwrite an existing record")}</label>
      </div>`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="dns-create-go">${L("创建", "Create")}</button>`
    })
  }

  ACTIONS["dns-create-go"] = async (el) => {
    await withBusy(el, async () => {
      try {
        await api("/api/dns", {
          method: "POST",
          body: {
            hostname: ($("#dns-host") || {}).value || "",
            tunnelId: ($("#dns-tunnel") || {}).value || "",
            overwrite: Boolean(($("#dns-overwrite") || {}).checked)
          }
        })
        closeModal()
        toast(L("DNS 记录已创建", "DNS record created"), "ok")
        await loadRecords()
      } catch (e) {
        fail(e)
      }
    })
  }

  ACTIONS["dns-delete"] = async (el) => {
    confirmModal(L("删除这条 DNS 记录？", "Delete this DNS record?"), L("记录会从 Cloudflare 上删除。", "The record is removed from Cloudflare."), async () => {
      await api(`/api/dns/${el.dataset.zone}/${el.dataset.record}`, { method: "DELETE" })
      await loadRecords()
      toast(L("已删除", "Deleted"), "ok")
    })
  }

  ACTIONS["dns-edit"] = (el) => {
    openModal({
      title: L("编辑 DNS 记录", "Edit DNS record"),
      body: `<div class="form-grid">
        <div class="field full"><label>${L("名称", "Name")}</label><input class="input mono" value="${esc(el.dataset.name)}" readonly></div>
        <div class="field full"><label>${L("内容", "Content")}</label><input class="input mono" id="dns-edit-content" value="${esc(el.dataset.content)}" spellcheck="false"></div>
        <label class="check full"><input type="checkbox" id="dns-edit-proxied" ${el.dataset.proxied === "1" ? "checked" : ""}> ${L("经 Cloudflare 代理", "Proxied through Cloudflare")}</label>
      </div>`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="dns-edit-save" data-zone="${esc(el.dataset.zone)}" data-record="${esc(el.dataset.record)}">${L("保存", "Save")}</button>`
    })
  }

  ACTIONS["dns-edit-save"] = async (el) => {
    await withBusy(el, async () => {
      try {
        await api(`/api/dns/${el.dataset.zone}/${el.dataset.record}`, {
          method: "PATCH",
          body: { content: ($("#dns-edit-content") || {}).value || "", proxied: Boolean(($("#dns-edit-proxied") || {}).checked) }
        })
        closeModal()
        await loadRecords()
        toast(L("已保存", "Saved"), "ok")
      } catch (e) {
        fail(e)
      }
    })
  }

  ACTIONS["load-records"] = async () => {
    await loadRecords()
  }

  ACTIONS["load-zones"] = async (el) => {
    await withBusy(el, async () => {
      try {
        const r = await api("/api/zones")
        S.zones = r.zones
        if (!S.zoneId && r.zones[0]) S.zoneId = r.zones[0].id
        render()
      } catch (e) {
        fail(e)
      }
    })
  }

  ACTIONS["share-port"] = (el) => {
    S.ui.newShare = true
    S.ui.shareMode = "quick"
    S.ui.prefillTarget = el.dataset.port
    S.ui.prefillLabel = el.dataset.label || ""
    if (S.view !== "shares") go("shares")
    else render()
    setTimeout(() => {
      const input = $('form[data-form="create-share"] input[name="target"]')
      if (input && S.ui.prefillTarget) input.value = S.ui.prefillTarget
      const label = $('form[data-form="create-share"] input[name="label"]')
      if (label && S.ui.prefillLabel) label.value = S.ui.prefillLabel
    }, 30)
  }

  ACTION_ALIASES()
  function ACTION_ALIASES() {
    ACTIONS["refresh-detected"] = async (el) => {
      await withBusy(el, async () => {
        await loadDetected()
      })
    }
    ACTIONS["load-private"] = async (el) => {
      await withBusy(el, async () => {
        await loadPrivate()
      })
    }
    ACTIONS["vnet-add"] = () => {
      openModal({
        title: L("新建虚拟网络", "New virtual network"),
        body: `<div class="form-grid"><div class="field"><label>${L("名称", "Name")}</label><input class="input" id="vnet-name" placeholder="office" spellcheck="false"></div>
          <div class="field"><label>${L("备注", "Comment")}</label><input class="input" id="vnet-comment"></div>
          <label class="check full"><input type="checkbox" id="vnet-default"> ${L("设为默认网络", "Make it the default network")}</label></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="vnet-add-go">${L("创建", "Create")}</button>`
      })
    }
    ACTIONS["vnet-add-go"] = async (el) => {
      await withBusy(el, async () => {
        try {
          await api("/api/vnets", { method: "POST", body: { name: ($("#vnet-name") || {}).value || "", comment: ($("#vnet-comment") || {}).value || "", makeDefault: Boolean(($("#vnet-default") || {}).checked) } })
          closeModal()
          await loadPrivate()
        } catch (e) {
          fail(e)
        }
      })
    }
    ACTIONS["vnet-edit"] = (el) => {
      openModal({
        title: L("编辑虚拟网络", "Edit virtual network"),
        body: `<div class="form-grid"><div class="field"><label>${L("名称", "Name")}</label><input class="input" id="vnet-name" value="${esc(el.dataset.name)}" spellcheck="false"></div>
          <div class="field"><label>${L("备注", "Comment")}</label><input class="input" id="vnet-comment" value="${esc(el.dataset.comment)}"></div>
          <label class="check full"><input type="checkbox" id="vnet-default" ${el.dataset.default === "1" ? "checked" : ""}> ${L("设为默认网络", "Make it the default network")}</label></div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="vnet-edit-save" data-id="${esc(el.dataset.id)}">${L("保存", "Save")}</button>`
      })
    }
    ACTIONS["vnet-edit-save"] = async (el) => {
      await withBusy(el, async () => {
        try {
          await api(`/api/vnets/${el.dataset.id}`, { method: "PATCH", body: { name: ($("#vnet-name") || {}).value || "", comment: ($("#vnet-comment") || {}).value || "", makeDefault: Boolean(($("#vnet-default") || {}).checked) } })
          closeModal()
          await loadPrivate()
        } catch (e) {
          fail(e)
        }
      })
    }
    ACTIONS["vnet-delete"] = async (el) => {
      try {
        await api(`/api/vnets/${el.dataset.id}`, { method: "DELETE" })
        await loadPrivate()
      } catch (e) {
        fail(e)
      }
    }
    ACTIONS["route-ip-add"] = () => {
      const tunnels = (S.data.tunnels || []).map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")
      const vnets = (S.vnets || []).map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join("")
      openModal({
        title: L("添加 IP 路由", "Add an IP route"),
        body: `<div class="form-grid">
          <div class="field"><label>CIDR</label><input class="input mono" id="route-cidr" placeholder="10.0.0.0/24" spellcheck="false"></div>
          <div class="field"><label>${L("隧道", "Tunnel")}</label><select class="select" id="route-tunnel">${tunnels}</select></div>
          <div class="field"><label>${L("虚拟网络（可选）", "Virtual network (optional)")}</label><select class="select" id="route-vnet"><option value="">default</option>${vnets}</select></div>
          <div class="field"><label>${L("备注", "Comment")}</label><input class="input" id="route-comment"></div>
        </div>`,
        footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="route-ip-add-go">${L("添加", "Add")}</button>`
      })
    }
    ACTIONS["route-ip-add-go"] = async (el) => {
      await withBusy(el, async () => {
        try {
          await api("/api/private-routes", { method: "POST", body: { cidr: ($("#route-cidr") || {}).value || "", tunnelId: ($("#route-tunnel") || {}).value || "", vnetId: ($("#route-vnet") || {}).value || "", comment: ($("#route-comment") || {}).value || "" } })
          closeModal()
          await loadPrivate()
        } catch (e) {
          fail(e)
        }
      })
    }
    ACTIONS["route-ip-delete"] = async (el) => {
      try {
        await api(`/api/private-routes/${el.dataset.id}`, { method: "DELETE" })
        await loadPrivate()
      } catch (e) {
        fail(e)
      }
    }
    ACTIONS["diag-run"] = async (el) => {
      await withBusy(el, async () => {
        try {
          const r = await api("/api/diagnostics/diag", { method: "POST", body: {} })
          S.ui.diag = r.text || (r.ok ? "ok" : "")
          render()
        } catch (e) {
          fail(e)
        }
      })
    }
    ACTIONS["diag-validate"] = async (el) => {
      const id = ($("#diag-out") && ($('select[name="tunnelId"]') || {}).value) || ""
      const out = $("#diag-out")
      if (!id) {
        if (out) out.textContent = L("先在左边选一个隧道。", "Pick a tunnel on the left first.")
        return
      }
      try {
        const r = await api(`/api/tunnels/${encodeURIComponent(id)}/validate`, { method: "POST", body: {} })
        if (out) out.textContent = r.text || (r.ok ? "valid" : "")
      } catch (e) {
        if (out) out.textContent = e.message
      }
    }
    ACTIONS["diag-rule"] = async () => {
      const id = ($('select[name="tunnelId"]') || {}).value || ""
      const url = ($("#diag-url") || {}).value || ""
      const out = $("#diag-out")
      if (!id) {
        if (out) out.textContent = L("先在左边选一个隧道。", "Pick a tunnel on the left first.")
        return
      }
      try {
        const r = await api(`/api/tunnels/${encodeURIComponent(id)}/rule`, { method: "POST", body: { url } })
        if (out) out.textContent = r.text || ""
      } catch (e) {
        if (out) out.textContent = e.message
      }
    }
    ACTIONS["login-start"] = async (el) => {
      await withBusy(el, async () => {
        try {
          const r = await api("/api/account/login", { method: "POST", body: {} })
          openModal({
            title: L("登录 Cloudflare", "Sign in to Cloudflare"),
            body: `<div class="col" style="gap:12px">
              <p class="small muted">${L("在浏览器里完成授权，回来这里会自动检测。", "Authorize in your browser; this page notices when it is done.")}</p>
              <div class="url">${ic("external")}<a class="grow" href="${esc(r.url || "https://dash.cloudflare.com/argotunnel")}" target="_blank" rel="noreferrer" data-act="open-url" data-url="${esc(r.url || "https://dash.cloudflare.com/argotunnel")}">${esc(r.url || "https://dash.cloudflare.com/argotunnel")}</a><button class="btn sm icon" data-act="copy" data-text="${esc(r.url || "")}">${ic("copy")}</button></div>
              <div id="login-wait" class="small muted">${L("等待授权…", "Waiting for authorization…")}</div>
            </div>`,
            footer: `<button class="btn" data-act="login-cancel">${L("取消", "Cancel")}</button><button class="btn primary" data-act="login-check">${L("我已授权", "I have authorized")}</button>`
          })
          pollLogin()
        } catch (e) {
          fail(e)
        }
      })
    }
    ACTIONS["login-check"] = async (el) => {
      await withBusy(el, async () => {
        try {
          const r = await api("/api/account/login")
          if (r.loggedIn) {
            closeModal()
            await loadOverview(true)
            toast(L("已登录 Cloudflare", "Signed in to Cloudflare"), "ok")
          } else {
            toast(L("还没有检测到授权", "Authorization not seen yet"), "err")
          }
        } catch (e) {
          fail(e)
        }
      })
    }
    ACTIONS["login-cancel"] = async () => {
      try {
        await api("/api/account/login", { method: "DELETE" })
      } catch {}
      closeModal()
    }
  }

  let loginPoll = null
  function pollLogin() {
    if (loginPoll) clearInterval(loginPoll)
    loginPoll = setInterval(async () => {
      try {
        const r = await api("/api/account/login")
        const box = $("#login-wait")
        if (r.loggedIn) {
          clearInterval(loginPoll)
          loginPoll = null
          closeModal()
          await loadOverview(true)
          toast(L("已登录 Cloudflare", "Signed in to Cloudflare"), "ok")
        } else if (box) {
          box.textContent = r.error || L("等待授权…", "Waiting for authorization…")
        }
      } catch {}
    }, 2500)
  }

  // --------------------------------------------------------------- forms --
  const FORMS = {}

  FORMS["quick-share"] = async (form) => {
    const fd = new FormData(form)
    const target = String(fd.get("target") || "").trim()
    const label = String(fd.get("label") || "").trim()
    if (!target) return toast(L("填一个端口或地址", "Enter a port or URL"), "err")
    await submitForm(form, async () => {
      const r = await api("/api/shares", { method: "POST", body: { mode: "quick", target: { url: target }, label, autostart: fd.get("autostart") === "on", start: true } })
      if (r.startError) toast(r.startError, "err", 7000)
      form.reset()
      await loadOverview(true)
    })
  }

  FORMS["create-share"] = async (form) => {
    const fd = new FormData(form)
    const mode = S.ui.shareMode
    const body = {
      mode,
      target: { url: String(fd.get("target") || "").trim() },
      label: String(fd.get("label") || "").trim(),
      autostart: fd.get("autostart") === "on",
      start: fd.get("start") === "on"
    }
    if (mode === "custom") {
      body.hostname = String(fd.get("hostname") || "").trim()
      body.path = String(fd.get("path") || "").trim()
      body.tunnelId = String(fd.get("tunnelId") || "")
      body.tunnelName = String(fd.get("tunnelName") || "").trim()
      body.createDns = fd.get("createDns") === "on"
      body.dnsOverwrite = fd.get("dnsOverwrite") === "on"
    }
    body.run = readFields(form, (S.schema || { run: [] }).run)
    body.originRequest = readFields(form, (S.schema || { origin: [] }).origin)
    await submitForm(form, async () => {
      const r = await api("/api/shares", { method: "POST", body })
      if (r.startError) toast(r.startError, "err", 7000)
      S.ui.newShare = false
      await loadOverview(true)
      toast(L("分享已创建", "Share created"), "ok")
    })
  }

  FORMS["add-port"] = async (form) => {
    const fd = new FormData(form)
    await submitForm(form, async () => {
      await api("/api/ports", { method: "POST", body: { port: Number(fd.get("port")), label: String(fd.get("label") || ""), note: String(fd.get("note") || "") } })
      form.reset()
      await loadOverview(true)
    })
  }

  FORMS["save-settings"] = async (form) => {
    const fd = new FormData(form)
    const body = {
      launchMode: String(fd.get("launchMode") || "ask"),
      defaultShareMode: String(fd.get("defaultShareMode") || "quick"),
      managedTunnelName: String(fd.get("managedTunnelName") || ""),
      cloudflaredPath: String(fd.get("cloudflaredPath") || ""),
      apiAccountId: String(fd.get("apiAccountId") || ""),
      logRetention: Number(fd.get("logRetention") || 2000),
      autoRestart: fd.get("autoRestart") === "on",
      defaults: {
        run: readFields(form, (S.schema || { run: [] }).run),
        origin: readFields(form, (S.schema || { origin: [] }).origin)
      }
    }
    const token = String(fd.get("apiToken") || "").trim()
    if (token) body.apiToken = token
    await submitForm(form, async () => {
      await api("/api/settings", { method: "PATCH", body })
      await loadOverview(true)
      toast(L("设置已保存", "Settings saved"), "ok")
    })
  }

  FORMS["save-tunnel-run"] = async (form) => {
    const id = form.dataset.id
    const run = readFields(form, (S.schema || { run: [] }).run)
    await submitForm(form, async () => {
      await api(`/api/tunnels/${id}`, { method: "PATCH", body: { run } })
      await loadTunnels(true)
      toast(L("已保存", "Saved"), "ok")
    })
  }

  FORMS["save-tunnel-origin"] = async (form) => {
    const id = form.dataset.id
    const originRequest = readFields(form, (S.schema || { origin: [] }).origin)
    await submitForm(form, async () => {
      await api(`/api/tunnels/${id}`, { method: "PATCH", body: { originRequest } })
      await loadTunnels(true)
      toast(L("已保存", "Saved"), "ok")
    })
  }

  FORMS["save-tunnel-manage"] = async (form) => {
    const id = form.dataset.id
    const fd = new FormData(form)
    const body = {
      autostart: fd.get("autostart") === "on",
      management: String(fd.get("management") || "local"),
      credentialsFile: String(fd.get("credentialsFile") || "").trim(),
      catchAll: {
        service: String(fd.get("catchAllService") || "").trim() || "http_status:404",
        hostname: String(fd.get("catchAllHostname") || "").trim()
      }
    }
    await submitForm(form, async () => {
      await api(`/api/tunnels/${id}`, { method: "PATCH", body })
      await loadTunnels(true)
      toast(L("已保存", "Saved"), "ok")
    })
  }

  FORMS["tunnel-dns"] = async (form) => {
    const id = form.dataset.id
    const fd = new FormData(form)
    await submitForm(form, async () => {
      const r = await api(`/api/tunnels/${id}/dns`, { method: "POST", body: { hostname: String(fd.get("hostname") || ""), overwrite: fd.get("overwrite") === "on" } })
      form.reset()
      toast(L("DNS 记录已创建", "DNS record created"), "ok")
    })
  }

  async function submitForm(form, fn) {
    const btn = form.querySelector('button[type="submit"]')
    if (btn) btn.classList.add("loading")
    try {
      await fn()
    } catch (e) {
      fail(e)
    } finally {
      if (btn) btn.classList.remove("loading")
    }
  }

  // ------------------------------------------------------------- helpers --
  async function withBusy(el, fn) {
    if (el) {
      el.classList.add("loading")
      el.disabled = true
    }
    try {
      await fn()
    } finally {
      if (el) {
        el.classList.remove("loading")
        el.disabled = false
      }
    }
  }

  function confirmModal(title, text, onYes) {
    openModal({
      title,
      body: `<div class="notice warn">${ic("alert")}<div class="grow">${esc(text)}</div></div>`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn danger" id="confirm-yes">${L("确认", "Confirm")}</button>`
    })
    setTimeout(() => {
      const b = $("#confirm-yes")
      if (!b) return
      b.addEventListener("click", async () => {
        b.disabled = true
        try {
          await onYes()
          closeModal()
        } catch (e) {
          fail(e)
          b.disabled = false
        }
      })
    }, 20)
  }

  function openShareEdit(s) {
    const fields = S.schema || { run: [], origin: [] }
    openModal({
      title: L("编辑分享", "Edit share"),
      wide: true,
      body: `<div class="form-grid">
        <div class="field"><label>${L("名称", "Label")}</label><input class="input" id="edit-label" value="${esc(s.label)}"></div>
        <div class="field"><label>${L("本地服务", "Local service")}</label><input class="input mono" id="edit-target" value="${esc(s.target.url)}" spellcheck="false"></div>
        ${s.mode === "custom" ? `<div class="field"><label>${L("域名", "Hostname")}</label><input class="input mono" id="edit-host" value="${esc(s.custom.hostname)}" spellcheck="false"></div><div class="field"><label>${L("路径", "Path")}</label><input class="input mono" id="edit-path" value="${esc(s.custom.path)}" spellcheck="false"></div><div class="field"><label>${L("隧道", "Tunnel")}</label><select class="select" id="edit-tunnel">${(S.data.tunnels || []).map((t) => `<option value="${esc(t.id)}" ${t.id === s.custom.tunnelId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></div>` : ""}
        <label class="check"><input type="checkbox" id="edit-autostart" ${s.autostart ? "checked" : ""}> ${L("随 magpie 启动", "Start with magpie")}</label>
      </div>
      <details class="block"><summary>${ic("chev", "chev")} ${L("运行参数", "Run parameters")}</summary><div class="body"><div class="form-grid">${fields.run.map((f) => fieldHtml(f, s.run[f.key])).join("")}</div></div></details>
      <details class="block"><summary>${ic("chev", "chev")} ${L("来源参数", "Origin parameters")}</summary><div class="body"><div class="form-grid">${fields.origin.map((f) => fieldHtml(f, s.originRequest[f.key])).join("")}</div></div></details>
      ${s.mode === "quick" ? `<div class="notice info">${ic("cloud")}<div class="grow">${L("想要稳定地址？可以把这个随机地址换成自定义域名。", "Want a stable address? Convert this random address to your own hostname.")}</div><button class="btn sm" data-act="share-convert" data-id="${esc(s.id)}">${L("转换", "Convert")}</button></div>` : ""}`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="share-edit-save" data-id="${esc(s.id)}">${L("保存", "Save")}</button>`
    })
  }

  ACTIONS["share-edit-save"] = async (el) => {
    const root = $("#modal-root")
    const id = el.dataset.id
    const s = (S.data.shares || []).find((x) => x.id === id)
    if (!s) return
    const body = {
      label: ($("#edit-label") || {}).value || "",
      target: { url: ($("#edit-target") || {}).value || "" },
      autostart: Boolean(($("#edit-autostart") || {}).checked),
      run: readFields(root, (S.schema || { run: [] }).run),
      originRequest: readFields(root, (S.schema || { origin: [] }).origin)
    }
    if (s.mode === "custom") {
      body.custom = { hostname: ($("#edit-host") || {}).value || "", path: ($("#edit-path") || {}).value || "", tunnelId: ($("#edit-tunnel") || {}).value || "" }
    }
    await withBusy(el, async () => {
      try {
        const r = await api(`/api/shares/${id}`, { method: "PATCH", body })
        if (r.warning) toast(r.warning, "err", 6000)
        closeModal()
        await loadOverview(true)
        toast(L("已保存", "Saved"), "ok")
      } catch (e) {
        fail(e)
      }
    })
  }

  ACTIONS["share-convert"] = (el) => {
    const s = (S.data.shares || []).find((x) => x.id === el.dataset.id)
    if (!s) return
    const tunnels = (S.data.tunnels || []).map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")
    openModal({
      title: L("换成自定义域名", "Switch to a custom domain"),
      body: `<div class="form-grid">
        <div class="field full"><label>${L("域名", "Hostname")}</label><input class="input" id="conv-host" placeholder="demo.example.com" spellcheck="false"></div>
        <div class="field full"><label>${L("隧道", "Tunnel")}</label><select class="select" id="conv-tunnel"><option value="">${L("受管隧道", "Managed tunnel")}</option>${tunnels}</select></div>
        <label class="check full"><input type="checkbox" id="conv-overwrite"> ${L("覆盖已有记录", "Overwrite an existing record")}</label>
      </div>`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn primary" data-act="share-convert-go" data-id="${esc(s.id)}">${L("转换", "Convert")}</button>`
    })
  }

  ACTIONS["share-convert-go"] = async (el) => {
    await withBusy(el, async () => {
      try {
        const r = await api(`/api/shares/${el.dataset.id}/convert`, {
          method: "POST",
          body: { hostname: ($("#conv-host") || {}).value || "", tunnelId: ($("#conv-tunnel") || {}).value || "", dnsOverwrite: Boolean(($("#conv-overwrite") || {}).checked) }
        })
        if (r.warning) toast(r.warning, "err", 6000)
        closeModal()
        await loadOverview(true)
        toast(L("已转换", "Converted"), "ok")
      } catch (e) {
        fail(e)
      }
    })
  }

  function openLogsModal(title, endpoint) {
    openModal({
      title,
      wide: true,
      body: `<div id="log-modal-body">${logsBox([], L("读取中…", "Loading…"))}</div>`,
      footer: `<button class="btn" data-act="modal-close">${L("关闭", "Close")}</button><button class="btn" data-act="log-modal-refresh" data-endpoint="${esc(endpoint)}">${ic("refresh")} ${L("刷新", "Refresh")}</button>`
    })
    const load = async () => {
      try {
        const r = await api(endpoint, { query: { tail: 600 } })
        const box = $("#log-modal-body")
        if (box) box.innerHTML = logsBox(r.lines, L("还没有输出。", "No output yet."))
      } catch (e) {
        const box = $("#log-modal-body")
        if (box) box.innerHTML = `<div class="notice err">${ic("alert")}<div class="grow">${esc(e.message)}</div></div>`
      }
    }
    load()
    ACTIONS["log-modal-refresh"] = load
  }

  async function loadOverview(force) {
    try {
      const d = await api("/api/overview")
      S.data = d
      if (!S.schema) {
        try {
          S.schema = await api("/api/schema")
        } catch {}
      }
      render()
    } catch (e) {
      if (!S.data) {
        $("#boot").innerHTML = `<div class="notice err">${ic("alert")}<div class="grow">${esc(e.message)}</div></div>`
      } else if (force) fail(e)
    }
  }

  async function loadTunnels(fresh) {
    try {
      S.tunnels = await api("/api/tunnels", { query: fresh ? { fresh: "1" } : {} })
      if (S.view === "tunnels") render()
    } catch (e) {
      S.tunnels = { local: [], external: [], error: e.message }
      if (S.view === "tunnels") render()
    }
  }

  async function loadDetected() {
    try {
      S.detected = await api("/api/ports/detected")
      if (S.view === "ports") render()
    } catch (e) {
      S.detected = []
      if (S.view === "ports") render()
    }
  }

  async function loadPrivate() {
    try {
      const [v, r] = await Promise.all([api("/api/vnets", { query: { live: "1" } }), api("/api/private-routes", { query: { live: "1" } })])
      S.vnets = v.rows || []
      S.privateRoutes = r.rows || []
      if (v.error) toast(v.error, "err", 6000)
      if (r.error) toast(r.error, "err", 6000)
      if (S.view === "private") render()
    } catch (e) {
      fail(e)
    }
  }

  async function loadRecords() {
    const zone = S.zoneId || ((S.zones || [])[0] || {}).id
    if (!zone) return
    try {
      const r = await api("/api/dns", { query: { zone } })
      S.records = r.records
      render()
    } catch (e) {
      fail(e)
    }
  }

  async function loadTunnelConfig(id) {
    const box = $("#tunnel-config-" + id)
    if (box) box.textContent = L("生成中…", "Building…")
    try {
      const r = await api(`/api/tunnels/${id}/config`)
      if (box) box.textContent = r.yaml
    } catch (e) {
      if (box) box.textContent = e.message
    }
  }

  async function refreshTunnelLogs(id) {
    const box = $("#tunnel-logs-" + id)
    try {
      const r = await api(`/api/tunnels/${id}/logs`, { query: { tail: 600 } })
      if (box) box.innerHTML = logsBox(r.lines, L("还没有输出。", "No output yet."))
    } catch (e) {
      if (box) box.innerHTML = `<div class="notice err">${ic("alert")}<div class="grow">${esc(e.message)}</div></div>`
    }
  }

  async function openRemoteConfig(tunnelId, accountId) {
    let config = null
    let error = ""
    try {
      const r = await api(`/api/remote-config/${accountId}/${tunnelId}`)
      config = r.config
    } catch (e) {
      error = e.message
    }
    openModal({
      title: L("Cloudflare 远程配置", "Cloudflare remote config"),
      wide: true,
      body: `${error ? `<div class="notice err">${ic("alert")}<div class="grow">${esc(error)}</div></div>` : ""}
        <div class="hint">${L("远端托管隧道由 Cloudflare 保存配置。下面是当前的 JSON，改完保存即生效。", "A remotely managed tunnel keeps its config on Cloudflare. This is the current JSON; saving applies it.")}</div>
        <textarea class="textarea mono" id="remote-config-value" rows="16" spellcheck="false">${esc(config ? JSON.stringify(config, null, 2) : "")}</textarea>`,
      footer: `<button class="btn" data-act="modal-close">${L("取消", "Cancel")}</button><button class="btn" data-act="remote-config-save" data-account="${esc(accountId)}" data-id="${esc(tunnelId)}">${ic("cloud")} ${L("保存到 Cloudflare", "Save to Cloudflare")}</button>`
    })
  }

  async function refreshTunnelInfo(id) {
    const box = $("#tunnel-info-body")
    try {
      const r = await api(`/api/tunnels/${id}/info`)
      if (!box) return
      const rows = r.connectors || []
      box.innerHTML = rows.length
        ? `<div class="table-scroll"><table class="table"><thead><tr><th>ID</th><th>${L("建立时间", "Created")}</th><th>${L("架构", "Arch")}</th><th>${L("版本", "Version")}</th><th>${L("源 IP", "Origin IP")}</th><th>Edge</th></tr></thead><tbody>${rows
            .map((c) => `<tr><td class="mono">${esc(c.id)}</td><td class="mono muted">${esc(c.createdAt)}</td><td class="mono">${esc(c.architecture)}</td><td class="mono">${esc(c.version)}</td><td class="mono">${esc(c.originIp)}</td><td class="mono muted wrap">${esc(c.edge)}</td></tr>`)
            .join("")}</tbody></table></div>`
        : `<pre class="code">${esc(r.text || L("没有连接器。", "No connectors."))}</pre>`
    } catch (e) {
      if (box) box.innerHTML = `<div class="notice err">${ic("alert")}<div class="grow">${esc(e.message)}</div></div>`
    }
  }

  // ------------------------------------------------------------- events ---
  document.addEventListener("click", async (e) => {
    // A submit button in the sandboxed frame never reaches a submit event.
    const submitBtn = e.target.closest && e.target.closest('form[data-form] button[type="submit"]')
    if (submitBtn) {
      e.preventDefault()
      runForm(submitBtn.closest("form[data-form]"))
      return
    }
    const el = e.target.closest("[data-act]")
    if (el) {
      const act = el.dataset.act
      if (ACTIONS[act]) {
        e.preventDefault()
        try {
          await ACTIONS[act](el)
        } catch (err) {
          fail(err)
        }
        return
      }
      if (act === "open-url") {
        e.preventDefault()
        try {
          await api("/api/open", { method: "POST", body: { url: el.dataset.url } })
        } catch (err) {
          fail(err)
        }
        return
      }
    }
    const nav = e.target.closest("[data-view]")
    if (nav && nav.dataset.view) {
      e.preventDefault()
      go(nav.dataset.view)
      return
    }
    if (e.target.closest(".modal-root") && !e.target.closest(".modal") && !e.target.closest("[data-act]")) closeModal()
  })

  document.addEventListener("change", async (e) => {
    const el = e.target.closest("[data-change]")
    if (!el) return
    if (el.dataset.change === "pick-zone") {
      S.zoneId = el.value
      S.records = null
      render()
    }
  })

  // magpie's page frame is sandbox="allow-scripts" without allow-forms, so the
  // browser cancels every real form submission before a submit event fires.
  // Buttons are therefore handled as clicks (with preventDefault) and Enter is
  // handled by hand; the submit listener below stays for a normal browser.
  function runForm(form) {
    if (!form || form.dataset.busy === "1") return
    const fn = FORMS[form.dataset.form]
    if (!fn) return
    form.dataset.busy = "1"
    Promise.resolve()
      .then(() => fn(form))
      .catch((err) => fail(err))
      .finally(() => {
        delete form.dataset.busy
      })
  }

  document.addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-form]")
    if (!form) return
    e.preventDefault()
    runForm(form)
  })

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
    const t = e.target
    if (!t || t.tagName === "TEXTAREA" || t.tagName === "BUTTON") return
    const form = t.closest && t.closest("form[data-form]")
    if (!form) return
    e.preventDefault()
    runForm(form)
  })

  document.addEventListener("click", (e) => {
    const sel = e.target.closest("[data-select]")
    if (sel) sel.select()
  })

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#modal-root").hidden) closeModal()
  })

  window.addEventListener("hashchange", () => {
    const v = (location.hash || "#overview").slice(1)
    if (v !== S.view) go(v)
  })

  // Keep the page's status fresh without stepping on a form the user is
  // filling in.
  setInterval(() => {
    if (document.hidden || !$("#modal-root").hidden) return
    const a = document.activeElement
    if (a && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return
    if (S.view === "overview" || S.view === "shares") loadOverview(false)
  }, 7000)

  // ------------------------------------------------------------- start ---
  ;(async () => {
    try {
      await loadOverview(true)
      if (!S.view || !VIEWS[S.view]) S.view = "overview"
      if (S.view === "tunnels") loadTunnels()
      if (S.view === "ports") loadDetected()
      if (S.view === "private") loadPrivate()
      render()
      $("#boot").hidden = true
      $("#app").hidden = false
    } catch (e) {
      $("#boot").innerHTML = `<div class="notice err">${ic("alert")}<div class="grow">${esc(e.message)}</div></div>`
    }
  })()
})()
