(() => {
  "use strict"

  const CFG = window.__SSH_AGENTS__ || { token: "", theme: "", lang: "", version: "" }
  const root = document.getElementById("app")

  // ── i18n ──────────────────────────────────────────────────────────────

  const STRINGS = {
    zh: {
      title: "SSH 远端 Agent",
      subtitle: "自动发现 SSH 服务器上的 coding agent，并像 WSL 一样显示在 Magpie 的 Agents 页面",
      gateway: "网关",
      lanOn: "局域网已开启",
      lanOff: "局域网未开启",
      keyReady: "密钥可用",
      keyMissing: "缺少密钥",
      loading: "正在加载…",
      loadFailed: "加载失败：{msg}",
      retry: "重试",
      servers: "服务器",
      add: "添加",
      refreshAll: "重新发现",
      refreshingAll: "发现中…",
      emptyServers: "还没有服务器。从 ~/.ssh/config 导入，或手动添加。",
      importSsh: "从 ~/.ssh/config 导入",
      allAdded: "~/.ssh/config 中的主机都已添加",
      noSshConfig: "没有可导入的 ~/.ssh/config 主机",
      emptyTitle: "选择一个 SSH 服务器",
      emptyText: "添加或选择服务器后，插件会自动探测其中的 agent，并把它们作为独立 agent 显示在 Magpie 的 Agents 页面。",
      addFirst: "添加服务器",
      probe: "探测",
      probing: "探测中…",
      edit: "编辑",
      remove: "删除",
      confirmDelete: "确认删除？",
      agentsFound: "发现的 Agent",
      agentsCount: "{n} 个",
      exposedCard: "已显示在 Magpie → Agents 页面",
      exposedHint: "未在 Magpie 中选择模型前不会改动服务器配置",
      noAgents: "服务器上没有发现受支持的 agent（Claude Code、Codex、OpenCode、Grok Build、DeepSeek Harness）。",
      notProbed: "尚未探测这台服务器。",
      probeFailed: "无法探测服务器",
      probeHints: "请检查：",
      hintSsh: "在终端里执行 ssh {host} 能免密登录；",
      hintKnown: "首次连接需要先在终端 ssh 一次确认主机指纹；",
      hintTools: "服务器上有 sh 与 base64（常见 Linux / macOS 自带）。",
      gatewayOk: "服务器可访问本机 Magpie 网关：{url}",
      gatewayNone: "服务器无法访问本机 Magpie 网关（已尝试：{tried}）。",
      gatewayHint: "请确认 Magpie 已开启局域网共享并允许此服务器 IP，或在服务器设置里填写可达的网关地址。",
      gatewayNoCurl: "服务器缺少 curl，无法验证网关连通性。",
      metaUser: "用户",
      metaHost: "主机",
      metaOs: "系统",
      metaHome: "HOME",
      metaTime: "探测于",
      statusConnected: "已连接",
      statusConnecting: "同步中…",
      statusExposed: "已显示",
      statusError: "同步失败",
      statusGone: "未显示",
      statusUnbound: "等待在 Agents 页面选择模型",
      exposedNote: "在 Magpie 的 Agents 页面选择模型后自动同步到服务器；断开则恢复原配置。",
      agentsPageHint: "在 Magpie 的 Agents 页面选择模型才会写入服务器；未选择时不修改任何配置。",
      addServerTitle: "添加 SSH 服务器",
      editServerTitle: "编辑服务器",
      fieldName: "名称（可选）",
      fieldNamePh: "例如：GPU 服务器",
      fieldHost: "SSH 主机",
      fieldHostHint: "支持 ~/.ssh/config 里的别名，或 IP / 主机名 / user@host。",
      fieldUser: "用户（可选）",
      fieldUserPh: "留空则使用默认值",
      fieldPort: "端口（可选）",
      fieldIdentity: "私钥文件（可选）",
      fieldIdentityHint: "一般不需要填；~/.ssh/config 和 ssh-agent 会自动处理。",
      fieldGatewayUrl: "网关地址（可选）",
      fieldGatewayHint: "填服务器能访问到的本机 Magpie 地址；留空自动探测。",
      cancel: "取消",
      save: "保存",
      saving: "保存中…",
      needHost: "请填写 SSH 主机",
      savedServer: "已保存服务器",
      serverRemoved: "已删除服务器",
      activity: "操作日志",
      emptyLog: "暂无日志",
      probeAdded: "已添加 {name}，正在探测…",
      rescanDone: "已重新发现所有服务器",
    },
    en: {
      title: "SSH Agents",
      subtitle: "Discover coding agents on SSH servers and show them on Magpie's Agents page, like WSL",
      gateway: "Gateway",
      lanOn: "LAN on",
      lanOff: "LAN off",
      keyReady: "key ready",
      keyMissing: "no key",
      loading: "Loading…",
      loadFailed: "Failed to load: {msg}",
      retry: "Retry",
      servers: "Servers",
      add: "Add",
      refreshAll: "Rediscover",
      refreshingAll: "Discovering…",
      emptyServers: "No servers yet. Import from ~/.ssh/config or add one.",
      importSsh: "Import from ~/.ssh/config",
      allAdded: "Every host in ~/.ssh/config is already added",
      noSshConfig: "No ~/.ssh/config hosts to import",
      emptyTitle: "Pick an SSH server",
      emptyText: "Add or select a server; the plugin probes it automatically and shows its agents on Magpie's Agents page as independent agents.",
      addFirst: "Add a server",
      probe: "Probe",
      probing: "Probing…",
      edit: "Edit",
      remove: "Remove",
      confirmDelete: "Click again to delete?",
      agentsFound: "Agents found",
      agentsCount: "{n} found",
      exposedCard: "Shown on Magpie → Agents page",
      exposedHint: "Server configs are untouched until you pick a model in Magpie",
      noAgents: "No supported agents were found on this server (Claude Code, Codex, OpenCode, Grok Build, DeepSeek Harness).",
      notProbed: "This server has not been probed yet.",
      probeFailed: "Could not probe the server",
      probeHints: "Check that:",
      hintSsh: "`ssh {host}` works without a password in a terminal;",
      hintKnown: "run ssh once in a terminal to confirm the host key;",
      hintTools: "the server has sh and base64 (standard on Linux and macOS).",
      gatewayOk: "The server can reach this Magpie gateway: {url}",
      gatewayNone: "The server cannot reach this Magpie gateway (tried: {tried}).",
      gatewayHint: "Turn on LAN sharing and allow this server's IP, or set the gateway address in the server's settings.",
      gatewayNoCurl: "The server has no curl, so gateway reachability was not checked.",
      metaUser: "user",
      metaHost: "host",
      metaOs: "os",
      metaHome: "HOME",
      metaTime: "probed",
      statusConnected: "Connected",
      statusConnecting: "Syncing…",
      statusExposed: "Shown",
      statusError: "Sync failed",
      statusGone: "Not shown",
      statusUnbound: "Pick a model on the Agents page",
      exposedNote: "Pick a model on Magpie's Agents page and it syncs to the server; disconnecting restores the original config.",
      agentsPageHint: "Nothing on the server changes until you pick a model on Magpie's Agents page.",
      addServerTitle: "Add SSH server",
      editServerTitle: "Edit server",
      fieldName: "Name (optional)",
      fieldNamePh: "e.g. Training box",
      fieldHost: "SSH host",
      fieldHostHint: "A ~/.ssh/config alias, or an IP / hostname / user@host.",
      fieldUser: "User (optional)",
      fieldUserPh: "Empty for default",
      fieldPort: "Port (optional)",
      fieldIdentity: "Identity file (optional)",
      fieldIdentityHint: "Usually empty; ~/.ssh/config and ssh-agent handle it.",
      fieldGatewayUrl: "Gateway URL (optional)",
      fieldGatewayHint: "An address the server can reach this Magpie at; empty to detect.",
      cancel: "Cancel",
      save: "Save",
      saving: "Saving…",
      needHost: "Enter an SSH host",
      savedServer: "Server saved",
      serverRemoved: "Server removed",
      activity: "Activity",
      emptyLog: "Nothing logged yet",
      probeAdded: "Added {name}, probing…",
      rescanDone: "Rediscovered all servers",
    },
  }

  function detectLang(raw) {
    const l = String(raw || "").toLowerCase().replaceAll("_", "-")
    if (l.startsWith("zh")) return "zh"
    if (l) return "en"
    return (navigator.language || "en").toLowerCase().startsWith("zh") ? "zh" : "en"
  }

  const state = {
    lang: detectLang(CFG.lang),
    theme: CFG.theme || "",
    ready: false,
    error: "",
    gateway: null,
    servers: [],
    sshHosts: [],
    exposed: [],
    selectedId: "",
    busy: {},
    modal: null,
    armed: { key: "", timer: 0 },
    activity: [],
    overviewJson: "",
    polling: false,
    toastSeq: 0,
    toasts: [],
  }

  function t(key, vars) {
    const dict = STRINGS[state.lang] || STRINGS.en
    let s = dict[key] ?? STRINGS.en[key] ?? key
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v))
    return s
  }

  const toastEl = document.createElement("div")
  toastEl.className = "toasts"
  document.body.appendChild(toastEl)

  // ── theme: follow Magpie's window through the vendored page bridge ─────

  const FALLBACK_LIGHT = {
    bg: "#f4f4f6",
    card: "#ffffff",
    fg: "#1c1c21",
    muted: "#85858d",
    line: "#e3e3e8",
    accent: "#4f46e5",
    "accent-soft": "#eeedfd",
    "accent-fg": "#ffffff",
    green: "#189a58",
    "green-soft": "#e4f6ec",
    red: "#d64545",
    "red-soft": "#fbe9e9",
    amber: "#b45309",
    "amber-soft": "#fbf0df",
    font: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif',
    code: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  }
  const FALLBACK_DARK = {
    bg: "#1a1a1e",
    card: "#232327",
    fg: "#ededf1",
    muted: "#9c9ca6",
    line: "#333339",
    accent: "#a5b4fc",
    "accent-soft": "#2b2c47",
    "accent-fg": "#14142a",
    green: "#6fd99b",
    "green-soft": "#1e3a2b",
    red: "#f28b82",
    "red-soft": "#45272a",
    amber: "#e5b25d",
    "amber-soft": "#352a15",
    font: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif',
    code: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  }

  function applyTheme(theme) {
    const fromBridge = theme && typeof theme.dark === "boolean"
    const dark = fromBridge
      ? theme.dark
      : state.theme === "dark" || (!state.theme && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches)
    document.documentElement.dataset.theme = dark ? "dark" : "light"
    document.documentElement.style.colorScheme = dark ? "dark" : "light"
    if (!fromBridge) {
      const pal = dark ? FALLBACK_DARK : FALLBACK_LIGHT
      for (const [k, v] of Object.entries(pal)) document.documentElement.style.setProperty(`--magpie-${k}`, v)
    }
    const rawLang = fromBridge && theme.lang ? theme.lang : state.lang
    const l = detectLang(rawLang)
    document.documentElement.lang = l === "zh" ? "zh-CN" : "en"
    document.title = t("title")
    if (l !== state.lang) {
      state.lang = l
      if (state.ready) render()
    } else if (state.ready) {
      render()
    }
  }

  function loadBridge() {
    if (window.magpie) return Promise.resolve(true)
    return new Promise((resolve) => {
      const s = document.createElement("script")
      s.src = "./bridge.js"
      s.onload = () => resolve(!!window.magpie)
      s.onerror = () => resolve(false)
      document.head.appendChild(s)
    })
  }

  async function initTheme() {
    if (window.parent !== window && (await loadBridge())) {
      try {
        const theme = await Promise.race([window.magpie.ready, new Promise((r) => setTimeout(() => r(null), 1500))])
        if (theme) applyTheme(theme)
        else applyTheme(null)
        window.magpie.onTheme?.((th) => applyTheme(th))
        return
      } catch {}
    }
    applyTheme(null)
  }

  // ── helpers ───────────────────────────────────────────────────────────

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  }

  async function api(path, { method = "GET", body } = {}) {
    const headers = { "x-magpie-ssh-token": CFG.token }
    if (body !== undefined) headers["content-type"] = "application/json"
    let res
    try {
      res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: "no-store" })
    } catch (e) {
      throw new Error(t("loadFailed", { msg: e?.message || e }))
    }
    const text = await res.text()
    let data = null
    try {
      data = JSON.parse(text)
    } catch {}
    if (res.status === 401) {
      const u = new URL(location.href)
      if (!u.searchParams.has("_r")) {
        u.searchParams.set("_r", "1")
        location.replace(u.href)
        return new Promise(() => {})
      }
      throw new Error(state.lang === "zh" ? "会话令牌失效，请关闭并重新打开此页面" : "Session expired; reopen this page")
    }
    if (!res.ok) throw new Error((data && data.error) || text.slice(0, 300) || `HTTP ${res.status}`)
    return data
  }

  function fmtTime(iso) {
    if (!iso) return ""
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ""
    const p = (n) => String(n).padStart(2, "0")
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }

  function fmtTimeShort(iso) {
    if (!iso) return ""
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ""
    const p = (n) => String(n).padStart(2, "0")
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }

  function addActivity(text, level = "info", rerender = true) {
    state.activity.unshift({ t: new Date().toISOString(), level, text })
    if (state.activity.length > 80) state.activity.length = 80
    if (rerender) render()
  }

  function renderToasts() {
    toastEl.innerHTML = state.toasts.map((x) => `<div class="toast ${esc(x.kind)}">${esc(x.text)}</div>`).join("")
  }

  function toast(kind, text) {
    const id = ++state.toastSeq
    state.toasts.push({ id, kind, text })
    renderToasts()
    setTimeout(() => {
      state.toasts = state.toasts.filter((x) => x.id !== id)
      renderToasts()
    }, kind === "err" ? 6500 : 3600)
  }

  function armAction(key, fn) {
    if (state.armed.key === key) {
      state.armed.key = ""
      clearTimeout(state.armed.timer)
      fn()
      return
    }
    state.armed.key = key
    clearTimeout(state.armed.timer)
    state.armed.timer = setTimeout(() => {
      if (state.armed.key === key) {
        state.armed.key = ""
        render()
      }
    }, 3200)
    render()
  }

  // ── data operations ───────────────────────────────────────────────────

  async function runProbe(id) {
    const bkey = `probe:${id}`
    if (state.busy[bkey]) return
    state.busy[bkey] = true
    render()
    let ok = false
    let errText = ""
    try {
      const res = await api("api/probe", { method: "POST", body: { serverId: id } })
      const server = state.servers.find((s) => s.id === id)
      if (server) server.probe = res.probe || { ok: false, error: res.error || "probe failed", agents: [] }
      if (res.exposed) state.exposed = res.exposed
      ok = !!res.ok
      errText = res.error || ""
      if (ok) {
        const names = (res.probe?.agents || []).filter((a) => a.detected).map((a) => a.name)
        addActivity(`探测 ${server?.name || id}：${names.length ? names.join("、") : "未发现 agent"}`, "info", false)
      } else {
        addActivity(`探测 ${server?.name || id} 失败：${errText}`, "error", false)
      }
    } catch (e) {
      const server = state.servers.find((s) => s.id === id)
      if (server) server.probe = { ok: false, error: e.message, agents: [] }
      errText = e.message
      addActivity(`探测失败：${e.message}`, "error", false)
    } finally {
      delete state.busy[bkey]
      render()
    }
    return ok
  }

  async function rescanAll() {
    if (state.busy.rescan) return
    state.busy.rescan = true
    render()
    try {
      const res = await api("api/rescan", { method: "POST", body: {} })
      if (res.servers) state.servers = res.servers
      if (res.exposed) state.exposed = res.exposed
      addActivity(`重新发现 ${state.servers.length} 台服务器`, "info", false)
      toast("ok", t("rescanDone"))
    } catch (e) {
      addActivity(`重新发现失败：${e.message}`, "error", false)
      toast("err", e.message)
    } finally {
      delete state.busy.rescan
      render()
    }
  }

  async function saveServers(next) {
    const payload = next.map((s) => ({
      id: s.id,
      name: s.name,
      host: s.host,
      user: s.user,
      port: s.port,
      identityFile: s.identityFile,
      gatewayUrl: s.gatewayUrl,
      createdAt: s.createdAt,
    }))
    const probes = new Map(state.servers.map((s) => [s.id, s.probe]))
    const res = await api("api/servers", { method: "POST", body: { servers: payload } })
    state.servers = (res.servers || []).map((s) => ({ ...s, probe: probes.get(s.id) ?? s.probe ?? null }))
    if (res.exposed) state.exposed = res.exposed
    return state.servers
  }

  // ── modal ─────────────────────────────────────────────────────────────

  function openModal(mode, id) {
    const server = id ? state.servers.find((s) => s.id === id) : null
    state.modal = {
      mode,
      id: id || "",
      values: {
        name: server?.name || "",
        host: server?.host || "",
        user: server?.user || "",
        port: server?.port ?? "",
        identityFile: server?.identityFile || "",
        gatewayUrl: server?.gatewayUrl || "",
      },
    }
    render()
  }

  function closeModal() {
    state.modal = null
    render()
  }

  async function submitModal() {
    const m = state.modal
    if (!m) return
    const val = (id) => (document.getElementById(id)?.value ?? "").trim()
    const fields = {
      name: val("m-name"),
      host: val("m-host"),
      user: val("m-user"),
      port: val("m-port"),
      identityFile: val("m-identity"),
      gatewayUrl: val("m-gateway"),
    }
    if (!fields.host) {
      toast("err", t("needHost"))
      return
    }
    const saveBtn = document.getElementById("m-save")
    if (saveBtn?.disabled) return
    if (saveBtn) {
      saveBtn.disabled = true
      saveBtn.textContent = t("saving")
    }
    let newId = m.id
    let isAdd = m.mode === "add"
    try {
      const oldIds = new Set(state.servers.map((s) => s.id))
      const next = isAdd ? [...state.servers, { ...fields, id: "" }] : state.servers.map((s) => (s.id === m.id ? { ...s, ...fields } : s))
      const saved = await saveServers(next)
      if (isAdd) {
        const added = saved.find((s) => !oldIds.has(s.id))
        newId = added?.id || saved[saved.length - 1]?.id || ""
      }
      state.modal = null
      if (newId) state.selectedId = newId
      addActivity(`${isAdd ? "添加" : "更新"}服务器 ${fields.name || fields.host}`, "info", false)
      toast("ok", t("savedServer"))
      render()
      if (newId) runProbe(newId)
    } catch (e) {
      toast("err", e.message)
      if (saveBtn) {
        saveBtn.disabled = false
        saveBtn.textContent = t("save")
      }
    }
  }

  async function deleteServer(id) {
    const server = state.servers.find((s) => s.id === id)
    try {
      const saved = await saveServers(state.servers.filter((s) => s.id !== id))
      if (state.selectedId === id) state.selectedId = saved[0]?.id || ""
      addActivity(`删除服务器 ${server?.name || id}`, "info", false)
      toast("ok", t("serverRemoved"))
      render()
    } catch (e) {
      toast("err", e.message)
    }
  }

  async function addFromSshConfig(alias) {
    const h = state.sshHosts.find((x) => x.alias === alias)
    if (!h) return
    if (state.servers.some((s) => s.host === alias)) return
    try {
      const saved = await saveServers([...state.servers, { name: h.alias, host: h.alias, user: "", port: "", identityFile: "", gatewayUrl: "", id: "" }])
      const added = saved[saved.length - 1]
      state.selectedId = added?.id || state.selectedId
      addActivity(`从 ~/.ssh/config 添加 ${h.alias}`, "info", false)
      toast("ok", t("probeAdded", { name: h.alias }))
      render()
      if (added) runProbe(added.id)
    } catch (e) {
      toast("err", e.message)
    }
  }

  async function refreshOverview() {
    if (!state.ready || state.polling) return
    state.polling = true
    try {
      const res = await api("api/overview")
      if (res && Array.isArray(res.servers)) {
        const next = { servers: res.servers, exposed: res.exposed || [] }
        const s = JSON.stringify(next)
        if (s !== state.overviewJson) {
          state.servers = res.servers
          state.exposed = res.exposed || []
          state.overviewJson = s
          if (!state.modal && Object.keys(state.busy).length === 0) render()
        }
      }
    } catch {} finally {
      state.polling = false
    }
  }

  let pollTimer = 0
  function startPolling() {
    if (pollTimer) return
    pollTimer = setInterval(refreshOverview, 2000)
  }

  // ── rendering ─────────────────────────────────────────────────────────

  const MONO_ICONS = { opencode: true, grok: true }
  function iconHtml(kind, cls = "") {
    if (MONO_ICONS[kind]) {
      return `<span class="agent-icon mask ${cls}" style="--icon:url('./icons/${esc(kind)}.svg')" aria-hidden="true"></span>`
    }
    return `<img class="agent-icon ${cls}" src="./icons/${esc(kind)}.svg" alt="" draggable="false">`
  }

  function exposedFor(serverId, kind) {
    return state.exposed.find((e) => e.serverId === serverId && e.kind === kind) || null
  }

  function renderSidebar() {
    const servers = state.servers
    const items = servers
      .map((s) => {
        const status = !s.probe ? "new" : s.probe.ok === false ? "err" : "ok"
        const active = s.id === state.selectedId
        const addr = `${s.user ? s.user + "@" : ""}${s.host}${s.port ? ":" + s.port : ""}`
        const armedDel = state.armed.key === `del:${s.id}`
        const detected = s.probe?.ok ? (s.probe.agents || []).filter((a) => a.detected).length : 0
        return `<div class="server-item ${active ? "active" : ""}" data-action="select-server" data-id="${esc(s.id)}">
          <span class="status-dot ${status}"></span>
          <span class="server-text">
            <span class="server-name">${esc(s.name)}</span>
            <span class="server-host">${esc(addr)}${s.probe?.ok ? ` · ${t("agentsCount", { n: detected })}` : ""}</span>
          </span>
          <span class="server-actions">
            <button type="button" class="icon-btn" data-action="edit-server" data-id="${esc(s.id)}" title="${esc(t("edit"))}">✎</button>
            <button type="button" class="icon-btn danger ${armedDel ? "danger-armed" : ""}" data-action="delete-server" data-id="${esc(s.id)}" title="${esc(armedDel ? t("confirmDelete") : t("remove"))}">${armedDel ? "!" : "✕"}</button>
          </span>
        </div>`
      })
      .join("")

    const existingHosts = new Set(state.servers.map((s) => s.host))
    const importable = state.sshHosts.filter((h) => !existingHosts.has(h.alias))
    const importRows = importable
      .map((h) => {
        const where = `${h.user ? h.user + "@" : ""}${h.hostname}${h.port ? ":" + h.port : ""}`
        return `<div class="sshcfg-row">
          <span class="alias">${esc(h.alias)}</span>
          <span class="where">${esc(where)}</span>
          <button type="button" class="btn tiny" data-action="import-host" data-alias="${esc(h.alias)}">＋</button>
        </div>`
      })
      .join("")
    const sshCfg = state.sshHosts.length
      ? `<details class="sshcfg">
          <summary>${esc(t("importSsh"))} (${state.sshHosts.length})</summary>
          <div class="sshcfg-list">${importable.length ? importRows : `<div class="empty-side">${esc(t("allAdded"))}</div>`}</div>
        </details>`
      : `<div class="empty-side">${esc(t("noSshConfig"))}</div>`

    return `<div class="side-head">
        <h2>${esc(t("servers"))}</h2>
        <div class="side-actions">
          <button type="button" class="btn small" data-action="rescan" ${state.busy.rescan ? "disabled" : ""}>${state.busy.rescan ? `<span class="spin"></span>` : "↻"} ${esc(t("refreshAll"))}</button>
          <button type="button" class="btn small primary" data-action="add-server">＋ ${esc(t("add"))}</button>
        </div>
      </div>
      <div class="server-list">${items || `<div class="empty-side">${esc(t("emptyServers"))}</div>`}</div>
      ${sshCfg}`
  }

  function renderAgentRow(server, agent) {
    const ex = exposedFor(server.id, agent.id)
    let pill = { cls: "", text: t("statusGone") }
    let sub = ""
    if (ex) {
      if (ex.current?.connected) {
        pill = { cls: "ok", text: t("statusConnected") }
        sub = ex.current.model || ""
      } else if (ex.error) {
        pill = { cls: "err", text: t("statusError") }
        sub = ex.error
      } else if (ex.syncing || ex.desired?.connected) {
        pill = { cls: "accent", text: t("statusConnecting") }
        sub = ex.desired?.model || ""
      } else {
        pill = { cls: "accent", text: t("statusExposed") }
        sub = `${ex.id} · ${t("statusUnbound")}`
      }
    }
    const bin = agent.bin || agent.configPath || ""
    return `<div class="agent-row">
      ${iconHtml(agent.id)}
      <div class="agent-main">
        <div class="agent-name">${esc(agent.name)}</div>
        <div class="agent-sub mono" title="${esc(bin)}">${esc(bin)}</div>
      </div>
      <div class="agent-side">
        <span class="pill ${pill.cls}">${esc(pill.text)}</span>
        ${sub ? `<div class="agent-side-sub ${ex?.error ? "err" : ""}" title="${esc(sub)}">${esc(sub)}</div>` : ""}
      </div>
    </div>`
  }

  function renderMain() {
    const server = state.servers.find((s) => s.id === state.selectedId)
    if (!server) {
      return `<div class="card empty-main">
        <h2>${esc(t("emptyTitle"))}</h2>
        <p>${esc(t("emptyText"))}</p>
        <button type="button" class="btn primary" data-action="add-server">＋ ${esc(t("addFirst"))}</button>
      </div>`
    }
    const prog = !!state.busy[`probe:${server.id}`]
    const probe = server.probe
    const addr = `${server.user ? server.user + "@" : ""}${server.host}${server.port ? ":" + server.port : ""}`

    let meta = ""
    if (probe?.ok && probe.remote) {
      const r = probe.remote
      const chips = [
        r.user ? `<span class="meta-chip"><span class="k">${esc(t("metaUser"))}</span>${esc(r.user)}</span>` : "",
        r.host ? `<span class="meta-chip"><span class="k">${esc(t("metaHost"))}</span>${esc(r.host)}</span>` : "",
        r.os ? `<span class="meta-chip"><span class="k">${esc(t("metaOs"))}</span>${esc(r.os)}</span>` : "",
        r.home ? `<span class="meta-chip"><span class="k">${esc(t("metaHome"))}</span><span class="mono">${esc(r.home)}</span></span>` : "",
        probe.probedAt ? `<span class="meta-chip"><span class="k">${esc(t("metaTime"))}</span>${esc(fmtTimeShort(probe.probedAt))}</span>` : "",
      ]
      meta = `<div class="meta-row">${chips.filter(Boolean).join("")}</div>`
    }

    let banner = ""
    if (prog && !probe) {
      banner = `<div class="banner warn"><span class="spin"></span><span>${esc(t("probing"))}</span></div>`
    } else if (!probe && !prog) {
      banner = `<div class="banner warn">${esc(t("notProbed"))}</div>`
    } else if (probe && probe.ok === false) {
      banner = `<div class="banner error"><div>
        <strong>${esc(t("probeFailed"))}</strong>：${esc(probe.error || "")}
        <div style="margin-top:5px"><strong>${esc(t("probeHints"))}</strong>
          <ul>
            <li>${esc(t("hintSsh", { host: server.host }))}</li>
            <li>${esc(t("hintKnown"))}</li>
            <li>${esc(t("hintTools"))}</li>
          </ul>
        </div>
      </div></div>`
    } else if (probe?.ok) {
      const gw = probe.gateway || {}
      if (gw.preferred) {
        banner = `<div class="banner ok">✓ ${esc(t("gatewayOk", { url: gw.preferred }))}</div>`
      } else if (probe.remote && probe.remote.hasCurl === false) {
        banner = `<div class="banner warn">${esc(t("gatewayNoCurl"))}</div>`
      } else {
        const tried = (gw.candidates || [])
          .map((g) => `${g.url} → ${!g.code || g.code === "000" ? "✕" : g.code}`)
          .join("；")
        banner = `<div class="banner warn"><div>${esc(t("gatewayNone", { tried: tried || "—" }))}<div style="margin-top:4px">${esc(t("gatewayHint"))}</div></div></div>`
      }
    }

    const detected = (probe?.agents || []).filter((a) => a.detected)
    let agentsHtml = ""
    if (probe?.ok) {
      if (!detected.length) {
        agentsHtml = `<div class="card empty-note">${esc(t("noAgents"))}</div>`
      } else {
        agentsHtml = `<section class="list-card">
          <div class="list-head">
            <h3>${esc(t("agentsFound"))} · ${detected.length}</h3>
            <span class="hint">${esc(t("exposedNote"))}</span>
          </div>
          <div class="agent-list">${detected.map((a) => renderAgentRow(server, a)).join("")}</div>
        </section>`
      }
    }

    return `<section class="card server-head">
        <div class="server-head-top">
          <div class="server-title">
            <h2>${esc(server.name)}</h2>
            <div class="addr">${esc(addr)}${server.gatewayUrl ? " · " + esc(server.gatewayUrl) : ""}</div>
          </div>
          <div class="head-actions">
            <button type="button" class="btn small" data-action="probe" data-id="${esc(server.id)}" ${prog ? "disabled" : ""}>${prog ? `<span class="spin"></span> ${esc(t("probing"))}` : `↻ ${esc(t("probe"))}`}</button>
            <button type="button" class="btn small" data-action="edit-server" data-id="${esc(server.id)}">${esc(t("edit"))}</button>
          </div>
        </div>
        ${meta}
        ${banner}
      </section>
      ${agentsHtml}`
  }

  function renderActivity() {
    const lines = state.activity
      .map((a) => `<div class="log-line ${a.level === "error" ? "error" : ""}"><span class="t">${esc(fmtTime(a.t))}</span><span>${esc(a.text)}</span></div>`)
      .join("")
    return `<details class="activity">
      <summary>${esc(t("activity"))} (${state.activity.length})</summary>
      <div class="log-list">${lines || `<div class="log-line"><span>${esc(t("emptyLog"))}</span></div>`}</div>
    </details>`
  }

  function renderModal() {
    const m = state.modal
    if (!m) return ""
    const v = m.values
    return `<div class="overlay" data-action="overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="server-form" autocomplete="off">
          <div class="modal-head">
            <h2>${esc(m.mode === "add" ? t("addServerTitle") : t("editServerTitle"))}</h2>
            <button type="button" class="icon-btn" data-action="close-modal" aria-label="${esc(t("cancel"))}">✕</button>
          </div>
          <div class="modal-body">
            <div class="field">
              <label>${esc(t("fieldName"))}</label>
              <input id="m-name" type="text" value="${esc(v.name)}" placeholder="${esc(t("fieldNamePh"))}">
            </div>
            <div class="field">
              <label>${esc(t("fieldHost"))}</label>
              <input id="m-host" type="text" value="${esc(v.host)}" placeholder="my-server / 10.0.0.5 / user@host" required>
              <div class="hint">${esc(t("fieldHostHint"))}</div>
            </div>
            <div class="two-col">
              <div class="field">
                <label>${esc(t("fieldUser"))}</label>
                <input id="m-user" type="text" value="${esc(v.user)}" placeholder="${esc(t("fieldUserPh"))}">
              </div>
              <div class="field">
                <label>${esc(t("fieldPort"))}</label>
                <input id="m-port" type="number" min="1" max="65535" value="${esc(v.port)}" placeholder="22">
              </div>
            </div>
            <div class="field">
              <label>${esc(t("fieldIdentity"))}</label>
              <input id="m-identity" type="text" value="${esc(v.identityFile)}" placeholder="~/.ssh/id_ed25519">
              <div class="hint">${esc(t("fieldIdentityHint"))}</div>
            </div>
            <div class="field">
              <label>${esc(t("fieldGatewayUrl"))}</label>
              <input id="m-gateway" type="text" value="${esc(v.gatewayUrl)}" placeholder="http://192.168.1.10:3425">
              <div class="hint">${esc(t("fieldGatewayHint"))}</div>
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modal">${esc(t("cancel"))}</button>
            <button type="button" class="btn primary" id="m-save" data-action="save-server">${esc(t("save"))}</button>
          </div>
        </div>
      </div>
    </div>`
  }

  function renderGateway() {
    const gw = state.gateway || {}
    const parts = [gw.lan ? t("lanOn") : t("lanOff"), gw.hasKey ? t("keyReady") : t("keyMissing")]
    return `<div class="gateway-line">${esc(t("gateway"))} <span class="mono">${esc(gw.localBase || "")}</span><span class="sep">·</span>${esc(parts.join(" · "))}</div>`
  }

  function render() {
    if (!state.ready) {
      root.innerHTML = state.error
        ? `<div class="empty-main"><h2>${esc(t("loadFailed", { msg: state.error }))}</h2><button type="button" class="btn primary" data-action="reload">${esc(t("retry"))}</button></div>`
        : `<div class="empty-main"><span class="spin"></span> ${esc(t("loading"))}</div>`
      return
    }
    root.innerHTML = `<header class="page-head">
        <div>
          <h1>${esc(t("title"))}</h1>
          <p>${esc(t("subtitle"))}</p>
        </div>
        ${renderGateway()}
      </header>
      <div class="layout">
        <aside class="sidebar card">${renderSidebar()}</aside>
        <main class="content">${renderMain()}${renderActivity()}</main>
      </div>
      ${renderModal()}`
  }

  // ── events ────────────────────────────────────────────────────────────

  root.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]")
    if (!el) return
    const action = el.dataset.action
    if (action === "overlay") {
      if (e.target === el) closeModal()
      return
    }
    if (action === "reload") {
      init()
      return
    }
    if (action === "add-server") {
      openModal("add")
      return
    }
    if (action === "close-modal") {
      closeModal()
      return
    }
    if (action === "edit-server") {
      e.stopPropagation()
      openModal("edit", el.dataset.id)
      return
    }
    if (action === "select-server") {
      const id = el.dataset.id
      if (state.selectedId !== id) {
        state.selectedId = id
        render()
        const s = state.servers.find((x) => x.id === id)
        if (s && !s.probe) runProbe(id)
      }
      return
    }
    if (action === "delete-server") {
      e.stopPropagation()
      const id = el.dataset.id
      armAction(`del:${id}`, () => deleteServer(id))
      return
    }
    if (action === "import-host") {
      addFromSshConfig(el.dataset.alias)
      return
    }
    if (action === "probe") {
      runProbe(el.dataset.id || state.selectedId)
      return
    }
    if (action === "rescan") {
      rescanAll()
      return
    }
    if (action === "save-server") {
      submitModal()
      return
    }
  })

  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.modal) {
      closeModal()
      return
    }
    if (e.key === "Enter" && state.modal && !e.isComposing && e.target?.tagName === "INPUT") {
      e.preventDefault()
      submitModal()
    }
  })

  // ── boot ──────────────────────────────────────────────────────────────

  async function init() {
    state.ready = false
    state.error = ""
    render()
    await initTheme()
    try {
      const b = await api("api/bootstrap")
      state.gateway = b.gateway || {}
      state.servers = b.servers || []
      state.sshHosts = b.sshHosts || []
      state.exposed = b.exposed || []
      state.overviewJson = JSON.stringify({ servers: state.servers, exposed: state.exposed })
      state.activity = (b.logs || [])
        .slice(-40)
        .reverse()
        .map((l) => ({ t: l.t, level: l.level, text: l.msg }))
      state.ready = true
      if (!state.selectedId || !state.servers.some((s) => s.id === state.selectedId)) {
        state.selectedId = state.servers[0]?.id || ""
      }
      startPolling()
      render()
      const sel = state.servers.find((s) => s.id === state.selectedId)
      if (sel && !sel.probe) runProbe(sel.id)
    } catch (e) {
      state.error = e?.message || String(e)
      render()
    }
  }

  init()
})()
