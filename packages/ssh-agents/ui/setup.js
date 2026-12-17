(() => {
  "use strict"
  const CFG = window.__SSH_AGENTS__ || { token: "", theme: "", lang: "", version: "" }
  const root = document.getElementById("app")

  const FALLBACK_LIGHT = {
    bg: "#f4f4f6",
    card: "#ffffff",
    fg: "#1c1c21",
    "fg-2": "#4b4b53",
    faint: "#6e6e76",
    muted: "#85858d",
    line: "#e3e3e8",
    "line-2": "#ececf0",
    accent: "#4f46e5",
    "accent-soft": "#eeedfd",
    "accent-fg": "#ffffff",
    green: "#189a58",
    "green-soft": "#e4f6ec",
    red: "#d64545",
    "red-soft": "#fbe9e9",
    amber: "#b45309",
    "amber-soft": "#fbf0df",
  }
  const FALLBACK_DARK = {
    bg: "#1a1a1e",
    card: "#232327",
    fg: "#ededf1",
    "fg-2": "#c9c9d2",
    faint: "#8f8f99",
    muted: "#9c9ca6",
    line: "#333339",
    "line-2": "#2c2c32",
    accent: "#a5b4fc",
    "accent-soft": "#2b2c47",
    "accent-fg": "#14142a",
    green: "#6fd99b",
    "green-soft": "#1e3a2b",
    red: "#f28b82",
    "red-soft": "#45272a",
    amber: "#e5b25d",
    "amber-soft": "#352a15",
  }

  const STRINGS = {
    zh: {
      title: "开始使用 SSH Agents",
      subtitle: "连接本机 Magpie 与 SSH 服务器上的 coding agent。完成以下步骤后即可在 Agents 页面选择模型并连接。",
      getStarted: "快速上手",
      progress: "{n} / {m} 已完成",
      stepKey: "申请专用网关密钥",
      stepKeySay: "自动向 Magpie 申请一个独立的具名网关密钥（与局域网主密钥分开，可随时在页面轮换）。",
      stepKeyBusy: "正在申请专用网关密钥…",
      stepKeyDone: "专用网关密钥已就绪",
      stepKeyRetry: "重新申请",
      stepServer: "添加 SSH 服务器",
      stepServerSay: "添加一台服务器并自动探测其中的 coding agent。",
      stepServerDone: "已添加 {n} 台服务器",
      stepGateway: "确认网关地址",
      stepGatewaySay: "确认服务器访问本机 Magpie 网关使用的地址；密钥只会写入你确认的地址。",
      stepGatewayDone: "网关地址已确认",
      stepGatewayManual: "手动填写网关地址",
      stepGatewayPlaceholder: "http://192.168.1.10:3425",
      stepGatewayUse: "使用此地址",
      stepGatewaySave: "保存地址",
      stepGatewayConfirming: "正在保存…",
      noCandidates: "探测未发现可访问的网关地址，可手动填写或重新探测。",
      globalGateway: "已通过插件选项配置网关地址：{url}",
      name: "名称（可选）",
      namePh: "例如 训练服务器",
      host: "SSH 主机",
      hostPh: "主机名、IP，或 ~/.ssh/config 别名",
      user: "用户（可选）",
      port: "端口（可选）",
      identity: "私钥路径（可选）",
      gatewayOptional: "网关地址（可选）",
      addServer: "添加并探测",
      addingServer: "正在添加并探测…",
      addAnother: "添加另一台服务器",
      importSsh: "从 ~/.ssh/config 选择",
      probeOk: "{n} 个 Agent",
      probeBad: "探测失败",
      probeNone: "尚未探测",
      agentsFound: "发现的 Agent",
      finish: "进入 Agents 页面",
      skip: "稍后设置，先进入页面",
      finishing: "正在保存…",
      loading: "正在加载…",
      loadFailed: "加载失败：{msg}",
      saveFailed: "保存失败：{msg}",
      needHost: "请填写 SSH 主机",
      probeRetry: "重新探测",
    },
    en: {
      title: "Getting started with SSH Agents",
      subtitle: "Connect this Magpie to coding agents on your SSH servers. Finish the steps below, then pick models and connect them on the Agents page.",
      getStarted: "Get started",
      progress: "{n} of {m} done",
      stepKey: "Request a dedicated gateway key",
      stepKeySay: "Automatically asks Magpie for a dedicated named gateway key (separate from the LAN master key and revocable from the page).",
      stepKeyBusy: "Requesting the dedicated gateway key…",
      stepKeyDone: "Dedicated gateway key is ready",
      stepKeyRetry: "Try again",
      stepServer: "Add an SSH server",
      stepServerSay: "Add a server and automatically discover the coding agents on it.",
      stepServerDone: "{n} server(s) added",
      stepGateway: "Confirm the gateway address",
      stepGatewaySay: "Confirm the address the server uses to reach this Magpie gateway; the key is only written to the address you confirm.",
      stepGatewayDone: "Gateway address confirmed",
      stepGatewayManual: "Enter a gateway address manually",
      stepGatewayPlaceholder: "http://192.168.1.10:3425",
      stepGatewayUse: "Use this address",
      stepGatewaySave: "Save address",
      stepGatewayConfirming: "Saving…",
      noCandidates: "No reachable gateway address was discovered; enter one manually or probe again.",
      globalGateway: "Gateway address set in plugin options: {url}",
      name: "Name (optional)",
      namePh: "e.g. Training box",
      host: "SSH host",
      hostPh: "Hostname, IP, or ~/.ssh/config alias",
      user: "User (optional)",
      port: "Port (optional)",
      identity: "Identity file (optional)",
      gatewayOptional: "Gateway URL (optional)",
      addServer: "Add and probe",
      addingServer: "Adding and probing…",
      addAnother: "Add another server",
      importSsh: "From ~/.ssh/config",
      probeOk: "{n} agents",
      probeBad: "Probe failed",
      probeNone: "Not probed yet",
      agentsFound: "Agents found",
      finish: "Open Agents page",
      skip: "Set up later, open the page",
      finishing: "Saving…",
      loading: "Loading…",
      loadFailed: "Load failed: {msg}",
      saveFailed: "Save failed: {msg}",
      needHost: "Enter an SSH host",
      probeRetry: "Probe again",
    },
  }
  let text = STRINGS.en

  function detectLang(raw) {
    const l = String(raw || "").toLowerCase().replaceAll("_", "-")
    if (l.startsWith("zh")) return "zh"
    return "en"
  }
  function applyTheme() {
    const theme = CFG.theme === "dark" || CFG.theme === "light"
      ? CFG.theme
      : window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    const pal = theme === "dark" ? FALLBACK_DARK : FALLBACK_LIGHT
    for (const [k, v] of Object.entries(pal)) document.documentElement.style.setProperty(`--magpie-${k}`, v)
    text = STRINGS[detectLang(CFG.lang || navigator.language)] || STRINGS.en
    document.documentElement.lang = text === STRINGS.zh ? "zh-CN" : "en"
    document.title = t("title")
  }
  function t(key, vars) {
    let v = text[key] ?? STRINGS.en[key] ?? key
    if (vars) for (const [k, x] of Object.entries(vars)) v = v.replaceAll(`{${k}}`, String(x))
    return v
  }
  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  }
  function svg(name, size = 14) {
    const paths = {
      key: '<circle cx="5" cy="8" r="2.4"/><path d="M7.4 8H14M11.5 8v2.2M13.2 8v1.6"/>',
      server: '<rect x="2.5" y="2.5" width="11" height="4.2" rx="1.2"/><rect x="2.5" y="9.3" width="11" height="4.2" rx="1.2"/><path d="M5 4.6h.01M5 11.4h.01"/>',
      route: '<path d="M3 8h10M8 3v10"/>',
      check: '<path d="m3.5 8.5 3 3 6-7"/>',
      plus: '<path d="M8 3.5v9M3.5 8h9"/>',
      refresh: '<path d="M13 8a5 5 0 1 1-1.46-3.54M13 2.5V5h-2.5"/>',
    }
    return `<svg class="ui-ic" viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ""}</svg>`
  }
  function relUrl(path) {
    return path.replace(/^\/+/, "")
  }
  async function api(path, { method = "GET", body } = {}) {
    const headers = { "x-magpie-ssh-token": CFG.token, "x-magpie-lang": detectLang(CFG.lang || navigator.language) }
    if (body !== undefined) headers["content-type"] = "application/json"
    const res = await fetch(relUrl(path), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: "no-store" })
    const raw = await res.text()
    let data = null
    try {
      data = JSON.parse(raw)
    } catch {}
    if (!res.ok) throw new Error((data && data.error) || raw.slice(0, 300) || `HTTP ${res.status}`)
    return data
  }
  function mainUrl() {
    const u = new URL("./" + location.search, location.href)
    u.searchParams.delete("reopen")
    return u.href
  }
  function redirectMain() {
    location.replace(mainUrl())
  }

  const state = {
    loading: true,
    error: "",
    status: null,
    sshHosts: [],
    keyBusy: false,
    keyError: "",
    formOpen: true,
    form: { name: "", host: "", user: "", port: "", identityFile: "", gatewayUrl: "" },
    formBusy: false,
    formError: "",
    confirmBusy: "",
    confirmError: "",
    saveBusy: false,
  }

  async function reloadStatus() {
    state.status = await api("api/setup/status")
    state.error = ""
    if (!state.status.key.configured && !state.status.uiState?.setupDone) {
      // keep auto-request only once per page load; retry is explicit after failure
    }
    return state.status
  }

  async function ensureKey() {
    if (state.keyBusy) return
    state.keyBusy = true
    state.keyError = ""
    render()
    try {
      const res = await api("api/gateway-key/ensure", { method: "POST", body: {} })
      if (res.error) state.keyError = res.error
      await reloadStatus()
    } catch (e) {
      state.keyError = e?.message || String(e)
    } finally {
      state.keyBusy = false
      render()
    }
  }

  function probeState(s) {
    if (!s.probe) return { cls: "", text: t("probeNone") }
    if (s.probe.ok === false) return { cls: "bad", text: t("probeBad") }
    const n = (s.probe.agents || []).filter((a) => a.detected).length
    return { cls: "ok", text: t("probeOk", { n }) }
  }
  function detectedAgents(s) {
    if (!s.probe?.ok) return []
    return (s.probe.agents || []).filter((a) => a.detected).map((a) => ({ id: a.id, name: a.name }))
  }
  function gatewayCandidates(s) {
    const groups = s.probe?.gateway?.candidates
    if (!Array.isArray(groups)) return []
    const seen = new Set()
    const out = []
    for (const g of groups) {
      if (!g || !g.url || !g.code || g.code === "000" || seen.has(g.url)) continue
      seen.add(g.url)
      out.push(g)
    }
    out.sort((a, b) => Number(b.magpie === true) - Number(a.magpie === true))
    return out
  }

  function renderStep(n, done, title, say, body = "", cls = "") {
    return `<li class="guide-step${done ? " done" : ""} ${cls}">
      <span class="guide-tick" aria-hidden="true">${done ? svg("check", 12) : n}</span>
      <div class="guide-body">
        <b class="guide-title">${esc(title)}</b>
        ${say ? `<span class="guide-say">${esc(say)}</span>` : ""}
        ${body || ""}
      </div>
    </li>`
  }

  function renderKeyStep(st) {
    const done = !!st.steps?.key
    let body = ""
    if (!done) {
      if (state.keyBusy) {
        body = `<span class="guide-busy"><span class="spin"></span> ${esc(t("stepKeyBusy"))}</span>`
      } else if (state.keyError) {
        body = `<span class="guide-say err">${esc(state.keyError)}</span><div class="guide-acts"><button type="button" class="tool-btn primary" data-action="ensure-key">${svg("refresh")}<span>${esc(t("stepKeyRetry"))}</span></button></div>`
      } else {
        body = `<span class="guide-busy"><span class="spin"></span> ${esc(t("stepKeyBusy"))}</span>`
      }
    } else {
      body = `<div class="guide-acts"><span class="guide-done-note">${svg("check", 12)} ${esc(t("stepKeyDone"))}</span></div>`
    }
    return renderStep(1, done, t("stepKey"), t("stepKeySay"), body)
  }

  function renderServerStep(st) {
    const servers = st.servers || []
    const done = servers.length > 0
    const say = done ? t("stepServerDone", { n: servers.length }) : t("stepServerSay")
    let body = ""
    if (done) {
      body += `<div class="setup-servers">${servers
        .map((s) => {
          const ps = probeState(s)
          const agents = detectedAgents(s)
          const addr = `${s.user ? s.user + "@" : ""}${s.host}${s.port ? ":" + s.port : ""}`
          return `<div class="setup-server-row">
            <span class="setup-server-ic">${svg("server", 15)}</span>
            <div class="setup-server-who">
              <b>${esc(s.name || s.host)}</b>
              <span class="mono">${esc(addr)}</span>
              <span class="server-pill ${ps.cls}"><i class="server-state-dot"></i>${esc(ps.text)}</span>
              ${agents.length ? `<span class="setup-agents">${agents.map((a) => `<span class="setup-agent-chip"><i></i>${esc(a.name)}</span>`).join("")}</span>` : ""}
            </div>
          </div>`
        })
        .join("")}</div>`
    }
    const importable = state.sshHosts.filter((h) => !servers.some((s) => s.host === h.alias))
    const canImport = importable.length > 0
    if (!done || state.formOpen) {
      const f = state.form
      body += `<div id="setup-server-form" class="setup-form" autocomplete="off">
        <div class="setup-form-grid">
          <label class="setup-field"><span>${esc(t("name"))}</span><input data-sf="name" value="${esc(f.name)}" placeholder="${esc(t("namePh"))}"></label>
          <label class="setup-field"><span>${esc(t("host"))}</span><input data-sf="host" value="${esc(f.host)}" placeholder="${esc(t("hostPh"))}" required></label>
          <label class="setup-field"><span>${esc(t("user"))}</span><input data-sf="user" value="${esc(f.user)}" autocomplete="off"></label>
          <label class="setup-field short"><span>${esc(t("port"))}</span><input data-sf="port" value="${esc(f.port)}" inputmode="numeric" placeholder="22"></label>
          <label class="setup-field"><span>${esc(t("identity"))}</span><input data-sf="identityFile" value="${esc(f.identityFile)}" placeholder="~/.ssh/id_ed25519"></label>
          <label class="setup-field"><span>${esc(t("gatewayOptional"))}</span><input data-sf="gatewayUrl" value="${esc(f.gatewayUrl)}" placeholder="${esc(t("stepGatewayPlaceholder"))}"></label>
        </div>
        ${canImport ? `<div class="setup-import"><span class="setup-import-label">${esc(t("importSsh"))}</span><div class="guide-agents">${importable
          .map((h) => `<button type="button" class="guide-agent" data-import-host="${esc(h.alias)}" title="${esc(`${h.user ? h.user + "@" : ""}${h.hostname}${h.port ? ":" + h.port : ""}`)}"><span class="dot"></span><span>${esc(h.alias)}</span></button>`)
          .join("")}</div></div>` : ""}
        ${state.formError ? `<div class="setup-error">${esc(state.formError)}</div>` : ""}
        <div class="guide-acts"><button type="button" class="tool-btn primary" data-action="add-server" ${state.formBusy ? "disabled" : ""}>${state.formBusy ? `<span class="spin"></span><span>${esc(t("addingServer"))}</span>` : `${svg("plus")}<span>${esc(t("addServer"))}</span>`}</button></div>
      </div>`
    }
    if (done && !state.formOpen) {
      body += `<div class="guide-acts"><button type="button" class="tool-btn" data-action="toggle-add-server">${svg("plus")}<span>${esc(t("addAnother"))}</span></button></div>`
    }
    return renderStep(2, done, t("stepServer"), say, body)
  }

  function renderGatewayStep(st) {
    const done = !!st.steps?.gateway
    const servers = (st.servers || []).filter((s) => !s.gatewayUrl)
    const globalUrl = st.gateway?.globalUrl || ""
    let body = ""
    if (done) {
      const urls = []
      if (globalUrl) urls.push(t("globalGateway", { url: globalUrl }))
      for (const s of st.servers || []) if (s.gatewayUrl) urls.push(`${s.name || s.host}: ${s.gatewayUrl}`)
      body = `<div class="guide-done-note">${svg("check", 12)} ${esc(urls.join(" · ") || t("stepGatewayDone"))}</div>`
    } else if (servers.length) {
      body = servers
        .map((s) => {
          const candidates = gatewayCandidates(s)
          const candHtml = candidates.length
            ? candidates
                .map(
                  (g) => `<button type="button" class="guide-agent" data-action="confirm-gateway" data-server-id="${esc(s.id)}" data-url="${esc(g.url)}" ${state.confirmBusy ? "disabled" : ""}><span class="dot${g.magpie === true ? " ok" : ""}"></span><span>${esc(g.url)}</span></button>`
                )
                .join("")
            : `<span class="guide-say">${esc(t("noCandidates"))}</span>`
          return `<div class="setup-gw-server">
            <div class="setup-gw-head"><b>${esc(s.name || s.host)}</b>${s.probe ? `<button type="button" class="tool-btn small" data-action="setup-probe" data-id="${esc(s.id)}" ${state.confirmBusy ? "disabled" : ""}>${svg("refresh", 12)}<span>${esc(t("probeRetry"))}</span></button>` : ""}</div>
            <div class="setup-gw-cands"><span class="setup-import-label">${esc(t("stepGatewayUse"))}</span><div class="guide-agents">${candHtml}</div></div>
            <div class="setup-gw-manual">
              <input type="text" placeholder="${esc(t("stepGatewayPlaceholder"))}" value="${esc(s.gatewayUrl || "")}" data-gw-input="${esc(s.id)}" aria-label="${esc(t("stepGatewayManual"))}">
              <button type="button" class="tool-btn" data-action="confirm-gateway-manual" data-server-id="${esc(s.id)}" ${state.confirmBusy ? "disabled" : ""}>${esc(t("stepGatewaySave"))}</button>
            </div>
          </div>`
        })
        .join("")
      if (state.confirmError) body += `<div class="setup-error">${esc(state.confirmError)}</div>`
    }
    return renderStep(3, done, t("stepGateway"), done ? "" : t("stepGatewaySay"), body)
  }

  function render() {
    if (state.loading) {
      root.innerHTML = `<div class="setup-shell"><div class="setup-main"><div class="setup-loading"><span class="spin"></span> ${esc(t("loading"))}</div></div></div>`
      return
    }
    if (state.error) {
      root.innerHTML = `<div class="setup-shell"><div class="setup-main"><div class="setup-card"><div class="setup-error">${esc(t("loadFailed", { msg: state.error }))}</div><div class="guide-acts"><button type="button" class="tool-btn primary" data-action="reload">${esc(t("stepKeyRetry"))}</button></div></div></div></div>`
      return
    }
    const st = state.status
    const steps = st?.steps || {}
    const doneCount = [steps.key, steps.server, steps.gateway].filter(Boolean).length
    const complete = !!st?.complete
    root.innerHTML = `<div class="setup-shell">
      <div class="setup-main">
        <header class="setup-hero">
          <span class="setup-logo" aria-hidden="true">${svg("key", 18)}</span>
          <div>
            <h1>${esc(t("title"))}</h1>
            <p>${esc(t("subtitle"))}</p>
          </div>
        </header>
        <section class="guide setup-guide" aria-label="${esc(t("getStarted"))}">
          <div class="guide-head">
            <b class="guide-h">${esc(t("getStarted"))}</b>
            <span class="guide-n">${esc(t("progress", { n: doneCount, m: 3 }))}</span>
          </div>
          <ol class="guide-steps">
            ${renderKeyStep(st)}
            ${renderServerStep(st)}
            ${renderGatewayStep(st)}
          </ol>
        </section>
        <footer class="setup-foot">
          ${complete
            ? `<button type="button" class="tool-btn primary setup-go" data-action="finish" ${state.saveBusy ? "disabled" : ""}>${state.saveBusy ? `<span class="spin"></span><span>${esc(t("finishing"))}</span>` : `<span>${esc(t("finish"))}</span>`}</button>`
            : `<button type="button" class="tool-btn" data-action="skip" ${state.saveBusy ? "disabled" : ""}>${esc(t("skip"))}</button>`}
        </footer>
      </div>
    </div>`
  }

  async function addServer() {
    if (state.formBusy) return
    const formEl = document.getElementById("setup-server-form")
    if (formEl) {
      for (const input of formEl.querySelectorAll("[data-sf]")) state.form[input.dataset.sf] = input.value
    }
    const f = { ...state.form }
    if (!String(f.host || "").trim()) {
      state.formError = t("needHost")
      render()
      return
    }
    state.formBusy = true
    state.formError = ""
    render()
    try {
      const st = state.status
      const oldIds = new Set((st.servers || []).map((s) => s.id))
      const payload = (st.servers || []).map((s) => ({
        id: s.id,
        name: s.name,
        host: s.host,
        user: s.user,
        port: s.port,
        identityFile: s.identityFile,
        gatewayUrl: s.gatewayUrl,
        createdAt: s.createdAt,
      }))
      payload.push({ ...f, id: "" })
      const saved = await api("api/servers", { method: "POST", body: { servers: payload } })
      const servers = saved.servers || []
      const added = servers.find((s) => !oldIds.has(s.id)) || servers[servers.length - 1]
      if (added?.id) {
        try {
          await api("api/probe", { method: "POST", body: { serverId: added.id } })
        } catch {}
      }
      state.form = { name: "", host: "", user: "", port: "", identityFile: "", gatewayUrl: "" }
      state.formOpen = false
      await reloadStatus()
    } catch (e) {
      state.formError = t("saveFailed", { msg: e?.message || String(e) })
    } finally {
      state.formBusy = false
      render()
    }
  }

  async function confirmGateway(serverId, gatewayUrl) {
    if (state.confirmBusy) return
    state.confirmBusy = serverId
    state.confirmError = ""
    render()
    try {
      await api("api/servers/gateway", { method: "POST", body: { serverId, gatewayUrl } })
      await reloadStatus()
    } catch (e) {
      state.confirmError = t("saveFailed", { msg: e?.message || String(e) })
    } finally {
      state.confirmBusy = ""
      render()
    }
  }

  async function finish(done) {
    if (state.saveBusy) return
    state.saveBusy = true
    render()
    try {
      await api("api/ui-state", {
        method: "POST",
        body: done ? { setupDone: true, setupDismissed: false } : { setupDismissed: true },
      })
      redirectMain()
    } catch (e) {
      state.saveBusy = false
      state.error = e?.message || String(e)
      render()
    }
  }

  document.addEventListener("click", async (e) => {
    const importBtn = e.target.closest("[data-import-host]")
    if (importBtn) {
      const alias = importBtn.dataset.importHost
      state.form.host = alias
      if (!state.form.name) state.form.name = alias
      state.formError = ""
      render()
      return
    }
    const el = e.target.closest("[data-action]")
    if (!el) return
    const action = el.dataset.action
    if (action === "reload") return init()
    if (action === "add-server") return addServer()
    if (action === "ensure-key") return ensureKey()
    if (action === "toggle-add-server") {
      state.formOpen = !state.formOpen
      state.formError = ""
      render()
      return
    }
    if (action === "confirm-gateway") return confirmGateway(el.dataset.serverId, el.dataset.url)
    if (action === "confirm-gateway-manual") {
      const input = document.querySelector(`[data-gw-input="${CSS.escape(el.dataset.serverId)}"]`)
      const url = String(input?.value || "").trim()
      if (!url) {
        state.confirmError = t("saveFailed", { msg: t("stepGatewayPlaceholder") })
        render()
        return
      }
      return confirmGateway(el.dataset.serverId, url)
    }
    if (action === "setup-probe") {
      if (state.confirmBusy) return
      state.confirmBusy = el.dataset.id
      state.confirmError = ""
      render()
      try {
        await api("api/probe", { method: "POST", body: { serverId: el.dataset.id } })
        await reloadStatus()
      } catch (err) {
        state.confirmError = t("saveFailed", { msg: err?.message || String(err) })
      } finally {
        state.confirmBusy = ""
        render()
      }
      return
    }
    if (action === "finish") return finish(true)
    if (action === "skip") return finish(false)
  })

  document.addEventListener("input", (e) => {
    const key = e.target?.dataset?.sf
    if (key) state.form[key] = e.target.value
  })

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return
    if (e.target?.dataset?.sf) {
      e.preventDefault()
      addServer()
    }
  })

  async function init() {
    applyTheme()
    state.loading = true
    state.error = ""
    render()
    try {
      const [status, hosts] = await Promise.all([
        api("api/setup/status"),
        api("api/ssh-hosts").catch(() => ({ hosts: [] })),
      ])
      state.status = status
      state.sshHosts = Array.isArray(hosts?.hosts) ? hosts.hosts : []
      state.loading = false
      const reopen = new URLSearchParams(location.search).get("reopen") === "1"
      if (!reopen && (status?.uiState?.setupDone || status?.uiState?.setupDismissed)) {
        redirectMain()
        return
      }
      if (status?.servers?.length) state.formOpen = false
      render()
      if (!status?.key?.configured && !status?.steps?.key) ensureKey()
    } catch (e) {
      state.loading = false
      state.error = e?.message || String(e)
      render()
    }
  }

  init()
})()
