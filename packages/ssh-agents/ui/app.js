(() => {
  "use strict"

  const CFG = window.__SSH_AGENTS__ || { token: "", theme: "", lang: "", version: "" }
  const root = document.getElementById("app")

  const STRINGS = {
    zh: {
      title: "SSH 远端 Agent",
      subtitle: "管理 SSH 服务器上的 coding agent：选择模型、调整设置并同步配置",
      setupTitle: "快速上手",
      setupProgress: "{n} / {m} 已完成",
      setupWizard: "设置向导",
      setupStepKey: "申请专用网关密钥",
      setupStepKeySay: "向 Magpie 申请独立、可撤销的具名网关密钥（与局域网主密钥分开）。",
      setupStepKeyDone: "专用网关密钥已就绪",
      setupCreateKey: "申请密钥",
      setupCreatingKey: "正在申请…",
      setupStepServer: "添加 SSH 服务器",
      setupStepServerSay: "添加服务器并自动探测其中的 coding agent。",
      setupStepServerDone: "已添加 {n} 台服务器",
      setupStepGateway: "确认网关地址",
      setupStepGatewaySay: "确认服务器访问本机 Magpie 网关使用的地址；密钥只会写入你确认的地址。",
      setupStepGatewayDone: "网关地址已确认",
      setupStepGatewayUse: "使用此地址",
      setupStepGatewayEdit: "编辑服务器填写网关地址",
      setupStepGatewayGlobal: "已通过插件选项配置网关地址：{url}",
      setupStepGatewayNoCand: "探测暂无候选地址，请编辑服务器手动填写网关地址。",
      setupGatewayConfirmed: "已确认网关地址",
      setupFinish: "完成设置",
      setupOpenWizard: "打开完整设置向导",
      setupKeyCreated: "专用网关密钥已就绪",
      gateway: "网关",
      lanOn: "局域网已开启",
      lanOff: "局域网未开启",
      keyReady: "密钥可用",
      keyMissing: "缺少密钥",
      keyRotate: "轮换密钥",
      keyCreate: "创建密钥",
      keyConfirmRotate: "确认轮换？",
      keyRotating: "轮换中…",
      keyRotated: "网关密钥已轮换，已连接的 agent 会自动同步新密钥",
      keyCreated: "已创建网关密钥",
      activityProbe: "探测 {name}：{agents}",
      activityNoAgents: "未发现 agent",
      activityProbeFailed: "探测 {name} 失败：{msg}",
      activityProbeError: "探测失败：{msg}",
      activityRediscover: "重新发现 {n} 台服务器",
      activityRediscoverFailed: "重新发现失败：{msg}",
      activityServerAdded: "添加服务器 {name}",
      activityServerUpdated: "更新服务器 {name}",
      activityServerRemoved: "删除服务器 {name}",
      activityImported: "从 ~/.ssh/config 添加 {alias}",
      loading: "正在加载…",
      loadFailed: "加载失败：{msg}",
      retry: "重试",
      servers: "服务器",
      add: "添加",
      refreshAll: "重新发现",
      emptyServers: "还没有服务器。从 ~/.ssh/config 导入，或手动添加。",
      importSsh: "从 ~/.ssh/config 导入",
      allAdded: "~/.ssh/config 中的主机都已添加",
      noSshConfig: "没有可导入的 ~/.ssh/config 主机",
      emptyTitle: "选择一个 SSH 服务器",
      emptyText: "添加或选择服务器后，插件会自动探测其中的 agent；在页面里选择模型并连接即可同步到服务器。",
      addFirst: "添加服务器",
      probe: "探测",
      probing: "探测中…",
      edit: "编辑",
      remove: "删除",
      confirmDelete: "确认删除？",
      agentsFound: "Agent",
      agentsCount: "{n} 个",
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
      statusError: "同步失败",
      statusDisconnected: "未连接",
      exposedNote: "只有主动选择模型并连接才会修改服务器；断开时恢复原配置。",
      fieldModel: "模型",
      defaultValue: "默认",
      agentsEmptyTitle: "没有发现 Agent",
      agentsEmptyText: "添加并探测 SSH 服务器后，服务器上发现的 coding agent 会列在这里。",
      addServerShort: "添加服务器",
      serversTitle: "SSH 服务器",
      serversCount: "SSH 服务器 ({n})",
      serverAgents: "{n} 个 Agent",
      statusConnectedLine: "已连接 Magpie",
      usesOwnSettings: "{agent} 使用自己的配置",
      details: "详情",
      collapse: "收起",
      newSessions: "新会话",
      settingsSection: "设置",
      modelList: "模型列表",
      allModels: "全部模型",
      selectedModelsCount: "已选 {n} 个模型",
      serverCol: "SSH 服务器",
      tiers: "层级",
      subagents: "子代理",
      autoMode: "自动模式",
      advisor: "顾问",
      protocol: "协议",
      allProviders: "全部供应商",
      modelListTitle: "{agent} 的模型列表",
      modelListDesc: "关掉的模型不会出现在 {agent} 的模型列表里，别的 Agent 照常用。",
      byProvider: "按供应商",
      byMaker: "按厂商",
      allMakers: "全部厂商",
      searchModels: "搜索模型",
      viewAll: "全部",
      viewShown: "已显示",
      viewOrder: "排序",
      onlyPicked: "只显示我勾选的模型",
      hideAll: "全部隐藏",
      showAll: "全部显示",
      defaultOrder: "默认顺序",
      noMatches: "没有匹配的模型",
      dragOrderHint: "拖动调整 {agent} 的模型顺序；新模型加入它供应商的末尾。",
      hideAllArmed: "隐藏 {n} 个模型？再点一次确认",
      showAllArmed: "显示 {n} 个隐藏模型？再点一次确认",
      on: "开",
      off: "关",
      chooseModel: "选择模型…",
      modelPickerTitle: "选择模型",
      modelPickerSearch: "筛选，或输入任意模型 ID…",
      favorites: "收藏",
      noFavorites: "还没有收藏的模型",
      modelPickerHint: "选择后会写入服务器上的 Agent 配置",
      modelPickerEmpty: "没有匹配的模型",
      modelPickerLoading: "正在读取模型列表…",
      modelPickerNoModels: "本机 Magpie 没有可用模型",
      modelPickerRetry: "重新读取",
      modelPickerConnect: "连接并同步",
      modelPickerApply: "应用模型",
      modelNotAllowed: "不在允许的模型列表中，请先在设置里调整",
      modelDisabled: "不允许",
      contextLabel: "上下文",
      reasoningLabel: "推理",
      currentModel: "当前模型",
      otherProvider: "其他",
      useOwnConfig: "使用 Agent 自己的配置",
      useOwnHint: "不经过 Magpie；不修改远端配置",
      useOwnCurrent: "远端当前模型：{model}",
      disconnectRestore: "断开并恢复原配置",
      keepOwn: "保持不经过 Magpie",
      settings: "设置",
      settingsTitle: "Agent 设置",
      settingsModelVisibility: "模型可见范围",
      settingsModelVisibilityHint: "限制该 Agent 配置里可见的模型；全部模型表示不额外过滤。",
      visibilityAll: "全部模型",
      visibilityCustom: "仅所选模型",
      visibilitySelectedCount: "已选 {n} 个",
      visibilitySelectAll: "全选",
      visibilityClear: "清空",
      visibilityNeedOne: "请至少选择一个模型",
      visibilityLoading: "正在读取模型列表…",
      agentOptions: "选项",
      settingsSafety: "只写入你修改过的非默认值；断开连接会恢复远端原配置。",
      codexSettings: "Codex 设置",
      codexSettingsHint: "写入远端 ~/.codex/config.toml；保持默认则不写入。",
      settingsAdvanced: "高级",
      settingsOtherAgent: "该 Agent 目前支持模型与模型可见范围设置。",
      notSet: "默认（不设置）",
      save: "保存",
      saving: "保存中…",
      savingSettings: "同步中…",
      settingsSaved: "设置已保存",
      settingsSaveFailed: "保存失败：{msg}",
      connect: "连接",
      disconnect: "断开",
      connectFailed: "连接失败：{msg}",
      disconnectFailed: "断开失败：{msg}",
      connectedToast: "已连接并同步到服务器",
      disconnectedToast: "已断开并恢复服务器配置",
      modelChangedToast: "模型已同步到服务器",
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
      subtitle: "Manage coding agents on SSH servers: pick models, adjust settings and sync configs",
      setupTitle: "Get started",
      setupProgress: "{n} of {m} done",
      setupWizard: "Setup wizard",
      setupStepKey: "Request a dedicated gateway key",
      setupStepKeySay: "Ask Magpie for a dedicated, revocable named gateway key (separate from the LAN master key).",
      setupStepKeyDone: "Dedicated gateway key is ready",
      setupCreateKey: "Request key",
      setupCreatingKey: "Requesting…",
      setupStepServer: "Add an SSH server",
      setupStepServerSay: "Add a server and automatically discover the coding agents on it.",
      setupStepServerDone: "{n} server(s) added",
      setupStepGateway: "Confirm the gateway address",
      setupStepGatewaySay: "Confirm the address the server uses to reach this Magpie gateway; the key is only written to the address you confirm.",
      setupStepGatewayDone: "Gateway address confirmed",
      setupStepGatewayUse: "Use this address",
      setupStepGatewayEdit: "Edit server to enter a gateway URL",
      setupStepGatewayGlobal: "Gateway address set in plugin options: {url}",
      setupStepGatewayNoCand: "No candidate address found; edit the server to enter one manually.",
      setupGatewayConfirmed: "Gateway address confirmed",
      setupFinish: "Finish setup",
      setupOpenWizard: "Open full setup wizard",
      setupKeyCreated: "Dedicated gateway key is ready",
      gateway: "Gateway",
      lanOn: "LAN on",
      lanOff: "LAN off",
      keyReady: "key ready",
      keyMissing: "no key",
      keyRotate: "Rotate key",
      keyCreate: "Create key",
      keyConfirmRotate: "Confirm rotate?",
      keyRotating: "Rotating…",
      keyRotated: "Gateway key rotated; connected agents will sync the new key",
      keyCreated: "Gateway key created",
      activityProbe: "Probed {name}: {agents}",
      activityNoAgents: "no agents found",
      activityProbeFailed: "Probe {name} failed: {msg}",
      activityProbeError: "Probe failed: {msg}",
      activityRediscover: "Rediscovered {n} server(s)",
      activityRediscoverFailed: "Rediscover failed: {msg}",
      activityServerAdded: "Added server {name}",
      activityServerUpdated: "Updated server {name}",
      activityServerRemoved: "Removed server {name}",
      activityImported: "Added {alias} from ~/.ssh/config",
      loading: "Loading…",
      loadFailed: "Failed to load: {msg}",
      retry: "Retry",
      servers: "Servers",
      add: "Add",
      refreshAll: "Rediscover",
      emptyServers: "No servers yet. Import from ~/.ssh/config or add one.",
      importSsh: "Import from ~/.ssh/config",
      allAdded: "Every host in ~/.ssh/config is already added",
      noSshConfig: "No ~/.ssh/config hosts to import",
      emptyTitle: "Pick an SSH server",
      emptyText: "Add or select a server; the plugin probes its agents automatically. Pick a model here and connect to sync it to the server.",
      addFirst: "Add a server",
      probe: "Probe",
      probing: "Probing…",
      edit: "Edit",
      remove: "Remove",
      confirmDelete: "Click again to delete?",
      agentsFound: "Agents",
      agentsCount: "{n} found",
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
      statusError: "Sync failed",
      statusDisconnected: "Disconnected",
      exposedNote: "Nothing on the server changes until you pick a model and connect; disconnecting restores the original config.",
      fieldModel: "model",
      defaultValue: "default",
      agentsEmptyTitle: "No agents found",
      agentsEmptyText: "Add and probe an SSH server; its coding agents will be listed here.",
      addServerShort: "Add server",
      serversTitle: "SSH servers",
      serversCount: "SSH servers ({n})",
      serverAgents: "{n} agents",
      statusConnectedLine: "Connected to Magpie",
      usesOwnSettings: "{agent} uses its own settings",
      details: "Details",
      collapse: "Collapse",
      newSessions: "New sessions",
      settingsSection: "Settings",
      modelList: "Model list",
      allModels: "All models",
      selectedModelsCount: "{n} models selected",
      serverCol: "SSH server",
      tiers: "Tiers",
      subagents: "Subagents",
      autoMode: "Auto mode",
      advisor: "Advisor",
      protocol: "Protocol",
      allProviders: "All providers",
      modelListTitle: "{agent}'s model list",
      modelListDesc: "Models turned off don't show in {agent}'s model picker; other agents can still use them.",
      byProvider: "By provider",
      byMaker: "By maker",
      allMakers: "All makers",
      searchModels: "Search models",
      viewAll: "All",
      viewShown: "Shown",
      viewOrder: "Order",
      onlyPicked: "Only models I pick",
      hideAll: "Hide all",
      showAll: "Show all",
      defaultOrder: "Default order",
      noMatches: "No matches.",
      dragOrderHint: "Drag to put them in the order magpie hands them to {agent}; new models join their provider.",
      hideAllArmed: "Hide {n}, of every provider? Click again",
      showAllArmed: "Show {n} hidden, of every provider? Click again",
      on: "on",
      off: "off",
      chooseModel: "Choose a model…",
      modelPickerTitle: "Choose a model",
      modelPickerSearch: "Filter, or type any model id…",
      favorites: "Favorites",
      noFavorites: "No favorites yet",
      modelPickerHint: "The selection is written to the agent's remote config",
      modelPickerEmpty: "No matching models",
      modelPickerLoading: "Loading model list…",
      modelPickerNoModels: "This Magpie has no available models",
      modelPickerRetry: "Reload",
      modelPickerConnect: "Connect & sync",
      modelPickerApply: "Apply model",
      modelNotAllowed: "Not in the allowed model list; adjust it in Settings first",
      modelDisabled: "Not allowed",
      contextLabel: "Context",
      reasoningLabel: "Reasoning",
      currentModel: "Current model",
      otherProvider: "Other",
      useOwnConfig: "Use the agent's own config",
      useOwnHint: "Not through Magpie; the remote config is left untouched",
      useOwnCurrent: "Current remote model: {model}",
      disconnectRestore: "Disconnect & restore config",
      keepOwn: "Keep not through Magpie",
      settings: "Settings",
      settingsTitle: "Agent settings",
      settingsModelVisibility: "Model visibility",
      settingsModelVisibilityHint: "Limit which models this agent's config sees; All models applies no extra filter.",
      visibilityAll: "All models",
      visibilityCustom: "Selected models only",
      visibilitySelectedCount: "{n} selected",
      visibilitySelectAll: "Select all",
      visibilityClear: "Clear",
      visibilityNeedOne: "Select at least one model",
      visibilityLoading: "Loading model list…",
      agentOptions: "Options",
      settingsSafety: "Only values you changed are written; disconnecting restores the original remote config.",
      codexSettings: "Codex settings",
      codexSettingsHint: "Written to the remote ~/.codex/config.toml; defaults are left untouched.",
      settingsAdvanced: "Advanced",
      settingsOtherAgent: "This agent currently supports model and model visibility settings.",
      notSet: "Default (not set)",
      save: "Save",
      saving: "Saving…",
      savingSettings: "Syncing…",
      settingsSaved: "Settings saved",
      settingsSaveFailed: "Save failed: {msg}",
      connect: "Connect",
      disconnect: "Disconnect",
      connectFailed: "Connect failed: {msg}",
      disconnectFailed: "Disconnect failed: {msg}",
      connectedToast: "Connected and synced to the server",
      disconnectedToast: "Disconnected; server config restored",
      modelChangedToast: "Model synced to the server",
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
    gatewayKey: null,
    servers: [],
    sshHosts: [],
    models: [],
    modelsError: "",
    modelsByAgent: {},
    providerIcons: {},
    providerNames: {},
    agentSettings: {},
    codexSettings: [],
    exposed: [],
    setup: null,
    selectedId: "",
    busy: {},
    modal: null,
    armed: { key: "", timer: 0 },
    activity: [],
    overviewJson: "",
    showServers: false,
    expanded: null,
    popover: null,
    dragIndex: null,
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

  const popLayerEl = document.createElement("div")
  popLayerEl.id = "popover-layer"
  document.body.appendChild(popLayerEl)
  function mountPopLayer(html) {
    popLayerEl.innerHTML = html
  }
  function clearPopLayer() {
    popLayerEl.innerHTML = ""
  }

  const FALLBACK_LIGHT = {
    bg: "#f4f4f6",
    card: "#ffffff",
    fg: "#1c1c21",
    "fg-2": "#4b4b53",
    faint: "#6e6e76",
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
    "fg-2": "#c9c9d2",
    faint: "#8f8f99",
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
    if (l !== state.lang) state.lang = l
    if (state.ready) render()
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
        applyTheme(theme || null)
        window.magpie.onTheme?.((th) => applyTheme(th))
        return
      } catch {}
    }
    applyTheme(null)
  }

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  }

  async function api(path, { method = "GET", body } = {}) {
    const headers = { "x-magpie-ssh-token": CFG.token, "x-magpie-lang": state.lang || "zh" }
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
  function fmtContext(n) {
    const v = Number(n) || 0
    if (!v) return ""
    if (v >= 1000000) {
      const m = v / 1000000
      return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
    }
    if (v >= 1000) return `${Math.round(v / 1000)}K`
    return String(v)
  }
  function localized(obj, hint = false) {
    const field = hint ? "hints" : "labels"
    const fallback = hint ? "hint" : "label"
    if (state.lang === "zh") return (obj?.[field] && obj[field].zh) || obj?.label || obj?.value || ""
    return obj?.[fallback] || obj?.value || ""
  }
  function settingsSchemaFor(kind) {
    if (kind === "codex") return state.codexSettings?.length ? state.codexSettings : state.agentSettings?.codex || []
    return state.agentSettings?.[kind] || []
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

  async function runProbe(id) {
    const bkey = `probe:${id}`
    if (state.busy[bkey]) return
    state.busy[bkey] = true
    render()
    let ok = false
    try {
      const res = await api("api/probe", { method: "POST", body: { serverId: id } })
      const server = state.servers.find((s) => s.id === id)
      if (server) server.probe = res.probe || { ok: false, error: res.error || "probe failed", agents: [] }
      if (res.exposed) state.exposed = res.exposed
      ok = !!res.ok
      if (ok) {
        const names = (res.probe?.agents || []).filter((a) => a.detected).map((a) => a.name)
        addActivity(
          t("activityProbe", { name: server?.name || id, agents: names.length ? names.join(state.lang === "zh" ? "、" : ", ") : t("activityNoAgents") }),
          "info",
          false
        )
      } else {
        addActivity(t("activityProbeFailed", { name: server?.name || id, msg: res.error || "" }), "error", false)
      }
    } catch (e) {
      const server = state.servers.find((s) => s.id === id)
      if (server) server.probe = { ok: false, error: e.message, agents: [] }
      addActivity(t("activityProbeError", { msg: e.message }), "error", false)
    } finally {
      delete state.busy[bkey]
      try {
        await refreshSetup()
      } catch {}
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
      addActivity(t("activityRediscover", { n: state.servers.length }), "info", false)
      toast("ok", t("rescanDone"))
    } catch (e) {
      addActivity(t("activityRediscoverFailed", { msg: e.message }), "error", false)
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
    await refreshSetup()
    return state.servers
  }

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
  function closePopoverOnly() {
    if (state.modal && (state.modal.mode === "model" || state.modal.mode === "visibility")) state.modal = null
    clearPopLayer()
  }

  function closeModal() {
    state.modal = null
    clearPopLayer()
    render()
  }

  async function submitModal() {
    const m = state.modal
    if (!m || (m.mode !== "add" && m.mode !== "edit")) return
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
    const isAdd = m.mode === "add"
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
      addActivity(t(isAdd ? "activityServerAdded" : "activityServerUpdated", { name: fields.name || fields.host }), "info", false)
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
      addActivity(t("activityServerRemoved", { name: server?.name || id }), "info", false)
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
      addActivity(t("activityImported", { alias: h.alias }), "info", false)
      toast("ok", t("probeAdded", { name: h.alias }))
      render()
      if (added) runProbe(added.id)
    } catch (e) {
      toast("err", e.message)
    }
  }

  async function refreshSetup() {
    try {
      state.setup = await api("api/setup/status")
    } catch {}
  }

  async function loadGatewayKey() {
    try {
      const info = await api("api/gateway-key")
      state.gatewayKey = info
      if (state.gateway) state.gateway.hasKey = !!info.configured
    } catch (e) {
      state.gatewayKey = { configured: !!state.gateway?.hasKey, cliError: e.message }
    }
    if (state.ready) render()
  }

  async function rotateGatewayKey() {
    if (state.busy.key) return
    state.busy.key = true
    render()
    try {
      const res = await api("api/gateway-key/rotate", { method: "POST", body: {} })
      state.gatewayKey = res
      if (state.gateway) state.gateway.hasKey = !!res.configured
      if (res.pageToken) {
        const url = new URL(location.href)
        url.searchParams.set("t", res.pageToken)
        history.replaceState(null, "", url.href)
      }
      await refreshSetup()
      const text = res.created ? t("keyCreated") : t("keyRotated")
      addActivity(text, "info", false)
      toast("ok", text)
    } catch (e) {
      addActivity(e.message, "error", false)
      toast("err", e.message)
    } finally {
      delete state.busy.key
      render()
    }
  }

  async function setupCreateKey() {
    if (state.busy.setupKey) return
    state.busy.setupKey = true
    render()
    try {
      const res = await api("api/gateway-key/ensure", { method: "POST", body: {} })
      if (res.error) throw new Error(res.error)
      await loadGatewayKey()
      await refreshSetup()
      toast("ok", t("setupKeyCreated"))
    } catch (e) {
      toast("err", e.message)
    } finally {
      delete state.busy.setupKey
      render()
    }
  }

  async function confirmGatewayUrl(serverId, gatewayUrl) {
    try {
      const res = await api("api/servers/gateway", { method: "POST", body: { serverId, gatewayUrl } })
      if (res.servers) {
        const probes = new Map(state.servers.map((s) => [s.id, s.probe]))
        state.servers = res.servers.map((s) => ({ ...s, probe: probes.get(s.id) ?? s.probe ?? null }))
      }
      if (res.setup) state.setup = res.setup
      else await refreshSetup()
      toast("ok", t("setupGatewayConfirmed"))
    } catch (e) {
      toast("err", e.message)
    }
    render()
  }

  async function finishSetup() {
    try {
      await api("api/ui-state", { method: "POST", body: { setupDone: true, setupDismissed: false } })
      if (state.setup) state.setup.uiState = { ...(state.setup.uiState || {}), setupDone: true, setupDismissed: false }
      render()
    } catch (e) {
      toast("err", e.message)
    }
  }

  async function hideSetupGuide() {
    try {
      await api("api/ui-state", { method: "POST", body: { setupGuideHidden: true } })
      if (state.setup) state.setup.uiState = { ...(state.setup.uiState || {}), setupGuideHidden: true }
      render()
    } catch (e) {
      toast("err", e.message)
    }
  }

  function openSetupWizard() {
    const url = new URL("setup" + location.search, location.href)
    url.searchParams.set("reopen", "1")
    location.assign(url.href)
  }

  function renderSetupGuide() {
    const st = state.setup
    if (!st || st.uiState?.setupDone || st.uiState?.setupGuideHidden) return ""
    const steps = st.steps || {}
    const count = [steps.key, steps.server, steps.gateway].filter(Boolean).length
    const allDone = count === 3
    const step = (n, done, title, say, body) => `<li class="guide-step${done ? " done" : ""}">
      <span class="guide-tick" aria-hidden="true">${done ? uiSvg("check", "", 12) : n}</span>
      <div class="guide-body"><b class="guide-title">${esc(title)}</b>${say ? `<span class="guide-say">${esc(say)}</span>` : ""}${body || ""}</div>
    </li>`
    let keyBody = ""
    if (!steps.key) {
      keyBody = state.busy.setupKey
        ? `<span class="guide-busy"><span class="spin"></span> ${esc(t("setupCreatingKey"))}</span>`
        : `<div class="guide-acts"><button type="button" class="tool-btn primary" data-action="setup-create-key">${uiSvg("rotateKey", "", 13)}<span>${esc(t("setupCreateKey"))}</span></button></div>`
    } else {
      keyBody = `<div class="guide-acts"><span class="guide-done-note">${uiSvg("check", "", 12)} ${esc(t("setupStepKeyDone"))}</span></div>`
    }
    let serverBody = ""
    if (steps.server) {
      serverBody = `<div class="guide-acts"><span class="guide-done-note">${uiSvg("check", "", 12)} ${esc(t("setupStepServerDone", { n: (st.servers || []).length }))}</span></div>`
    } else {
      const existing = new Set(state.servers.map((s) => s.host))
      const importable = state.sshHosts.filter((h) => !existing.has(h.alias))
      serverBody = `<div class="guide-acts"><button type="button" class="tool-btn primary" data-action="add-server">${uiSvg("plus", "", 13)}<span>${esc(t("addServerShort"))}</span></button></div>`
      if (importable.length) {
        serverBody += `<div class="guide-agents">${importable
          .slice(0, 6)
          .map((h) => `<button type="button" class="guide-agent" data-action="import-host" data-alias="${esc(h.alias)}"><span>${esc(h.alias)}</span></button>`)
          .join("")}</div>`
      }
    }
    let gatewayBody = ""
    if (steps.gateway) {
      const urls = []
      if (st.gateway?.globalUrl) urls.push(t("setupStepGatewayGlobal", { url: st.gateway.globalUrl }))
      for (const s of st.servers || []) if (s.gatewayUrl) urls.push(`${s.name || s.host}: ${s.gatewayUrl}`)
      gatewayBody = `<div class="guide-acts"><span class="guide-done-note">${uiSvg("check", "", 12)} ${esc(urls.join(" · ") || t("setupStepGatewayDone"))}</span></div>`
    } else if ((st.servers || []).length) {
      const parts = []
      for (const s of st.servers.filter((x) => !x.gatewayUrl)) {
        const cands = []
        const seen = new Set()
        for (const g of s.probe?.gateway?.candidates || []) {
          if (!g?.url || !g.code || g.code === "000" || seen.has(g.url)) continue
          seen.add(g.url)
          cands.push(g)
        }
        cands.sort((a, b) => Number(b.magpie === true) - Number(a.magpie === true))
        if (cands.length) {
          parts.push(`<div class="guide-agents">${cands
            .map((g) => `<button type="button" class="guide-agent" data-action="confirm-gateway" data-server-id="${esc(s.id)}" data-url="${esc(g.url)}"><span class="dot${g.magpie === true ? " ok" : ""}"></span><span>${esc(g.url)}</span></button>`)
            .join("")}</div>`)
        } else {
          parts.push(`<span class="guide-say">${esc(t("setupStepGatewayNoCand"))}</span>`)
        }
      }
      parts.push(`<div class="guide-acts">${(st.servers || [])
        .filter((x) => !x.gatewayUrl)
        .map((s) => `<button type="button" class="tool-btn" data-action="edit-server" data-id="${esc(s.id)}">${uiSvg("edit", "", 13)}<span>${esc(t("setupStepGatewayEdit"))}</span></button>`)
        .join("")}</div>`)
      gatewayBody = parts.join("")
    }
    return `<section class="guide setup-guide" aria-label="${esc(t("setupTitle"))}">
      <div class="guide-head">
        <b class="guide-h">${esc(t("setupTitle"))}</b>
        <span class="guide-n">${esc(t("setupProgress", { n: count, m: 3 }))}</span>
        <button type="button" class="guide-x" data-action="hide-setup-guide" title="${esc(t("setupTitle"))}" aria-label="${esc(t("setupTitle"))}">✕</button>
      </div>
      <ol class="guide-steps">
        ${step(1, !!steps.key, t("setupStepKey"), steps.key ? "" : t("setupStepKeySay"), keyBody)}
        ${step(2, !!steps.server, t("setupStepServer"), steps.server ? "" : t("setupStepServerSay"), serverBody)}
        ${step(3, !!steps.gateway, t("setupStepGateway"), steps.gateway ? "" : t("setupStepGatewaySay"), gatewayBody)}
      </ol>
      <div class="setup-guide-foot">
        <button type="button" class="tool-btn" data-action="open-setup">${uiSvg("server", "", 13)}<span>${esc(t("setupOpenWizard"))}</span></button>
        <span class="grow"></span>
        ${allDone ? `<button type="button" class="tool-btn primary" data-action="finish-setup">${uiSvg("check", "", 13)}<span>${esc(t("setupFinish"))}</span></button>` : ""}
      </div>
    </section>`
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
          if (!state.modal && !state.popover && Object.keys(state.busy).length === 0) render()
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

  function exposedFor(serverId, kind) {
    return state.exposed.find((e) => e.serverId === serverId && e.kind === kind) || null
  }
  function probeAgent(serverId, kind) {
    const server = state.servers.find((s) => s.id === serverId)
    return (server?.probe?.agents || []).find((a) => a.id === kind) || null
  }
  function modelInfoFor(id, kind) {
    if (!id) return null
    for (const cache of [kind ? state.modelsByAgent?.[kind] : null, { models: state.models || [] }]) {
      const m = (cache?.models || []).find((x) => x.id === id)
      if (m) return m
    }
    return null
  }
  function modelLabel(id, kind) {
    if (!id) return ""
    for (const cache of [kind ? state.modelsByAgent?.[kind] : null, { models: state.models || [] }]) {
      const m = (cache?.models || []).find((x) => x.id === id)
      if (m) return m.label || m.name || id
    }
    return id
  }

  async function loadKindModels(kind, { force = false } = {}) {
    const cached = state.modelsByAgent[kind]
    if (!force && cached) return cached
    try {
      const suffix = force ? "&refresh=1" : ""
      const res = await api(`api/models?agent=${encodeURIComponent(kind)}${suffix}`)
      const entry = { models: Array.isArray(res.models) ? res.models : [], error: res.error || "", at: res.at || Date.now() }
      state.modelsByAgent[kind] = entry
      return entry
    } catch (e) {
      const entry = { models: [], error: e?.message || String(e), at: Date.now() }
      state.modelsByAgent[kind] = entry
      return entry
    }
  }

  function openModelModal(serverId, kind, anchorEl = null) {
    const ex = exposedFor(serverId, kind)
    if (!ex) return
    const server = state.servers.find((s) => s.id === serverId)
    const meta = probeAgent(serverId, kind)
    const desired = ex.desired || {}
    const modal = {
      mode: "model",
      serverId,
      kind,
      serverName: server?.name || ex.serverName || "",
      agentName: meta?.name || ex.name || kind,
      icon: meta?.icon || ex.icon || kind,
      selected: desired.connected ? desired.model || "" : "",
      allowedModels: Array.isArray(desired.allowedModels) ? desired.allowedModels : null,
      connected: !!ex.current?.connected,
      ownModel: String(meta?.connection?.model || "").trim(),
      models: [],
      loading: true,
      error: "",
      query: "",
      provider: "",
      filter: "all",
      busy: false,
      anchorEl: anchorEl || null,
      anchor: anchorEl?.getBoundingClientRect ? anchorEl.getBoundingClientRect().toJSON() : null,
    }
    const cached = state.modelsByAgent[kind]
    if (cached) {
      modal.models = cached.models
      modal.error = cached.error || ""
      modal.loading = false
    }
    state.modal = modal
    mountPopLayer(renderModelModal())
    if (!cached) {
      loadKindModels(kind).then((entry) => {
        if (state.modal !== modal) return
        modal.models = entry.models
        modal.error = entry.error || ""
        modal.loading = false
        updateModelPickerDom()
      })
    }
  }

  function favoriteSet() {
    if (!state.modelFavorites) {
      try {
        const parsed = JSON.parse(keptRead("ssh-agents.modelFavorites") || "[]")
        state.modelFavorites = new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [])
      } catch {
        state.modelFavorites = new Set()
      }
    }
    return state.modelFavorites
  }
  function saveFavorites() {
    const favorites = [...favoriteSet()]
    keptWrite("ssh-agents.modelFavorites", JSON.stringify(favorites))
    api("api/ui-state", { method: "POST", body: { favorites } }).catch(() => {})
  }

  function pickerProviderGroups(modal) {
    const seen = new Map()
    for (const m of modal.models || []) {
      const key = String(m.provider || "")
      if (!seen.has(key)) seen.set(key, providerName(key))
    }
    return [...seen.entries()].map(([key, name]) => ({ key, name }))
  }

  function renderPickerRail(m) {
    const filter = m.filter || "all"
    const groups = pickerProviderGroups(m)
    const grid = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z"/></svg>`
    const star = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4l-3.6 1.9.7-4.1-3-2.9 4.1-.6z"/></svg>`
    const items = [
      `<button type="button" class="rail-item${filter === "all" ? " on" : ""}" data-action="pick-filter" data-filter="all" aria-label="${esc(t("allModels"))}" title="${esc(t("allModels"))}">${grid}</button>`,
      `<button type="button" class="rail-item${filter === "favorites" ? " on" : ""}" data-action="pick-filter" data-filter="favorites" aria-label="${esc(t("favorites"))}" title="${esc(t("favorites"))}">${star}</button>`,
    ]
    if (groups.length) items.push(`<span class="rail-sep" aria-hidden="true"></span>`)
    for (const g of groups) {
      items.push(`<button type="button" class="rail-item${filter === g.key ? " on" : ""}" data-action="pick-filter" data-filter="${esc(g.key)}" aria-label="${esc(g.name)}" title="${esc(g.name)}">${visIcon(g.key)}</button>`)
    }
    return items.join("")
  }

  function updateModelPickerDom({ resetScroll = false } = {}) {
    const m = state.modal
    if (!m || m.mode !== "model") return
    const box = popLayerEl.querySelector(".pop.model-picker")
    if (!box) return
    const rail = box.querySelector(".picker-rail")
    if (rail) {
      rail.innerHTML = renderPickerRail(m)
    }
    const list = box.querySelector("#model-list")
    if (list) {
      const top = resetScroll ? 0 : list.scrollTop
      list.innerHTML = m.busy ? `<div class="picker-state"><span class="spin"></span> ${esc(t("savingSettings"))}</div>` : renderModelList(m)
      list.scrollTop = top
    }
  }

  function refreshModelModal() {
    const modal = state.modal
    if (!modal || modal.mode !== "model" || modal.loading) return
    modal.loading = true
    modal.error = ""
    updateModelPickerDom()
    loadKindModels(modal.kind, { force: true }).then((entry) => {
      if (state.modal !== modal) return
      modal.models = entry.models
      modal.error = entry.error || ""
      modal.loading = false
      updateModelPickerDom()
    })
  }

  function openSettingsModal(serverId, kind) {
    const ex = exposedFor(serverId, kind)
    if (!ex) return
    const server = state.servers.find((s) => s.id === serverId)
    const meta = probeAgent(serverId, kind)
    const desired = ex.desired || {}
    const allowed = Array.isArray(desired.allowedModels) ? desired.allowedModels : null
    const cached = state.modelsByAgent[kind]
    const modal = {
      mode: "settings",
      serverId,
      kind,
      serverName: server?.name || ex.serverName || "",
      agentName: meta?.name || ex.name || kind,
      icon: meta?.icon || ex.icon || kind,
      visibilityMode: allowed ? "custom" : "all",
      allowedSelected: allowed ? [...allowed] : [],
      settingsValues: desired.settings && typeof desired.settings === "object" ? { ...desired.settings } : {},
      models: cached ? cached.models : [],
      modelsLoaded: !!cached,
      loadingModels: !cached,
      modelsError: cached?.error || "",
    }
    if (cached && modal.visibilityMode === "all" && !modal.allowedSelected.length) {
      modal.allowedSelected = cached.models.map((m) => m.id)
    }
    state.modal = modal
    render()
    if (!cached) {
      loadKindModels(kind).then((entry) => {
        if (state.modal !== modal) return
        modal.models = entry.models
        modal.modelsError = entry.error || ""
        modal.modelsLoaded = true
        modal.loadingModels = false
        if (modal.visibilityMode === "all" && !modal.allowedSelected.length) {
          modal.allowedSelected = entry.models.map((m) => m.id)
        }
        render()
      })
    }
  }

  function initVisibilityHidden(modal, models) {
    const allowed = modal.allowed
    modal.hidden = new Set()
    if (Array.isArray(allowed)) {
      const set = new Set(allowed)
      for (const m of models) if (!set.has(m.id)) modal.hidden.add(m.id)
    }
  }

  function openVisibilityModal(serverId, kind, anchorEl = null) {
    const ex = exposedFor(serverId, kind)
    if (!ex) return
    const server = state.servers.find((s) => s.id === serverId)
    const meta = probeAgent(serverId, kind)
    const allowed = Array.isArray(ex.desired?.allowedModels) ? ex.desired.allowedModels : null
    const cached = state.modelsByAgent[kind]
    const modal = {
      mode: "visibility",
      serverId,
      kind,
      serverName: server?.name || ex.serverName || "",
      agentName: meta?.name || ex.name || kind,
      icon: meta?.icon || ex.icon || kind,
      allowed,
      only: allowed !== null,
      hidden: new Set(),
      provider: "",
      query: "",
      view: "all",
      order: null,
      shut: new Set(),
      armHide: false,
      armShow: false,
      byMaker: state.modelsByPref === "maker" || (state.modelsByPref === undefined && keptRead("ssh-agents.modelsBy") === "maker"),
      saving: Promise.resolve(),
      models: cached ? cached.models : [],
      modelsLoaded: !!cached,
      loadingModels: !cached,
      modelsError: cached?.error || "",
      anchorEl: anchorEl || null,
      anchor: anchorEl?.getBoundingClientRect ? anchorEl.getBoundingClientRect().toJSON() : null,
    }
    if (cached) initVisibilityHidden(modal, cached.models)
    state.modal = modal
    mountPopLayer(renderModelListPopover())
    if (!cached) {
      loadKindModels(kind).then((entry) => {
        if (state.modal !== modal) return
        modal.models = entry.models
        initVisibilityHidden(modal, entry.models)
        modal.modelsError = entry.error || ""
        modal.modelsLoaded = true
        modal.loadingModels = false
        mountPopLayer(renderModelListPopover())
      })
    }
  }

  function visibilityAllowed(modal) {
    const visible = modal.models.filter((m) => !modal.hidden.has(m.id))
    if (!visible.length) return undefined
    let ids = visible.map((m) => m.id)
    if (Array.isArray(modal.order) && modal.order.length) {
      const pos = new Map(modal.order.map((id, i) => [id, i]))
      ids = [...ids].sort((a, b) => (pos.has(a) ? pos.get(a) : 9999) - (pos.has(b) ? pos.get(b) : 9999))
    }
    if (modal.only || modal.hidden.size > 0) return ids
    return null
  }

  function saveVisibilityState(modal) {
    const allowedModels = visibilityAllowed(modal)
    if (allowedModels === undefined) return false
    const body = { serverId: modal.serverId, kind: modal.kind, allowedModels, deferSync: true }
    modal.saving = (modal.saving || Promise.resolve())
      .then(() => api("api/exposed/settings", { method: "POST", body }))
      .then((res) => {
        if (res?.exposed) state.exposed = res.exposed
        if (res?.error) toast("err", res.error)
      })
      .catch((e) => toast("err", t("settingsSaveFailed", { msg: e?.message || e })))
    return true
  }

  async function toggleConnect(serverId, kind, anchorEl = null) {
    const bkey = `toggle:${serverId}:${kind}`
    if (state.busy[bkey]) return
    const ex = exposedFor(serverId, kind)
    if (!ex) return
    const desired = ex.desired || { connected: false, model: "" }
    const isConnected = !!ex.current?.connected || !!desired.connected
    if (!isConnected && !desired.model) {
      openModelModal(serverId, kind, anchorEl)
      return
    }
    state.busy[bkey] = true
    render()
    try {
      const res = isConnected
        ? await api("api/exposed/disconnect", { method: "POST", body: { serverId, kind } })
        : await api("api/exposed/connect", { method: "POST", body: { serverId, kind, model: desired.model } })
      if (res?.exposed) state.exposed = res.exposed
      if (res?.error) toast("err", res.error)
      else toast("ok", t(isConnected ? "disconnectedToast" : "connectedToast"))
    } catch (e) {
      toast("err", t(isConnected ? "disconnectFailed" : "connectFailed", { msg: e.message }))
    } finally {
      delete state.busy[bkey]
      render()
    }
  }

  async function chooseModel(id) {
    const m = state.modal
    if (!m || m.mode !== "model" || m.busy) return
    if (m.allowedModels && !m.allowedModels.includes(id)) {
      toast("err", t("modelNotAllowed"))
      return
    }
    m.busy = true
    m.selected = id
    updateModelPickerDom()
    try {
      const res = await api("api/exposed/connect", { method: "POST", body: { serverId: m.serverId, kind: m.kind, model: id } })
      if (res?.exposed) state.exposed = res.exposed
      if (res?.error) {
        m.busy = false
        updateModelPickerDom()
        toast("err", res.error)
        return
      }
      state.modal = null
      clearPopLayer()
      render()
      toast("ok", t(m.connected ? "modelChangedToast" : "connectedToast"))
    } catch (e) {
      m.busy = false
      updateModelPickerDom()
      toast("err", t("connectFailed", { msg: e.message }))
    }
  }

  async function chooseOwn() {
    const m = state.modal
    if (!m || m.mode !== "model" || m.busy) return
    if (!m.connected) {
      state.modal = null
      clearPopLayer()
      return
    }
    m.busy = true
    updateModelPickerDom()
    try {
      const res = await api("api/exposed/disconnect", { method: "POST", body: { serverId: m.serverId, kind: m.kind } })
      if (res?.exposed) state.exposed = res.exposed
      if (res?.error) {
        m.busy = false
        updateModelPickerDom()
        toast("err", res.error)
        return
      }
      state.modal = null
      clearPopLayer()
      render()
      toast("ok", t("disconnectedToast"))
    } catch (e) {
      m.busy = false
      updateModelPickerDom()
      toast("err", t("disconnectFailed", { msg: e.message }))
    }
  }

  async function submitModel() {
    const modal = state.modal
    if (!modal || modal.mode !== "model") return
    const btn = document.getElementById("m-model-save")
    if (btn?.disabled) return
    if (modal.selected === "__own__") {
      if (!modal.connected) {
        state.modal = null
        render()
        return
      }
      if (btn) {
        btn.disabled = true
        btn.innerHTML = `<span class="spin"></span> ${esc(t("savingSettings"))}`
      }
      try {
        const res = await api("api/exposed/disconnect", { method: "POST", body: { serverId: modal.serverId, kind: modal.kind } })
        if (res?.exposed) state.exposed = res.exposed
        state.modal = null
        render()
        if (res?.error) toast("err", res.error)
        else toast("ok", t("disconnectedToast"))
      } catch (e) {
        toast("err", t("disconnectFailed", { msg: e.message }))
        if (btn) {
          btn.disabled = false
          btn.textContent = t("disconnectRestore")
        }
      }
      return
    }
    if (!modal.selected) {
      toast("err", t("chooseModel"))
      return
    }
    if (modal.allowedModels && !modal.allowedModels.includes(modal.selected)) {
      toast("err", t("modelNotAllowed"))
      return
    }
    if (btn) {
      btn.disabled = true
      btn.innerHTML = `<span class="spin"></span> ${esc(t("savingSettings"))}`
    }
    try {
      const res = await api("api/exposed/connect", {
        method: "POST",
        body: { serverId: modal.serverId, kind: modal.kind, model: modal.selected },
      })
      if (res?.exposed) state.exposed = res.exposed
      state.modal = null
      render()
      if (res?.error) toast("err", res.error)
      else toast("ok", t(modal.connected ? "modelChangedToast" : "connectedToast"))
    } catch (e) {
      toast("err", t("connectFailed", { msg: e.message }))
      if (btn) {
        btn.disabled = false
        btn.textContent = t(modal.connected ? "modelPickerApply" : "modelPickerConnect")
      }
    }
  }

  async function submitSettings() {
    const modal = state.modal
    if (!modal || (modal.mode !== "settings" && modal.mode !== "visibility")) return
    const form = document.getElementById("settings-form")
    const btn = document.getElementById("m-settings-save")
    if (!form || btn?.disabled) return
    const modeEl = form.querySelector('input[name="visibility-mode"]:checked')
    const mode = modeEl?.value || "all"
    let allowedModels = null
    if (mode === "custom") {
      if (!modal.modelsLoaded) {
        toast("err", t("visibilityLoading"))
        return
      }
      const checked = [...form.querySelectorAll('input[name="allowed-model"]:checked')].map((x) => x.value)
      if (!checked.length) {
        toast("err", t("visibilityNeedOne"))
        return
      }
      allowedModels = checked
    }
    const defs = modal.mode === "settings" ? settingsSchemaFor(modal.kind) : []
    const settings = {}
    if (defs.length) {
      const byKey = new Map(defs.map((d) => [d.key, d]))
      for (const el of form.querySelectorAll("[data-setting-key]")) {
        const def = byKey.get(el.dataset.settingKey)
        if (!def) continue
        let value
        if (def.type === "toggle") value = !!el.checked
        else if (def.type === "choice") value = String(el.value || "")
        else value = String(el.value || "").trim()
        if (value === def.default) continue
        if (def.type === "text" && value === "") continue
        settings[def.key] = value
      }
    }
    if (btn) {
      btn.disabled = true
      btn.innerHTML = `<span class="spin"></span> ${esc(t("savingSettings"))}`
    }
    try {
      const body = { serverId: modal.serverId, kind: modal.kind, allowedModels }
      if (defs.length) body.settings = settings
      const res = await api("api/exposed/settings", { method: "POST", body })
      if (res?.exposed) state.exposed = res.exposed
      state.modal = null
      render()
      if (res?.error) toast("err", res.error)
      else toast("ok", t("settingsSaved"))
    } catch (e) {
      toast("err", t("settingsSaveFailed", { msg: e.message }))
      if (btn) {
        btn.disabled = false
        btn.textContent = t("save")
      }
    }
  }

  // Monochrome icons are inlined so they follow currentColor and never rely on
  // CSS mask URLs (which can fail inside the Magpie page frame).
  const MONO_SVG = {
    opencode: { viewBox: "0 0 24 24", body: `<path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"></path>` },
    grok: { viewBox: "0 0 24 24", body: `<path d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"></path>` },
    openai: { viewBox: "0 0 24 24", body: `<path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"></path>` },
    kimi: { viewBox: "0 0 24 24", body: `<path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"></path><path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"></path>` },
    mimocode: { viewBox: "10 28 108 72", body: `<g><path d="M26.74,43.69l8.75-10.85h-4.72l-6.45,7.96-6.45-7.96h-4.72l8.75,10.85.03.04-9.11,11.24h5.03l6.46-8.26,6.46,8.26h5.03l-9.11-11.24.03-.04ZM39.75,30.35c-1.52,0-2.51,1.12-2.51,2.48s.99,2.48,2.51,2.48,2.51-1.12,2.51-2.48-.99-2.48-2.51-2.48ZM37.75,54.97h3.99v-17.57h-3.99v17.57ZM60.02,44.36v10.61h-3.99v-1.76c-1.16,1.36-2.93,2.19-5.67,2.19-1.26,0-5.49-.72-5.96-4.97-.45-4.06,2.9-6.78,9.17-6.78h2.45c0-2.16-.99-3.48-3.68-3.53-2.19-.04-4.02.82-5.37,2l-1.57-3.01c2.04-1.77,5.29-2.81,8.68-2.39,5.56.68,5.94,5.28,5.94,7.63ZM56.02,46.94h-1.95c-4.21,0-5.8,1.35-5.65,2.89.14,1.5,1.51,2.16,3.18,2.16,2.85,0,4.42-2.79,4.42-4.55v-.49ZM80.1,46.12c0,5.15-3.52,9.38-8.92,9.38s-8.92-4.24-8.92-9.38,3.52-9.38,8.92-9.38,8.92,4.24,8.92,9.38ZM76.11,46.12c0-3.66-2.17-5.81-4.93-5.81s-4.93,2.15-4.93,5.81,2.17,5.81,4.93,5.81,4.93-2.15,4.93-5.81ZM110.58,54.97h3.99v-17.57h-3.99v17.57ZM112.57,30.35c-1.52,0-2.51,1.12-2.51,2.48s.99,2.48,2.51,2.48,2.51-1.12,2.51-2.48-.99-2.48-2.51-2.48ZM101.27,36.63c-2.49,0-4.31,1.03-5.3,3.2-.94-2.32-2.89-3.2-4.78-3.2-1.71,0-3.97.77-4.73,2.82v-2.05h-3.91v17.57h3.99v-10.47c0-1.29.42-4.19,3.17-4.19s3.21,2.89,3.21,4.19v10.47h3.99v-10.47c0-1.29.42-4.19,3.21-4.19s3.17,2.89,3.17,4.19v10.47h3.99v-11.42c0-4.58-2.74-6.92-6.03-6.92Z"/><g><path d="M44.57,75.97v19.37c0,1.07-.87,1.93-1.93,1.93s-1.93-.87-1.93-1.93v-19.37c0-1.07.87-1.93,1.93-1.93s1.93.87,1.93,1.93Z"/><path d="M14.77,82.82h0c-1.07,0-1.93.87-1.93,1.93v10.6c0,1.07.87,1.93,1.93,1.93h0c1.07,0,1.93-.87,1.93-1.93v-10.6c0-1.07-.87-1.93-1.93-1.93Z"/><path d="M36.6,75.77s0-.05-.01-.08c0-.04,0-.07-.02-.11,0-.03-.01-.06-.02-.09,0-.03-.01-.06-.02-.09,0-.03-.02-.06-.03-.09-.01-.03-.02-.06-.03-.09-.01-.03-.03-.05-.04-.08-.01-.03-.03-.06-.04-.09-.01-.03-.03-.05-.04-.08-.02-.03-.03-.06-.05-.09-.02-.03-.04-.05-.06-.08-.02-.02-.03-.05-.05-.07-.04-.05-.08-.1-.13-.14h0s-.09-.09-.14-.13c-.02-.02-.05-.03-.07-.05-.03-.02-.05-.04-.08-.06-.03-.02-.05-.03-.08-.05-.03-.02-.05-.03-.08-.05-.03-.01-.06-.03-.09-.04-.03-.01-.06-.03-.09-.04-.03-.01-.06-.02-.08-.03-.03-.01-.06-.02-.1-.03-.03,0-.06-.01-.08-.02-.03,0-.07-.02-.1-.02-.03,0-.06,0-.09-.01-.03,0-.06-.01-.1-.01-.05,0-.11,0-.16,0,0,0-.02,0-.03,0-.01,0-.02,0-.03,0-.05,0-.11,0-.16,0-.03,0-.07,0-.1.01-.03,0-.06,0-.09.01-.04,0-.07.02-.11.03-.03,0-.05.01-.08.02-.03.01-.07.02-.1.04-.03,0-.05.02-.08.03-.03.01-.06.03-.09.04-.03.01-.05.02-.08.04-.03.02-.06.03-.09.05-.02.01-.05.03-.07.04-.03.02-.06.05-.1.07-.02.01-.04.03-.06.04-.05.04-.1.08-.14.13l-8.59,8.59-8.59-8.59c-.75-.75-1.98-.75-2.73,0h0c-.75.75-.75,1.98,0,2.73l9.96,9.96c.76.76,1.98.76,2.73,0l6.66-6.66v14.73c0,1.07.87,1.93,1.93,1.93s1.93-.87,1.93-1.93v-19.39c0-.06,0-.13,0-.19Z"/><path d="M50.6,82.82c-1.07,0-1.93.87-1.93,1.93v10.6c0,1.07.87,1.93,1.93,1.93s1.93-.87,1.93-1.93v-10.6c0-1.07-.87-1.93-1.93-1.93Z"/><path d="M72.44,75.77s0-.05-.01-.08c0-.04,0-.07-.02-.11,0-.03-.01-.06-.02-.09,0-.03-.01-.06-.02-.09,0-.03-.02-.06-.03-.09-.01-.03-.02-.06-.03-.09-.01-.03-.03-.05-.04-.08-.01-.03-.03-.06-.04-.09-.01-.03-.03-.05-.04-.08-.02-.03-.03-.06-.05-.09-.02-.03-.04-.05-.06-.08-.02-.02-.03-.05-.05-.07-.04-.05-.08-.1-.13-.14h0s-.09-.09-.14-.13c-.02-.02-.05-.03-.07-.05-.03-.02-.05-.04-.08-.06-.03-.02-.05-.03-.08-.05-.03-.02-.05-.03-.08-.05-.03-.01-.06-.03-.09-.04-.03-.01-.06-.03-.09-.04-.03-.01-.06-.02-.08-.03-.03-.01-.06-.02-.1-.03-.03,0-.05-.01-.08-.02-.03,0-.07-.02-.1-.02-.03,0-.06,0-.09-.01-.03,0-.06-.01-.1-.01-.05,0-.11,0-.16,0,0,0-.02,0-.03,0h0s-.02,0-.03,0c-.05,0-.11,0-.16,0-.03,0-.07,0-.1.01-.03,0-.06,0-.09.01-.04,0-.07.02-.11.03-.03,0-.05.01-.08.02-.03.01-.07.02-.1.04-.03,0-.05.02-.08.03-.03.01-.06.03-.09.04-.03.01-.05.02-.08.04-.03.02-.06.03-.09.05-.02.01-.05.03-.07.04-.03.02-.06.05-.1.07-.02.01-.04.03-.06.04-.05.04-.1.08-.14.13l-8.59,8.59-8.59-8.59c-.75-.75-1.98-.75-2.73,0h0c-.75.75-.75,1.98,0,2.73l9.96,9.96c.76.76,1.98.76,2.73,0l6.66-6.66v14.73c0,1.07.87,1.93,1.93,1.93h0c1.07,0,1.93-.87,1.93-1.93v-19.39c0-.06,0-.13,0-.19Z"/><path d="M90.74,92.98c-3.04,1.46-6.8.89-9.27-1.57-2.46-2.46-3.03-6.22-1.57-9.27.4-.83.14-1.82-.6-2.37h0c-.98-.74-2.39-.38-2.92.73-2.13,4.49-1.28,10.02,2.34,13.65s9.16,4.48,13.65,2.34c1.11-.53,1.46-1.94.73-2.92-.55-.73-1.54-.99-2.37-.6Z"/><path d="M95.7,77.18c-3.63-3.63-9.16-4.48-13.65-2.34-1.11.53-1.46,1.94-.73,2.92.55.73,1.54.99,2.37.6,3.04-1.46,6.8-.89,9.27,1.57,2.46,2.46,3.03,6.22,1.57,9.27-.4.83-.14,1.82.6,2.37.98.74,2.39.38,2.92-.73,2.13-4.49,1.28-10.02-2.34-13.65Z"/></g></g>` },
    stepfun: { viewBox: "0 0 24 24", body: `<path d="M12 0C5.372 0 0 5.372 0 12s5.372 12 12 12 12-5.372 12-12S18.628 0 12 0zM8.762 19.614H4.376v-4.386h4.386v4.386zm5.423 0H9.798v-4.386h4.387v4.386zm0-5.42H9.798V9.81h4.387v4.386zm0-5.418H9.798V4.39h4.387v4.386zm5.422-.004h-4.386V4.386h4.386v4.386z"></path>` },
    xai: { viewBox: "0 0 24 24", body: `<path d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"></path>` },
  }

  // Colour/agent icons embedded as data URLs so the page needs no icon files.
  const COLOR_SVG = {
    claude: "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==",
    codex: "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNMTkuNTAzIDBINC40OTZBNC40OTYgNC40OTYgMCAwMDAgNC40OTZ2MTUuMDA3QTQuNDk2IDQuNDk2IDAgMDA0LjQ5NiAyNGgxNS4wMDdBNC40OTYgNC40OTYgMCAwMDI0IDE5LjUwM1Y0LjQ5NkE0LjQ5NiA0LjQ5NiAwIDAwMTkuNTAzIDB6IiBmaWxsPSIjZmZmIj48L3BhdGg+PHBhdGggZD0iTTkuMDY0IDMuMzQ0YTQuNTc4IDQuNTc4IDAgMDEyLjI4NS0uMzEyYzEgLjExNSAxLjg5MS41NCAyLjY3MyAxLjI3NS4wMS4wMS4wMjQuMDE3LjAzNy4wMjFhLjA5LjA5IDAgMDAuMDQzIDAgNC41NSA0LjU1IDAgMDEzLjA0Ni4yNzVsLjA0Ny4wMjIuMTE2LjA1N2E0LjU4MSA0LjU4MSAwIDAxMi4xODggMi4zOTljLjIwOS41MS4zMTMgMS4wNDEuMzE1IDEuNTk1YTQuMjQgNC4yNCAwIDAxLS4xMzQgMS4yMjMuMTIzLjEyMyAwIDAwLjAzLjExNWMuNTk0LjYwNy45ODggMS4zMyAxLjE4MyAyLjE3LjI4OSAxLjQyNS0uMDA3IDIuNzEtLjg4NyAzLjg1NGwtLjEzNi4xNjZhNC41NDggNC41NDggMCAwMS0yLjIwMSAxLjM4OC4xMjMuMTIzIDAgMDAtLjA4MS4wNzZjLS4xOTEuNTUxLS4zODMgMS4wMjMtLjc0IDEuNDk0LS45IDEuMTg3LTIuMjIyIDEuODQ2LTMuNzExIDEuODM4LTEuMTg3LS4wMDYtMi4yMzktLjQ0LTMuMTU3LTEuMzAyYS4xMDcuMTA3IDAgMDAtLjEwNS0uMDI0Yy0uMzg4LjEyNS0uNzguMTQzLTEuMjA0LjEzOGE0LjQ0MSA0LjQ0MSAwIDAxLTEuOTQ1LS40NjYgNC41NDQgNC41NDQgMCAwMS0xLjYxLTEuMzM1Yy0uMTUyLS4yMDItLjMwMy0uMzkyLS40MTQtLjYxN2E1LjgxIDUuODEgMCAwMS0uMzctLjk2MSA0LjU4MiA0LjU4MiAwIDAxLS4wMTQtMi4yOTguMTI0LjEyNCAwIDAwLjAwNi0uMDU2LjA4NS4wODUgMCAwMC0uMDI3LS4wNDggNC40NjcgNC40NjcgMCAwMS0xLjAzNC0xLjY1MSAzLjg5NiAzLjg5NiAwIDAxLS4yNTEtMS4xOTIgNS4xODkgNS4xODkgMCAwMS4xNDEtMS42Yy4zMzctMS4xMTIuOTgyLTEuOTg1IDEuOTMzLTIuNjE4LjIxMi0uMTQxLjQxMy0uMjUxLjYwMS0uMzMuMjE1LS4wODkuNDMtLjE2NC42NDYtLjIyN2EuMDk4LjA5OCAwIDAwLjA2NS0uMDY2IDQuNTEgNC41MSAwIDAxLjgyOS0xLjYxNSA0LjUzNSA0LjUzNSAwIDAxMS44MzctMS4zODh6bTMuNDgyIDEwLjU2NWEuNjM3LjYzNyAwIDAwMCAxLjI3MmgzLjYzNmEuNjM3LjYzNyAwIDEwMC0xLjI3MmgtMy42MzZ6TTguNDYyIDkuMjNhLjYzNy42MzcgMCAwMC0xLjEwNi42MzFsMS4yNzIgMi4yMjQtMS4yNjYgMi4xMzZhLjYzNi42MzYgMCAxMDEuMDk1LjY0OWwxLjQ1NC0yLjQ1NWEuNjM2LjYzNiAwIDAwLjAwNS0uNjRMOC40NjIgOS4yM3oiIGZpbGw9InVybCgjbG9iZS1pY29ucy1jb2RleC1fUl8wXykiPjwvcGF0aD48ZGVmcz48bGluZWFyR3JhZGllbnQgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGlkPSJsb2JlLWljb25zLWNvZGV4LV9SXzBfIiB4MT0iMTIiIHgyPSIxMiIgeTE9IjMiIHkyPSIyMSI+PHN0b3Agc3RvcC1jb2xvcj0iI0IxQTdGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iLjUiIHN0b3AtY29sb3I9IiM3QTlERkYiPjwvc3RvcD48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMzOTQxRkYiPjwvc3RvcD48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48L3N2Zz4=",
    dsh: "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkRlZXBTZWVrPC90aXRsZT48cGF0aCBkPSJNMjMuNzQ4IDQuNDgyYy0uMjU0LS4xMjQtLjM2NC4xMTMtLjUxMi4yMzQtLjA1MS4wMzktLjA5NC4wOS0uMTM3LjEzNi0uMzcyLjM5Ny0uODA2LjY1Ny0xLjM3My42MjYtLjgyOS0uMDQ2LTEuNTM3LjIxNC0yLjE2My44NDgtLjEzMy0uNzgyLS41NzUtMS4yNDgtMS4yNDctMS41NDgtLjM1Mi0uMTU2LS43MDgtLjMxMS0uOTU1LS42NS0uMTcyLS4yNDEtLjIxOS0uNTEtLjMwNS0uNzc0LS4wNTUtLjE2LS4xMS0uMzIzLS4yOTMtLjM1LS4yLS4wMzEtLjI3OC4xMzYtLjM1Ni4yNzYtLjMxMy41NzItLjQzNCAxLjIwMi0uNDIyIDEuODQuMDI3IDEuNDM2LjYzMyAyLjU4IDEuODM4IDMuMzkzLjEzNy4wOTMuMTcyLjE4Ny4xMjkuMzIzLS4wODIuMjgtLjE4LjU1Mi0uMjY2LjgzMy0uMDU1LjE3OS0uMTM3LjIxNy0uMzI5LjE0YTUuNTI2IDUuNTI2IDAgMDEtMS43MzYtMS4xOGMtLjg1Ny0uODI4LTEuNjMxLTEuNzQyLTIuNTk3LTIuNDU4YTExLjM2NSAxMS4zNjUgMCAwMC0uNjg5LS40NzFjLS45ODUtLjk1Ny4xMy0xLjc0My4zODgtMS44MzYuMjctLjA5OC4wOTMtLjQzMi0uNzc5LS40MjgtLjg3Mi4wMDQtMS42Ny4yOTUtMi42ODcuNjg0YTMuMDU1IDMuMDU1IDAgMDEtLjQ2NS4xMzcgOS41OTcgOS41OTcgMCAwMC0yLjg4My0uMTAyYy0xLjg4NS4yMS0zLjM5IDEuMTAyLTQuNDk3IDIuNjIzQy4wODIgOC42MDYtLjIzMSAxMC42ODQuMTUyIDEyLjg1Yy40MDMgMi4yODQgMS41NjkgNC4xNzUgMy4zNiA1LjY1MyAxLjg1OCAxLjUzMyAzLjk5NyAyLjI4NCA2LjQzOCAyLjE0IDEuNDgyLS4wODUgMy4xMzMtLjI4NCA0Ljk5NC0xLjg2LjQ3LjIzNC45NjIuMzI3IDEuNzguMzk3LjYzLjA1OSAxLjIzNi0uMDMgMS43MDUtLjEyOC43MzUtLjE1Ni42ODQtLjgzNy40MTktLjk2MS0yLjE1NS0xLjAwNC0xLjY4Mi0uNTk1LTIuMTEzLS45MjYgMS4wOTYtMS4yOTYgMi43NDYtMi42NDIgMy4zOTItNy4wMDMuMDUtLjM0Ny4wMDctLjU2NSAwLS44NDUtLjAwNC0uMTcuMDM1LS4yMzcuMjMtLjI1NmE0LjE3MyA0LjE3MyAwIDAwMS41NDUtLjQ3NWMxLjM5Ni0uNzYzIDEuOTYtMi4wMTUgMi4wOTMtMy41MTcuMDItLjIzLS4wMDQtLjQ2Ny0uMjQ3LS41ODh6TTExLjU4MSAxOGMtMi4wODktMS42NDItMy4xMDItMi4xODMtMy41Mi0yLjE2LS4zOTIuMDI0LS4zMjEuNDcxLS4yMzUuNzYzLjA5LjI4OC4yMDcuNDg2LjM3MS43MzkuMTE0LjE2Ny4xOTIuNDE2LS4xMTMuNjAzLS42NzMuNDE2LTEuODQyLS4xNC0xLjg5Ny0uMTY3LTEuMzYxLS44MDItMi41LTEuODYtMy4zMDEtMy4zMDctLjc3NC0xLjM5My0xLjIyNC0yLjg4Ny0xLjI5OC00LjQ4Mi0uMDItLjM4Ni4wOTMtLjUyMi40NzctLjU5MmE0LjY5NiA0LjY5NiAwIDAxMS41MjktLjAzOWMyLjEzMi4zMTIgMy45NDYgMS4yNjUgNS40NjggMi43NzQuODY4Ljg2IDEuNTI1IDEuODg3IDIuMjAyIDIuODkxLjcyIDEuMDY2IDEuNDk0IDIuMDgyIDIuNDggMi45MTQuMzQ4LjI5Mi42MjUuNTE0Ljg5MS42NzctLjgwMi4wOS0yLjE0LjExLTMuMDU0LS42MTR6bTEtNi40NGEuMzA2LjMwNiAwIDAxLjQxNS0uMjg3LjMwMi4zMDIgMCAwMS4yLjI4OC4zMDYuMzA2IDAgMDEtLjMxLjMwNy4zMDMuMzAzIDAgMDEtLjMwNC0uMzA4em0zLjExIDEuNTk2Yy0uMi4wODEtLjM5OS4xNTEtLjU5LjE2YTEuMjQ1IDEuMjQ1IDAgMDEtLjc5OC0uMjU0Yy0uMjc0LS4yMy0uNDctLjM1OC0uNTUyLS43NThhMS43MyAxLjczIDAgMDEuMDE2LS41ODhjLjA3LS4zMjctLjAwOC0uNTM3LS4yMzktLjcyNy0uMTg3LS4xNTYtLjQyNi0uMTk5LS42ODgtLjE5OWEuNTU5LjU1OSAwIDAxLS4yNTQtLjA3OGMtLjExLS4wNTQtLjItLjE5LS4xMTQtLjM1OC4wMjgtLjA1NC4xNi0uMTg2LjE5Mi0uMjEuMzU2LS4yMDIuNzY3LS4xMzYgMS4xNDYuMDE2LjM1Mi4xNDQuNjE4LjQwOCAxLjAwMS43ODIuMzkxLjQ1MS40NjIuNTc2LjY4NS45MTQuMTc2LjI2NS4zMzYuNTM3LjQ0NS44NDguMDY3LjE5NS0uMDE5LjM1NC0uMjUuNDUyeiIgZmlsbD0iIzRENkJGRSI+PC9wYXRoPjwvc3ZnPg==",
    "claude-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZTwvdGl0bGU+PHBhdGggZD0iTTQuNzA5IDE1Ljk1NWw0LjcyLTIuNjQ3LjA4LS4yMy0uMDgtLjEyOEg5LjJsLS43OS0uMDQ4LTIuNjk4LS4wNzMtMi4zMzktLjA5Ny0yLjI2Ni0uMTIyLS41NzEtLjEyMUwwIDExLjc4NGwuMDU1LS4zNTIuNDgtLjMyMS42ODYuMDYgMS41Mi4xMDMgMi4yNzguMTU4IDEuNjUyLjA5NyAyLjQ0OS4yNTVoLjM4OWwuMDU1LS4xNTctLjEzNC0uMDk4LS4xMDMtLjA5Ny0yLjM1OC0xLjU5Ni0yLjU1Mi0xLjY4OC0xLjMzNi0uOTcyLS43MjQtLjQ5MS0uMzY0LS40NjItLjE1OC0xLjAwOC42NTYtLjcyMi44ODEuMDYuMjI1LjA2MS44OTMuNjg2IDEuOTA4IDEuNDc2IDIuNDkxIDEuODMzLjM2NS4zMDQuMTQ1LS4xMDMuMDE5LS4wNzMtLjE2NC0uMjc0LTEuMzU1LTIuNDQ2LTEuNDQ2LTIuNDktLjY0NC0xLjAzMi0uMTctLjYxOWEyLjk3IDIuOTcgMCAwMS0uMTA0LS43MjlMNi4yODMuMTM0IDYuNjk2IDBsLjk5Ni4xMzQuNDIuMzY0LjYyIDEuNDE0IDEuMDAyIDIuMjI5IDEuNTU1IDMuMDMuNDU2Ljg5OC4yNDMuODMyLjA5MS4yNTVoLjE1OFY5LjAxbC4xMjgtMS43MDYuMjM3LTIuMDk1LjIzLTIuNjk1LjA4LS43Ni4zNzYtLjkxLjc0Ny0uNDkyLjU4NC4yOC40OC42ODUtLjA2Ny40NDQtLjI4NiAxLjg1MS0uNTU5IDIuOTAzLS4zNjQgMS45NDJoLjIxMmwuMjQzLS4yNDIuOTg1LTEuMzA2IDEuNjUyLTIuMDY0LjczLS44Mi44NS0uOTA0LjU0Ny0uNDMxaDEuMDMzbC43NiAxLjEyOS0uMzQgMS4xNjYtMS4wNjQgMS4zNDctLjg4MSAxLjE0Mi0xLjI2NCAxLjctLjc5IDEuMzYuMDczLjExLjE4OC0uMDIgMi44NTYtLjYwNiAxLjU0My0uMjggMS44NDEtLjMxNS44MzMuMzg4LjA5MS4zOTUtLjMyOC44MDctMS45NjkuNDg2LTIuMzA5LjQ2Mi0zLjQzOS44MTMtLjA0Mi4wMy4wNDkuMDYxIDEuNTQ5LjE0Ni42NjIuMDM2aDEuNjIybDMuMDIuMjI1Ljc5LjUyMi40NzQuNjM4LS4wNzkuNDg1LTEuMjE1LjYyLTEuNjQtLjM4OS0zLjgyOS0uOTEtMS4zMTItLjMyOWgtLjE4MnYuMTFsMS4wOTMgMS4wNjggMi4wMDYgMS44MSAyLjUwOSAyLjMzLjEyNy41NzgtLjMyMi40NTUtLjM0LS4wNDktMi4yMDUtMS42NTctLjg1MS0uNzQ3LTEuOTI2LTEuNjJoLS4xMjh2LjE3bC40NDQuNjQ5IDIuMzQ1IDMuNTIxLjEyMiAxLjA4LS4xNy4zNTMtLjYwOC4yMTMtLjY2OC0uMTIyLTEuMzc0LTEuOTI1LTEuNDE1LTIuMTY3LTEuMTQzLTEuOTQzLS4xNC4wOC0uNjc0IDcuMjU0LS4zMTYuMzctLjcyOS4yOC0uNjA3LS40NjEtLjMyMi0uNzQ3LjMyMi0xLjQ3Ni4zODktMS45MjQuMzE1LTEuNTMuMjg2LTEuOS4xNy0uNjMyLS4wMTItLjA0Mi0uMTQuMDE4LTEuNDM0IDEuOTY3LTIuMTggMi45NDUtMS43MjYgMS44NDUtLjQxNC4xNjQtLjcxNy0uMzcuMDY3LS42NjIuNDAxLS41ODkgMi4zODgtMy4wMzYgMS40NC0xLjg4Mi45My0xLjA4Ni0uMDA2LS4xNThoLS4wNTVMNC4xMzIgMTguNTZsLTEuMTMuMTQ2LS40ODctLjQ1Ni4wNjEtLjc0Ni4yMzEtLjI0MyAxLjkwOC0xLjMxMi0uMDA2LjAwNnoiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0ibm9uemVybyI+PC9wYXRoPjwvc3ZnPg==",
    "deepseek-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkRlZXBTZWVrPC90aXRsZT48cGF0aCBkPSJNMjMuNzQ4IDQuNDgyYy0uMjU0LS4xMjQtLjM2NC4xMTMtLjUxMi4yMzQtLjA1MS4wMzktLjA5NC4wOS0uMTM3LjEzNi0uMzcyLjM5Ny0uODA2LjY1Ny0xLjM3My42MjYtLjgyOS0uMDQ2LTEuNTM3LjIxNC0yLjE2My44NDgtLjEzMy0uNzgyLS41NzUtMS4yNDgtMS4yNDctMS41NDgtLjM1Mi0uMTU2LS43MDgtLjMxMS0uOTU1LS42NS0uMTcyLS4yNDEtLjIxOS0uNTEtLjMwNS0uNzc0LS4wNTUtLjE2LS4xMS0uMzIzLS4yOTMtLjM1LS4yLS4wMzEtLjI3OC4xMzYtLjM1Ni4yNzYtLjMxMy41NzItLjQzNCAxLjIwMi0uNDIyIDEuODQuMDI3IDEuNDM2LjYzMyAyLjU4IDEuODM4IDMuMzkzLjEzNy4wOTMuMTcyLjE4Ny4xMjkuMzIzLS4wODIuMjgtLjE4LjU1Mi0uMjY2LjgzMy0uMDU1LjE3OS0uMTM3LjIxNy0uMzI5LjE0YTUuNTI2IDUuNTI2IDAgMDEtMS43MzYtMS4xOGMtLjg1Ny0uODI4LTEuNjMxLTEuNzQyLTIuNTk3LTIuNDU4YTExLjM2NSAxMS4zNjUgMCAwMC0uNjg5LS40NzFjLS45ODUtLjk1Ny4xMy0xLjc0My4zODgtMS44MzYuMjctLjA5OC4wOTMtLjQzMi0uNzc5LS40MjgtLjg3Mi4wMDQtMS42Ny4yOTUtMi42ODcuNjg0YTMuMDU1IDMuMDU1IDAgMDEtLjQ2NS4xMzcgOS41OTcgOS41OTcgMCAwMC0yLjg4My0uMTAyYy0xLjg4NS4yMS0zLjM5IDEuMTAyLTQuNDk3IDIuNjIzQy4wODIgOC42MDYtLjIzMSAxMC42ODQuMTUyIDEyLjg1Yy40MDMgMi4yODQgMS41NjkgNC4xNzUgMy4zNiA1LjY1MyAxLjg1OCAxLjUzMyAzLjk5NyAyLjI4NCA2LjQzOCAyLjE0IDEuNDgyLS4wODUgMy4xMzMtLjI4NCA0Ljk5NC0xLjg2LjQ3LjIzNC45NjIuMzI3IDEuNzguMzk3LjYzLjA1OSAxLjIzNi0uMDMgMS43MDUtLjEyOC43MzUtLjE1Ni42ODQtLjgzNy40MTktLjk2MS0yLjE1NS0xLjAwNC0xLjY4Mi0uNTk1LTIuMTEzLS45MjYgMS4wOTYtMS4yOTYgMi43NDYtMi42NDIgMy4zOTItNy4wMDMuMDUtLjM0Ny4wMDctLjU2NSAwLS44NDUtLjAwNC0uMTcuMDM1LS4yMzcuMjMtLjI1NmE0LjE3MyA0LjE3MyAwIDAwMS41NDUtLjQ3NWMxLjM5Ni0uNzYzIDEuOTYtMi4wMTUgMi4wOTMtMy41MTcuMDItLjIzLS4wMDQtLjQ2Ny0uMjQ3LS41ODh6TTExLjU4MSAxOGMtMi4wODktMS42NDItMy4xMDItMi4xODMtMy41Mi0yLjE2LS4zOTIuMDI0LS4zMjEuNDcxLS4yMzUuNzYzLjA5LjI4OC4yMDcuNDg2LjM3MS43MzkuMTE0LjE2Ny4xOTIuNDE2LS4xMTMuNjAzLS42NzMuNDE2LTEuODQyLS4xNC0xLjg5Ny0uMTY3LTEuMzYxLS44MDItMi41LTEuODYtMy4zMDEtMy4zMDctLjc3NC0xLjM5My0xLjIyNC0yLjg4Ny0xLjI5OC00LjQ4Mi0uMDItLjM4Ni4wOTMtLjUyMi40NzctLjU5MmE0LjY5NiA0LjY5NiAwIDAxMS41MjktLjAzOWMyLjEzMi4zMTIgMy45NDYgMS4yNjUgNS40NjggMi43NzQuODY4Ljg2IDEuNTI1IDEuODg3IDIuMjAyIDIuODkxLjcyIDEuMDY2IDEuNDk0IDIuMDgyIDIuNDggMi45MTQuMzQ4LjI5Mi42MjUuNTE0Ljg5MS42NzctLjgwMi4wOS0yLjE0LjExLTMuMDU0LS42MTR6bTEtNi40NGEuMzA2LjMwNiAwIDAxLjQxNS0uMjg3LjMwMi4zMDIgMCAwMS4yLjI4OC4zMDYuMzA2IDAgMDEtLjMxLjMwNy4zMDMuMzAzIDAgMDEtLjMwNC0uMzA4em0zLjExIDEuNTk2Yy0uMi4wODEtLjM5OS4xNTEtLjU5LjE2YTEuMjQ1IDEuMjQ1IDAgMDEtLjc5OC0uMjU0Yy0uMjc0LS4yMy0uNDctLjM1OC0uNTUyLS43NThhMS43MyAxLjczIDAgMDEuMDE2LS41ODhjLjA3LS4zMjctLjAwOC0uNTM3LS4yMzktLjcyNy0uMTg3LS4xNTYtLjQyNi0uMTk5LS42ODgtLjE5OWEuNTU5LjU1OSAwIDAxLS4yNTQtLjA3OGMtLjExLS4wNTQtLjItLjE5LS4xMTQtLjM1OC4wMjgtLjA1NC4xNi0uMTg2LjE5Mi0uMjEuMzU2LS4yMDIuNzY3LS4xMzYgMS4xNDYuMDE2LjM1Mi4xNDQuNjE4LjQwOCAxLjAwMS43ODIuMzkxLjQ1MS40NjIuNTc2LjY4NS45MTQuMTc2LjI2NS4zMzYuNTM3LjQ0NS44NDguMDY3LjE5NS0uMDE5LjM1NC0uMjUuNDUyeiIgZmlsbD0iIzRENkJGRSI+PC9wYXRoPjwvc3ZnPg==",
    "gemini-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkdlbWluaTwvdGl0bGU+PHBhdGggZD0iTTIwLjYxNiAxMC44MzVhMTQuMTQ3IDE0LjE0NyAwIDAxLTQuNDUtMy4wMDEgMTQuMTExIDE0LjExMSAwIDAxLTMuNjc4LTYuNDUyLjUwMy41MDMgMCAwMC0uOTc1IDAgMTQuMTM0IDE0LjEzNCAwIDAxLTMuNjc5IDYuNDUyIDE0LjE1NSAxNC4xNTUgMCAwMS00LjQ1IDMuMDAxYy0uNjUuMjgtMS4zMTguNTA1LTIuMDAyLjY3OGEuNTAyLjUwMiAwIDAwMCAuOTc1Yy42ODQuMTcyIDEuMzUuMzk3IDIuMDAyLjY3N2ExNC4xNDcgMTQuMTQ3IDAgMDE0LjQ1IDMuMDAxIDE0LjExMiAxNC4xMTIgMCAwMTMuNjc5IDYuNDUzLjUwMi41MDIgMCAwMC45NzUgMGMuMTcyLS42ODUuMzk3LTEuMzUxLjY3Ny0yLjAwM2ExNC4xNDUgMTQuMTQ1IDAgMDEzLjAwMS00LjQ1IDE0LjExMyAxNC4xMTMgMCAwMTYuNDUzLTMuNjc4LjUwMy41MDMgMCAwMDAtLjk3NSAxMy4yNDUgMTMuMjQ1IDAgMDEtMi4wMDMtLjY3OHoiIGZpbGw9IiMzMTg2RkYiPjwvcGF0aD48cGF0aCBkPSJNMjAuNjE2IDEwLjgzNWExNC4xNDcgMTQuMTQ3IDAgMDEtNC40NS0zLjAwMSAxNC4xMTEgMTQuMTExIDAgMDEtMy42NzgtNi40NTIuNTAzLjUwMyAwIDAwLS45NzUgMCAxNC4xMzQgMTQuMTM0IDAgMDEtMy42NzkgNi40NTIgMTQuMTU1IDE0LjE1NSAwIDAxLTQuNDUgMy4wMDFjLS42NS4yOC0xLjMxOC41MDUtMi4wMDIuNjc4YS41MDIuNTAyIDAgMDAwIC45NzVjLjY4NC4xNzIgMS4zNS4zOTcgMi4wMDIuNjc3YTE0LjE0NyAxNC4xNDcgMCAwMTQuNDUgMy4wMDEgMTQuMTEyIDE0LjExMiAwIDAxMy42NzkgNi40NTMuNTAyLjUwMiAwIDAwLjk3NSAwYy4xNzItLjY4NS4zOTctMS4zNTEuNjc3LTIuMDAzYTE0LjE0NSAxNC4xNDUgMCAwMTMuMDAxLTQuNDUgMTQuMTEzIDE0LjExMyAwIDAxNi40NTMtMy42NzguNTAzLjUwMyAwIDAwMC0uOTc1IDEzLjI0NSAxMy4yNDUgMCAwMS0yLjAwMy0uNjc4eiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWdlbWluaS0wLV9SXzBfKSI+PC9wYXRoPjxwYXRoIGQ9Ik0yMC42MTYgMTAuODM1YTE0LjE0NyAxNC4xNDcgMCAwMS00LjQ1LTMuMDAxIDE0LjExMSAxNC4xMTEgMCAwMS0zLjY3OC02LjQ1Mi41MDMuNTAzIDAgMDAtLjk3NSAwIDE0LjEzNCAxNC4xMzQgMCAwMS0zLjY3OSA2LjQ1MiAxNC4xNTUgMTQuMTU1IDAgMDEtNC40NSAzLjAwMWMtLjY1LjI4LTEuMzE4LjUwNS0yLjAwMi42NzhhLjUwMi41MDIgMCAwMDAgLjk3NWMuNjg0LjE3MiAxLjM1LjM5NyAyLjAwMi42NzdhMTQuMTQ3IDE0LjE0NyAwIDAxNC40NSAzLjAwMSAxNC4xMTIgMTQuMTEyIDAgMDEzLjY3OSA2LjQ1My41MDIuNTAyIDAgMDAuOTc1IDBjLjE3Mi0uNjg1LjM5Ny0xLjM1MS42NzctMi4wMDNhMTQuMTQ1IDE0LjE0NSAwIDAxMy4wMDEtNC40NSAxNC4xMTMgMTQuMTEzIDAgMDE2LjQ1My0zLjY3OC41MDMuNTAzIDAgMDAwLS45NzUgMTMuMjQ1IDEzLjI0NSAwIDAxLTIuMDAzLS42Nzh6IiBmaWxsPSJ1cmwoI2xvYmUtaWNvbnMtZ2VtaW5pLTEtX1JfMF8pIj48L3BhdGg+PHBhdGggZD0iTTIwLjYxNiAxMC44MzVhMTQuMTQ3IDE0LjE0NyAwIDAxLTQuNDUtMy4wMDEgMTQuMTExIDE0LjExMSAwIDAxLTMuNjc4LTYuNDUyLjUwMy41MDMgMCAwMC0uOTc1IDAgMTQuMTM0IDE0LjEzNCAwIDAxLTMuNjc5IDYuNDUyIDE0LjE1NSAxNC4xNTUgMCAwMS00LjQ1IDMuMDAxYy0uNjUuMjgtMS4zMTguNTA1LTIuMDAyLjY3OGEuNTAyLjUwMiAwIDAwMCAuOTc1Yy42ODQuMTcyIDEuMzUuMzk3IDIuMDAyLjY3N2ExNC4xNDcgMTQuMTQ3IDAgMDE0LjQ1IDMuMDAxIDE0LjExMiAxNC4xMTIgMCAwMTMuNjc5IDYuNDUzLjUwMi41MDIgMCAwMC45NzUgMGMuMTcyLS42ODUuMzk3LTEuMzUxLjY3Ny0yLjAwM2ExNC4xNDUgMTQuMTQ1IDAgMDEzLjAwMS00LjQ1IDE0LjExMyAxNC4xMTMgMCAwMTYuNDUzLTMuNjc4LjUwMy41MDMgMCAwMDAtLjk3NSAxMy4yNDUgMTMuMjQ1IDAgMDEtMi4wMDMtLjY3OHoiIGZpbGw9InVybCgjbG9iZS1pY29ucy1nZW1pbmktMi1fUl8wXykiPjwvcGF0aD48ZGVmcz48bGluZWFyR3JhZGllbnQgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGlkPSJsb2JlLWljb25zLWdlbWluaS0wLV9SXzBfIiB4MT0iNyIgeDI9IjExIiB5MT0iMTUuNSIgeTI9IjEyIj48c3RvcCBzdG9wLWNvbG9yPSIjMDhCOTYyIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDhCOTYyIiBzdG9wLW9wYWNpdHk9IjAiPjwvc3RvcD48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtZ2VtaW5pLTEtX1JfMF8iIHgxPSI4IiB4Mj0iMTEuNSIgeTE9IjUuNSIgeTI9IjExIj48c3RvcCBzdG9wLWNvbG9yPSIjRjk0NTQzIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRjk0NTQzIiBzdG9wLW9wYWNpdHk9IjAiPjwvc3RvcD48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtZ2VtaW5pLTItX1JfMF8iIHgxPSIzLjUiIHgyPSIxNy41IiB5MT0iMTMuNSIgeTI9IjEyIj48c3RvcCBzdG9wLWNvbG9yPSIjRkFCQzEyIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNDYiIHN0b3AtY29sb3I9IiNGQUJDMTIiIHN0b3Atb3BhY2l0eT0iMCI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==",
    "minimax-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPk1pbmltYXg8L3RpdGxlPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBpZD0ibG9iZS1pY29ucy1taW5pbWF4LV9SXzBfIiB4MT0iMCUiIHgyPSIxMDAuMTgyJSIgeTE9IjUwLjA1NyUiIHkyPSI1MC4wNTclIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRTIxNjdFIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRkU2MDNDIj48L3N0b3A+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHBhdGggZD0iTTE2LjI3OCAyYzEuMTU2IDAgMi4wOTMuOTI3IDIuMDkzIDIuMDd2MTIuNTAxYS43NC43NCAwIDAwLjc0NC43MDkuNzQuNzQgMCAwMC43NDMtLjcwOVY5LjA5OWEyLjA2IDIuMDYgMCAwMTIuMDcxLTIuMDQ5QTIuMDYgMi4wNiAwIDAxMjQgOS4xdjYuNTYxYS42NDkuNjQ5IDAgMDEtLjY1Mi42NDUuNjQ5LjY0OSAwIDAxLS42NTMtLjY0NVY5LjFhLjc2Mi43NjIgMCAwMC0uNzY2LS43NTguNzYyLjc2MiAwIDAwLS43NjYuNzU4djcuNDcyYTIuMDM3IDIuMDM3IDAgMDEtMi4wNDggMi4wMjYgMi4wMzcgMi4wMzcgMCAwMS0yLjA0OC0yLjAyNnYtMTIuNWEuNzg1Ljc4NSAwIDAwLS43ODgtLjc1My43ODUuNzg1IDAgMDAtLjc4OS43NTJsLS4wMDEgMTUuOTA0QTIuMDM3IDIuMDM3IDAgMDExMy40NDEgMjJhMi4wMzcgMi4wMzcgMCAwMS0yLjA0OC0yLjAyNlYxOC4wNGMwLS4zNTYuMjkyLS42NDUuNjUyLS42NDUuMzYgMCAuNjUyLjI4OS42NTIuNjQ1djEuOTM0YzAgLjI2My4xNDIuNTA2LjM3Mi42MzguMjMuMTMxLjUxNC4xMzEuNzQ0IDBhLjczNC43MzQgMCAwMC4zNzItLjYzOFY0LjA3YzAtMS4xNDMuOTM3LTIuMDcgMi4wOTMtMi4wN3ptLTUuNjc0IDBjMS4xNTYgMCAyLjA5My45MjcgMi4wOTMgMi4wN3YxMS41MjNhLjY0OC42NDggMCAwMS0uNjUyLjY0NS42NDguNjQ4IDAgMDEtLjY1Mi0uNjQ1VjQuMDdhLjc4NS43ODUgMCAwMC0uNzg5LS43OC43ODUuNzg1IDAgMDAtLjc4OS43OHYxNC4wMTNhMi4wNiAyLjA2IDAgMDEtMi4wNyAyLjA0OCAyLjA2IDIuMDYgMCAwMS0yLjA3MS0yLjA0OFY5LjFhLjc2Mi43NjIgMCAwMC0uNzY2LS43NTguNzYyLjc2MiAwIDAwLS43NjYuNzU4djMuOGEyLjA2IDIuMDYgMCAwMS0yLjA3MSAyLjA0OUEyLjA2IDIuMDYgMCAwMTAgMTIuOXYtMS4zNzhjMC0uMzU3LjI5Mi0uNjQ2LjY1Mi0uNjQ2LjM2IDAgLjY1My4yOS42NTMuNjQ2VjEyLjljMCAuNDE4LjM0My43NTcuNzY2Ljc1N3MuNzY2LS4zMzkuNzY2LS43NTdWOS4wOTlhMi4wNiAyLjA2IDAgMDEyLjA3LTIuMDQ4IDIuMDYgMi4wNiAwIDAxMi4wNzEgMi4wNDh2OC45ODRjMCAuNDE5LjM0My43NTguNzY3Ljc1OC40MjMgMCAuNzY2LS4zMzkuNzY2LS43NThWNC4wN2MwLTEuMTQzLjkzNy0yLjA3IDIuMDkzLTIuMDd6IiBmaWxsPSJ1cmwoI2xvYmUtaWNvbnMtbWluaW1heC1fUl8wXykiIGZpbGwtcnVsZT0ibm9uemVybyI+PC9wYXRoPjwvc3ZnPg==",
    "mistral-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPk1pc3RyYWw8L3RpdGxlPjxwYXRoIGQ9Ik0zLjQyOCAzLjRoMy40Mjl2My40MjhIMy40MjhWMy40em0xMy43MTQgMGgzLjQzdjMuNDI4aC0zLjQzVjMuNHoiIGZpbGw9ImdvbGQiPjwvcGF0aD48cGF0aCBkPSJNMy40MjggNi44MjhoNi44NTd2My40MjlIMy40MjlWNi44Mjh6bTEwLjI4NiAwaDYuODU3djMuNDI5aC02Ljg1N1Y2LjgyOHoiIGZpbGw9IiNGRkFGMDAiPjwvcGF0aD48cGF0aCBkPSJNMy40MjggMTAuMjU4aDE3LjE0NHYzLjQyOEgzLjQyOHYtMy40Mjh6IiBmaWxsPSIjRkY4MjA1Ij48L3BhdGg+PHBhdGggZD0iTTMuNDI4IDEzLjY4NmgzLjQyOXYzLjQyOEgzLjQyOHYtMy40Mjh6bTYuODU4IDBoMy40Mjl2My40MjhoLTMuNDI5di0zLjQyOHptNi44NTYgMGgzLjQzdjMuNDI4aC0zLjQzdi0zLjQyOHoiIGZpbGw9IiNGQTUwMEYiPjwvcGF0aD48cGF0aCBkPSJNMCAxNy4xMTRoMTAuMjg2djMuNDI5SDB2LTMuNDI5em0xMy43MTQgMEgyNHYzLjQyOUgxMy43MTR2LTMuNDI5eiIgZmlsbD0iI0UxMDUwMCI+PC9wYXRoPjwvc3ZnPg==",
    "qwen-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPlF3ZW48L3RpdGxlPjxwYXRoIGQ9Ik0xMi42MDQgMS4zNGMuMzkzLjY5Ljc4NCAxLjM4MiAxLjE3NCAyLjA3NWEuMTguMTggMCAwMC4xNTcuMDkxaDUuNTUyYy4xNzQgMCAuMzIyLjExLjQ0Ni4zMjdsMS40NTQgMi41N2MuMTkuMzM3LjI0LjQ3OC4wMjQuODM3LS4yNi40My0uNTEzLjg2NC0uNzYgMS4zbC0uMzY3LjY1OGMtLjEwNi4xOTYtLjIyMy4yOC0uMDQuNTEybDIuNjUyIDQuNjM3Yy4xNzIuMzAxLjExMS40OTQtLjA0My43Ny0uNDM3Ljc4NS0uODgyIDEuNTY0LTEuMzM1IDIuMzQtLjE1OS4yNzItLjM1Mi4zNzUtLjY4LjM3LS43NzctLjAxNi0xLjU1Mi0uMDEtMi4zMjcuMDE2YS4wOTkuMDk5IDAgMDAtLjA4MS4wNSA1NzUuMDk3IDU3NS4wOTcgMCAwMS0yLjcwNSA0Ljc0Yy0uMTY5LjI5My0uMzguMzYzLS43MjUuMzY0LS45OTcuMDAzLTIuMDAyLjAwNC0zLjAxNy4wMDJhLjUzNy41MzcgMCAwMS0uNDY1LS4yNzFsLTEuMzM1LTIuMzIzYS4wOS4wOSAwIDAwLS4wODMtLjA0OUg0Ljk4MmMtLjI4NS4wMy0uNTUzLS4wMDEtLjgwNS0uMDkybC0xLjYwMy0yLjc3YS41NDMuNTQzIDAgMDEtLjAwMi0uNTRsMS4yMDctMi4xMmEuMTk4LjE5OCAwIDAwMC0uMTk3IDU1MC45NTEgNTUwLjk1MSAwIDAxLTEuODc1LTMuMjcybC0uNzktMS4zOTVjLS4xNi0uMzEtLjE3My0uNDk2LjA5NS0uOTY1LjQ2NS0uODEzLjkyNy0xLjYyNSAxLjM4Ny0yLjQzNi4xMzItLjIzNC4zMDQtLjMzNC41ODQtLjMzNWEzMzguMyAzMzguMyAwIDAxMi41ODktLjAwMS4xMjQuMTI0IDAgMDAuMTA3LS4wNjNsMi44MDYtNC44OTVhLjQ4OC40ODggMCAwMS40MjItLjI0NmMuNTI0LS4wMDEgMS4wNTMgMCAxLjU4My0uMDA2TDExLjcwNCAxYy4zNDEtLjAwMy43MjQuMDMyLjkuMzR6bS0zLjQzMi40MDNhLjA2LjA2IDAgMDAtLjA1Mi4wM0w2LjI1NCA2Ljc4OGEuMTU3LjE1NyAwIDAxLS4xMzUuMDc4SDMuMjUzYy0uMDU2IDAtLjA3LjAyNS0uMDQxLjA3NGw1LjgxIDEwLjE1NmMuMDI1LjA0Mi4wMTMuMDYyLS4wMzQuMDYzbC0yLjc5NS4wMTVhLjIxOC4yMTggMCAwMC0uMi4xMTZsLTEuMzIgMi4zMWMtLjA0NC4wNzgtLjAyMS4xMTguMDY4LjExOGw1LjcxNi4wMDhjLjA0NiAwIC4wOC4wMi4xMDQuMDYxbDEuNDAzIDIuNDU0Yy4wNDYuMDgxLjA5Mi4wODIuMTM5IDBsNS4wMDYtOC43Ni43ODMtMS4zODJhLjA1NS4wNTUgMCAwMS4wOTYgMGwxLjQyNCAyLjUzYS4xMjIuMTIyIDAgMDAuMTA3LjA2MmwyLjc2My0uMDJhLjA0LjA0IDAgMDAuMDM1LS4wMi4wNDEuMDQxIDAgMDAwLS4wNGwtMi45LTUuMDg2YS4xMDguMTA4IDAgMDEwLS4xMTNsLjI5My0uNTA3IDEuMTItMS45NzdjLjAyNC0uMDQxLjAxMi0uMDYyLS4wMzUtLjA2Mkg5LjJjLS4wNTkgMC0uMDczLS4wMjYtLjA0My0uMDc3bDEuNDM0LTIuNTA1YS4xMDcuMTA3IDAgMDAwLS4xMTRMOS4yMjUgMS43NzRhLjA2LjA2IDAgMDAtLjA1My0uMDMxem02LjI5IDguMDJjLjA0NiAwIC4wNTguMDIuMDM0LjA2bC0uODMyIDEuNDY1LTIuNjEzIDQuNTg1YS4wNTYuMDU2IDAgMDEtLjA1LjAyOS4wNTguMDU4IDAgMDEtLjA1LS4wMjlMOC40OTggOS44NDFjLS4wMi0uMDM0LS4wMS0uMDUyLjAyOC0uMDU0bC4yMTYtLjAxMiA2LjcyMi0uMDEyeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLXF3ZW4tX1JfMF8pIiBmaWxsLXJ1bGU9Im5vbnplcm8iPjwvcGF0aD48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9ImxvYmUtaWNvbnMtcXdlbi1fUl8wXyIgeDE9IjAlIiB4Mj0iMTAwJSIgeTE9IjAlIiB5Mj0iMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiM2MzM2RTciIHN0b3Atb3BhY2l0eT0iLjg0Ij48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjNkY2OUY3IiBzdG9wLW9wYWNpdHk9Ii44NCI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==",
    "zhipu-color": "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPlpoaXB1PC90aXRsZT48cGF0aCBkPSJNMTEuOTkxIDIzLjUwM2EuMjQuMjQgMCAwMC0uMjQ0LjI0OC4yNC4yNCAwIDAwLjI0NC4yNDkuMjQuMjQgMCAwMC4yNDUtLjI0OS4yNC4yNCAwIDAwLS4yMi0uMjQ3bC0uMDI1LS4wMDF6TTkuNjcxIDUuMzY1YTEuNjk3IDEuNjk3IDAgMDExLjA5OSAyLjEzMmwtLjA3MS4xNzItLjAxNi4wNC0uMDE4LjA1NGMtLjA3LjE2LS4xMDQuMzItLjEwNC40OTgtLjAzNS43MS40NyAxLjI3OSAxLjE4NiAxLjMxNGguMzY2YzEuMzA5LjA1MyAyLjMzOCAxLjE3MyAyLjI4NiAyLjUyMy0uMDUyIDEuMzMyLTEuMTUyIDIuMzgtMi40NzggMi4zMjdoLS4xNzRjLS43MTUuMDE4LTEuMjc0LjY0LTEuMjM5IDEuMzY4IDAgLjEyNC4wMTguMjMuMDUzLjMzNy4yMDkuMzczLjU0LjY1OC45Ni44Ljc1LjIzIDEuNTE3LS4xMjUgMS45LS43ODJsLjAxOC0uMDM1Yy40MDItLjY0IDEuMTctLjk2IDEuOTItLjcxMS44NTQuMjg0IDEuMzc4IDEuMjI2IDEuMDk5IDIuMTY3YTEuNjYxIDEuNjYxIDAgMDEtMi4wNzcgMS4xMDIgMS43MTEgMS43MTEgMCAwMS0uOTA3LS43MTFsLS4wMTctLjAzNWMtLjItLjMyMy0uNDYzLS41OC0uODUxLS43MTFsLS4wNTYtLjAxOGExLjY0NiAxLjY0NiAwIDAwLTEuOTU0Ljc0NiAxLjY2IDEuNjYgMCAwMS0xLjA2NS43NjQgMS42NzcgMS42NzcgMCAwMS0xLjk4OS0xLjI3OWMtLjIwOS0uOTA2LjMzMi0xLjgzIDEuMjU3LTIuMDQzYTEuNTEgMS41MSAwIDAxLjI5Ni0uMDM1aC4wMThjLjY4LS4wNzEgMS4xNTEtLjYyMiAxLjExNi0xLjMzM2ExLjMwNyAxLjMwNyAwIDAwLS4yMjctLjY5MyAyLjUxNSAyLjUxNSAwIDAxLS4zNjYtMS40MDMgMi4zOSAyLjM5IDAgMDEuMzY2LTEuMjA4Yy4xNC0uMTk1LjIxLS40NDQuMjI3LS42OTMuMDE4LS43MS0uNTA2LTEuMjYxLTEuMTg2LTEuMzMybC0uMDctLjAxOGExLjQzIDEuNDMgMCAwMS0uMjk5LS4wN2wtLjA1LS4wMTlhMS43IDEuNyAwIDAxLTEuMDQ3LTIuMTE0IDEuNjggMS42OCAwIDAxMi4wOTQtMS4xMDF6bS01LjU3NSAxMC4xMWMuMjYtLjI2NC42MzktLjM2Ny45OTQtLjI3LjM1NS4wOTYuNjMzLjM3OS43MjguNzQuMDk1LjM2Mi0uMDA3Ljc0OC0uMjY3IDEuMDEzLS40MDIuNDEtMS4wNTMuNDEtMS40NTUgMGExLjA2MiAxLjA2MiAwIDAxMC0xLjQ4MnptMTQuODQ1LS4yOTRjLjM1OS0uMDkuNzM4LjAyNC45OTIuMjk3LjI1NC4yNzQuMzQ0LjY2NS4yMzcgMS4wMjUtLjEwNy4zNi0uMzk2LjYzNC0uNzU2LjcxOC0uNTUxLjEyOC0xLjEtLjIyLTEuMjMtLjc4MWExLjA1IDEuMDUgMCAwMS43NTctMS4yNnptLS4wNjQtNC4zOWMuMzE0LjMyLjQ5Ljc1My40OSAxLjIwNiAwIC40NTItLjE3Ni44ODYtLjQ5IDEuMjA2LS4zMTUuMzItLjc0LjUtMS4xODUuNS0uNDQ0IDAtLjg3LS4xOC0xLjE4NC0uNWExLjcyNyAxLjcyNyAwIDAxMC0yLjQxMiAxLjY1NCAxLjY1NCAwIDAxMi4zNjkgMHptLTExLjI0My4xNjNjLjM2NC40ODQuNDQ3IDEuMTI4LjIxOCAxLjY5MWExLjY2NSAxLjY2NSAwIDAxLTIuMTg4LjkyM2MtLjg1NS0uMzYtMS4yNi0xLjM1OC0uOTA3LTIuMjI4YTEuNjggMS42OCAwIDAxMS4zMy0xLjAzOGMuNTkzLS4wOCAxLjE4My4xNjkgMS41NDcuNjUyem0xMS41NDUtNC4yMjFjLjM2OCAwIC43MDguMi44OTIuNTI0LjE4NC4zMjQuMTg0LjcyNCAwIDEuMDQ4YTEuMDI2IDEuMDI2IDAgMDEtLjg5Mi41MjRjLS41NjggMC0xLjAzLS40Ny0xLjAzLTEuMDQ4IDAtLjU3OS40NjItMS4wNDggMS4wMy0xLjA0OHptLTE0LjM1OCAwYy4zNjggMCAuNzA3LjIuODkxLjUyNC4xODQuMzI0LjE4NC43MjQgMCAxLjA0OGExLjAyNiAxLjAyNiAwIDAxLS44OTEuNTI0Yy0uNTY5IDAtMS4wMy0uNDctMS4wMy0xLjA0OCAwLS41NzkuNDYxLTEuMDQ4IDEuMDMtMS4wNDh6bTEwLjAzMS0xLjQ3NWMuOTI1IDAgMS42NzUuNzY0IDEuNjc1IDEuNzA2cy0uNzUgMS43MDUtMS42NzUgMS43MDUtMS42NzQtLjc2My0xLjY3NC0xLjcwNWMwLS45NDIuNzUtMS43MDYgMS42NzQtMS43MDZ6bS0yLjYyNi0uNjg0Yy4zNjItLjA4Mi42NTMtLjM1Ni43NjEtLjcxOGExLjA2MiAxLjA2MiAwIDAwLS4yMzgtMS4wMjggMS4wMTcgMS4wMTcgMCAwMC0uOTk2LS4yOTRjLS41NDcuMTQtLjg4MS43LS43NTIgMS4yNTcuMTMuNTU4LjY3NS45MDcgMS4yMjUuNzgzem0wIDE2Ljg3NmMuMzU5LS4wODcuNjQ0LS4zNi43NS0uNzJhMS4wNjIgMS4wNjIgMCAwMC0uMjM3LTEuMDE5IDEuMDE4IDEuMDE4IDAgMDAtLjk4NS0uMzAxIDEuMDM3IDEuMDM3IDAgMDAtLjc2Mi43MTdjLS4xMDguMzYxLS4wMTcuNzU0LjIzOSAxLjAyOC4yNDUuMjYzLjYwNi4zNzcuOTUzLjMwNWwuMDQzLS4wMXpNMTcuMTkgMy41YS42MzEuNjMxIDAgMDAuNjI4LS42NGMwLS4zNTUtLjI3OS0uNjQtLjYyOC0uNjRhLjYzMS42MzEgMCAwMC0uNjI4LjY0YzAgLjM1NS4yOC42NC42MjguNjR6bS0xMC4zOCAwYS42MzEuNjMxIDAgMDAuNjI4LS42NGMwLS4zNTUtLjI4LS42NC0uNjI4LS42NGEuNjMxLjYzMSAwIDAwLS42MjguNjRjMCAuMzU1LjI3OS42NC42MjguNjR6bS01LjE4MiA3Ljg1MmEuNjMxLjYzMSAwIDAwLS42MjguNjRjMCAuMzU0LjI4LjYzOS42MjguNjM5YS42My42MyAwIDAwLjYyNy0uNjA2bC4wMDEtLjAzNGEuNjIuNjIgMCAwMC0uNjI4LS42NHptNS4xODIgOS4xM2EuNjMxLjYzMSAwIDAwLS42MjguNjRjMCAuMzU1LjI3OS42NC42MjguNjRhLjYzMS42MzEgMCAwMC42MjgtLjY0YzAtLjM1NS0uMjgtLjY0LS42MjgtLjY0em0xMC4zOC4wMThhLjYzMS42MzEgMCAwMC0uNjI4LjY0YzAgLjM1NS4yOC42NC42MjguNjRhLjYzMS42MzEgMCAwMC42MjgtLjY0YzAtLjM1NS0uMjc5LS42NC0uNjI4LS42NHptNS4xODItOS4xNDhhLjYzMS42MzEgMCAwMC0uNjI4LjY0YzAgLjM1NC4yNzkuNjM5LjYyOC42MzlhLjYzMS42MzEgMCAwMC42MjgtLjY0YzAtLjM1NS0uMjgtLjY0LS42MjgtLjY0em0tLjM4NC00Ljk5MmEuMjQuMjQgMCAwMC4yNDQtLjI0OS4yNC4yNCAwIDAwLS4yNDQtLjI0OS4yNC4yNCAwIDAwLS4yNDQuMjQ5YzAgLjE0Mi4xMjIuMjQ5LjI0NC4yNDl6TTExLjk5MS40OTdhLjI0LjI0IDAgMDAuMjQ1LS4yNDhBLjI0LjI0IDAgMDAxMS45OSAwYS4yNC4yNCAwIDAwLS4yNDQuMjQ5YzAgLjEzMy4xMDguMjM2LjIyMy4yNDdsLjAyMS4wMDF6TTIuMDExIDYuMzZhLjI0LjI0IDAgMDAuMjQ1LS4yNDkuMjQuMjQgMCAwMC0uMjQ0LS4yNDkuMjQuMjQgMCAwMC0uMjQ0LjI0OS4yNC4yNCAwIDAwLjI0NC4yNDl6bTAgMTEuMjYzYS4yNC4yNCAwIDAwLS4yNDMuMjQ4LjI0LjI0IDAgMDAuMjQ0LjI0OS4yNC4yNCAwIDAwLjI0NC0uMjQ5LjI1Mi4yNTIgMCAwMC0uMjQ0LS4yNDh6bTE5Ljk5NS0uMDE4YS4yNC4yNCAwIDAwLS4yNDUuMjQ4LjI0LjI0IDAgMDAuMjQ1LjI1LjI0LjI0IDAgMDAuMjQ0LS4yNS4yNTIuMjUyIDAgMDAtLjI0NC0uMjQ4eiIgZmlsbD0iIzM4NTlGRiIgZmlsbC1ydWxlPSJub256ZXJvIj48L3BhdGg+PC9zdmc+",
  }

  function monoSvg(name, cls = "") {
    const item = MONO_SVG[name]
    if (!item) return ""
    return `<svg class="agent-icon ${cls}" viewBox="${item.viewBox}" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${item.body}</svg>`
  }
  function iconHtml(kind, cls = "") {
    if (MONO_SVG[kind]) return monoSvg(kind, cls)
    const src = COLOR_SVG[kind]
    if (src) return `<img class="agent-icon ${cls}" src="${src}" alt="" draggable="false">`
    return `<span class="agent-icon ${cls}" aria-hidden="true"></span>`
  }

  function sortAgents(list) {
    const order = { claude: 0, codex: 1, opencode: 2, grok: 3, dsh: 4 }
    return [...list].sort((a, b) => {
      const sa = String(a.serverName || "").localeCompare(String(b.serverName || ""))
      if (sa) return sa
      return (order[a.kind] ?? 9) - (order[b.kind] ?? 9)
    })
  }

  function agentsForView() {
    const serverIds = new Set(state.servers.map((s) => s.id))
    return sortAgents(state.exposed.filter((e) => e && serverIds.has(e.serverId)))
  }

  function sideFieldFor(kind) {
    const key = { claude: "effort", codex: "model_reasoning_effort", opencode: "small_model", grok: "effort" }[kind]
    if (!key) return null
    const def = settingsSchemaFor(kind).find((d) => d.key === key)
    if (!def) return null
    return { key, def }
  }

  function sideFieldValue(kind, side, ex) {
    const settings = ex?.desired?.settings && typeof ex.desired.settings === "object" ? ex.desired.settings : {}
    const def = side.def
    const value = Object.hasOwn(settings, side.key) ? settings[side.key] : def.default
    if (def.type === "choice") {
      const opt = (def.options || []).find((o) => String(o.value) === String(value))
      return { value, text: opt ? localized(opt) : value || t("defaultValue") }
    }
    if (def.type === "model") {
      return { value, text: value ? modelLabel(value, kind) : t("defaultValue") }
    }
    return { value, text: value ? String(value) : t("defaultValue") }
  }

  function settingValue(ex, def) {
    const settings = ex?.desired?.settings && typeof ex.desired.settings === "object" ? ex.desired.settings : {}
    return Object.hasOwn(settings, def.key) ? settings[def.key] : def.default
  }

  function settingText(kind, def, value) {
    if (def.type === "choice") {
      const opt = (def.options || []).find((o) => String(o.value) === String(value))
      return opt ? localized(opt) : value || t("defaultValue")
    }
    if (def.type === "model") return value ? modelLabel(value, kind) : t("defaultValue")
    if (def.type === "toggle") return value ? t("on") : t("off")
    return value ? String(value) : t("defaultValue")
  }

  function renderFieldPill(ex, def, cls = "ag-pick") {
    const value = settingValue(ex, def)
    const text = settingText(ex.kind, def, value)
    const label = localized(def)
    const action = def.type === "toggle" ? "toggle-setting" : "open-quick"
    const chev = def.type === "toggle" ? "" : `<span class="chev">›</span>`
    return `<button type="button" class="field ${cls}" data-action="${action}" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}" data-key="${esc(def.key)}" title="${esc(`${label}: ${text}`)}">
      <span class="k">${esc(label)}</span>
      <span class="v${value === def.default || value === "" ? " empty" : ""}">${esc(text)}</span>${chev}
    </button>`
  }

  function renderPrefRow(ex, def) {
    const value = settingValue(ex, def)
    const label = localized(def)
    const hint = localized(def, true)
    let control = ""
    if (def.type === "toggle") {
      control = `<button type="button" class="lib-switch ${value ? "on" : ""}" role="switch" aria-checked="${value ? "true" : "false"}" data-action="pref-toggle" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}" data-key="${esc(def.key)}" title="${esc(label)}"><i></i></button>`
    } else if (def.type === "choice") {
      const opts = (def.options || []).map((o) => `<option value="${esc(o.value)}" ${String(value) === String(o.value) ? "selected" : ""}>${esc(localized(o))}</option>`).join("")
      control = `<select class="set-field" data-pref-key="${esc(def.key)}" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}">${opts}</select>`
    } else if (def.type === "model") {
      control = renderFieldPill(ex, def, "ag-pick pref-pick")
    } else {
      control = `<input class="set-field" type="text" data-pref-key="${esc(def.key)}" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}" value="${esc(value)}" autocomplete="off">`
    }
    return `<div class="row pref pref-row">
      <div class="who"><div class="name">${esc(label)}</div>${hint ? `<div class="sub">${esc(hint)}</div>` : ""}</div>
      <div class="val">${control}</div>
    </div>`
  }

  function renderDetails(ex, server, meta) {
    const kind = ex.kind
    const defs = settingsSchemaFor(kind)
    const byKey = new Map(defs.map((d) => [d.key, d]))
    const kv = (label, ...content) => `<div class="ag-kv"><div class="ag-k">${esc(label)}</div><div class="ag-v">${content.join("")}</div></div>`
    const line = (...parts) => `<div class="ag-vl">${parts.join("")}</div>`
    const parts = []
    const addr = `${server.user ? server.user + "@" : ""}${server.host}${server.port ? ":" + server.port : ""}`
    parts.push(kv(t("serverCol"), line(`<span class="ag-hint">${esc(server.name)} · ${esc(addr)}${meta.configPath ? ` · ${esc(meta.configPath)}` : ""}</span>`)))

    const primaryKeys = {
      codex: ["model_reasoning_effort", "default_subagent_reasoning_effort"],
      claude: ["effort", "ultracode"],
      opencode: ["small_model"],
      grok: ["effort"],
    }[kind] || []
    const claudeTierKeys = kind === "claude" ? ["opus", "sonnet", "haiku", "fable"] : []
    const specialKeys = new Set([...primaryKeys, ...claudeTierKeys, "subagent", "auto_mode", "advisor", "protocol"])
    const primaryDefs = primaryKeys.map((k) => byKey.get(k)).filter(Boolean)
    if (primaryDefs.length) {
      parts.push(kv(t("newSessions"), line(`<div class="fields">${primaryDefs.map((d) => renderFieldPill(ex, d)).join("")}</div>`)))
    }
    if (kind === "claude") {
      const tierRows = []
      for (const tier of claudeTierKeys) {
        const def = byKey.get(tier)
        if (!def) continue
        tierRows.push(line(`<span class="ag-tier">${esc(tier[0].toUpperCase() + tier.slice(1))}</span>`, renderFieldPill(ex, def), `<span class="ag-hint">/model ${esc(tier)}</span>`))
      }
      const sub = byKey.get("subagent")
      if (sub) tierRows.push(line(`<span class="ag-tier">${esc(t("subagents"))}</span>`, renderFieldPill(ex, sub)))
      const auto = byKey.get("auto_mode")
      if (auto) tierRows.push(line(`<span class="ag-tier">${esc(t("autoMode"))}</span>`, renderFieldPill(ex, auto)))
      const adv = byKey.get("advisor")
      if (adv) tierRows.push(line(`<span class="ag-tier">${esc(t("advisor"))}</span>`, renderFieldPill(ex, adv), `<span class="ag-hint">/advisor</span>`))
      if (tierRows.length) parts.push(kv(t("tiers"), ...tierRows))
    }
    if (kind === "opencode") {
      const proto = byKey.get("protocol")
      if (proto) parts.push(kv(t("protocol"), line(renderFieldPill(ex, proto, "ag-pick ag-protocol"))))
    }
    const allowed = Array.isArray(ex.desired?.allowedModels) ? ex.desired.allowedModels : null
    const modelListText = allowed ? t("selectedModelsCount", { n: allowed.length }) : t("allModels")
    parts.push(
      kv(
        t("modelList"),
        line(`<button type="button" class="field ag-pick" data-action="open-visibility" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}" title="${esc(t("settingsModelVisibility"))}"><span class="v">${esc(modelListText)}</span><span class="chev">›</span></button>`)
      )
    )
    const restDefs = defs.filter((d) => !specialKeys.has(d.key))
    if (restDefs.length) {
      parts.push(kv(t("settingsSection"), `<div class="list prefs ag-prefs">${restDefs.map((d) => renderPrefRow(ex, d)).join("")}</div>`))
    } else if (!defs.length) {
      parts.push(kv(t("settingsSection"), line(`<span class="ag-hint">${esc(t("settingsOtherAgent"))}</span>`)))
    }
    if (ex.desired?.connected || ex.current?.connected) {
      parts.push(`<div class="ag-foot"><span class="ag-files">${esc(meta.configPath || server.name)}</span><span class="grow"></span><button type="button" class="ag-quiet red" data-action="toggle-connect" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}">${esc(t("disconnectRestore"))}</button></div>`)
    }
    return `<div class="ag-exp"><div class="ag-settings">${parts.join("")}</div></div>`
  }

  function fieldModelIcon(displayModel, kind) {
    const provider = modelInfoFor(displayModel, kind)?.provider || ""
    return provider ? visIcon(provider, "sm") : iconHtml(kind)
  }

  function renderAgentRow(ex) {
    const server = state.servers.find((s) => s.id === ex.serverId)
    if (!server) return ""
    const meta = probeAgent(ex.serverId, ex.kind) || {}
    const desired = ex.desired || { connected: false, model: "" }
    const current = ex.current || null
    const remoteModel = String(meta.connection?.model || "").trim()
    const displayModel = (desired.connected ? desired.model : desired.model || remoteModel) || ""
    const desiredOn = !!desired.connected
    const connected = !!current?.connected
    const busy = !!state.busy[`toggle:${ex.serverId}:${ex.kind}`] || !!ex.syncing
    const err = ex.error || ""
    const expanded = state.expanded === ex.id
    const modelText = displayModel ? modelLabel(displayModel, ex.kind) : t("defaultValue")
    const name = ex.displayName || `${ex.name || ex.kind} · SSH ${server.name}`
    const switchTitle = desiredOn ? t("disconnect") : t("connect")
    let statusCls = ""
    let statusText = t("usesOwnSettings", { agent: ex.name || ex.kind })
    if (err) {
      statusCls = "bad why"
      statusText = err
    } else if (connected) {
      statusCls = "on"
      statusText = t("statusConnectedLine")
    } else if (desiredOn || ex.syncing) {
      statusCls = "wait"
      statusText = t("statusConnecting")
    }
    return `<div class="row agent conn${desiredOn ? "" : " unplugged"}${expanded ? " expanded" : ""}" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}">
      <span class="ag-handle">${iconHtml(ex.kind)}</span>
      <div class="who with-models">
        <div class="name">${esc(name)}</div>
        <div class="ag-st ${statusCls}" title="${esc(statusText)}"><span class="ag-dot"></span><span class="ag-st-t">${esc(statusText)}</span></div>
      </div>
      <button type="button" class="ag-link${expanded ? " open" : ""}" aria-expanded="${expanded ? "true" : "false"}" data-action="toggle-details" data-entry-id="${esc(ex.id)}">
        <span>${esc(expanded ? t("collapse") : t("details"))}</span>${expanded ? "" : `<span class="chev">›</span>`}
      </button>
      <button type="button" class="field ag-start" data-action="open-model" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}" title="${esc(`${t("fieldModel")}: ${modelText}`)}">
        ${displayModel ? fieldModelIcon(displayModel, ex.kind) : iconHtml(ex.kind)}
        <span class="v${displayModel ? "" : " empty"}">${esc(displayModel ? modelText : t("defaultValue"))}</span>
        <span class="chev">›</span>
      </button>
      <button type="button" class="lib-switch ag-conn${desiredOn ? " on" : ""}" role="switch" aria-checked="${desiredOn ? "true" : "false"}" data-action="toggle-connect" data-server-id="${esc(ex.serverId)}" data-kind="${esc(ex.kind)}" ${busy ? "disabled" : ""} title="${esc(switchTitle)}" aria-label="${esc(switchTitle)}"><i></i></button>
      ${expanded ? renderDetails(ex, server, meta) : ""}
    </div>`
  }

  const UI_ICON_PATHS = {
    check: '<path d="m3.5 8.5 3 3 6-7"/>',
    server: '<rect x="2.5" y="2.5" width="11" height="4.2" rx="1.2"/><rect x="2.5" y="9.3" width="11" height="4.2" rx="1.2"/><path d="M5 4.6h.01M5 11.4h.01"/>',
    plus: '<path d="M8 3.5v9M3.5 8h9"/>',
    refresh: '<path d="M13 8a5 5 0 1 1-1.46-3.54M13 2.5V5h-2.5"/>',
    rotateKey: '<path d="M3 8a5 5 0 0 1 8.5-3.5M13 8a5 5 0 0 1-8.5 3.5"/><path d="M11.5 2v2.8H8.7M4.5 14v-2.8h2.8"/>',
    chevron: '<path d="m5.5 6 2.5 2.7L10.5 6"/>',
    edit: '<path d="M9.6 3.2l3.2 3.2M3 13l.7-2.8 7.5-7.5 2.1 2.1-7.5 7.5z"/>',
    trash: '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.5 8h6l.5-8M6.5 7v3M9.5 7v3"/>',
    alert: '<path d="M8 2.5 14 13H2zM8 6.5v3M8 11.4h.01"/>',
  }
  function uiSvg(name, cls = "", size = 14) {
    const body = UI_ICON_PATHS[name] || ""
    return `<svg class="ui-ic ${cls}" viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  }

  function renderServersPanel() {
    if (!state.showServers && state.servers.length) return ""
    const rows = state.servers
      .map((s) => {
        const addr = `${s.user ? s.user + "@" : ""}${s.host}${s.port ? ":" + s.port : ""}`
        const armedDel = state.armed.key === `del:${s.id}`
        const detected = s.probe?.ok ? (s.probe.agents || []).filter((a) => a.detected).length : null
        const probeOk = !!s.probe?.ok
        const probeBad = s.probe?.ok === false
        const probeState = !s.probe ? "idle" : probeBad ? "bad" : probeOk ? "ok" : "idle"
        const detail = !s.probe ? t("notProbed") : probeBad ? `${t("probeFailed")}：${s.probe.error || ""}` : ""
        const busy = !!state.busy[`probe:${s.id}`]
        const agentText = probeOk ? t("serverAgents", { n: detected }) : probeBad ? t("probeFailed") : t("notProbed")
        return `<div class="row server-row">
          <span class="server-badge" aria-hidden="true">${uiSvg("server", "", 16)}</span>
          <div class="who">
            <div class="server-head-line">
              <span class="name">${esc(s.name)}</span>
              <span class="server-pill ${probeState}"><i class="server-state-dot"></i>${esc(agentText)}</span>
            </div>
            <div class="sub">
              <span class="mono">${esc(addr)}</span>
              ${detail ? `<span class="sub-sep">·</span><span class="${probeBad ? "err-text" : "sub-note"}">${esc(detail)}</span>` : ""}
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="tool-btn server-act" data-action="probe" data-id="${esc(s.id)}" ${busy ? "disabled" : ""} title="${esc(t("probe"))}">${busy ? `<span class="spin"></span>` : uiSvg("refresh")}<span class="lbl">${esc(t("probe"))}</span></button>
            <button type="button" class="tool-btn server-act" data-action="edit-server" data-id="${esc(s.id)}" title="${esc(t("edit"))}">${uiSvg("edit")}<span class="lbl">${esc(t("edit"))}</span></button>
            <button type="button" class="tool-btn icon-only danger${armedDel ? " danger-armed" : ""}" data-action="delete-server" data-id="${esc(s.id)}" title="${esc(armedDel ? t("confirmDelete") : t("remove"))}" aria-label="${esc(armedDel ? t("confirmDelete") : t("remove"))}">${armedDel ? uiSvg("alert") : uiSvg("trash")}</button>
          </div>
        </div>`
      })
      .join("")
    const existingHosts = new Set(state.servers.map((s) => s.host))
    const importable = state.sshHosts.filter((h) => !existingHosts.has(h.alias))
    const importRows = importable
      .map((h) => {
        const where = `${h.user ? h.user + "@" : ""}${h.hostname}${h.port ? ":" + h.port : ""}`
        return `<div class="sshcfg-row"><span class="alias">${esc(h.alias)}</span><span class="where">${esc(where)}</span><button type="button" class="btn tiny" data-action="import-host" data-alias="${esc(h.alias)}" title="${esc(t("add"))}" aria-label="${esc(t("add"))}">＋</button></div>`
      })
      .join("")
    const sshCfg = state.sshHosts.length
      ? `<details class="sshcfg"><summary><span class="ssh-summary-ic">${uiSvg("server", "", 13)}</span><span>${esc(t("importSsh"))}</span><span class="count-badge">${state.sshHosts.length}</span></summary><div class="sshcfg-list">${importable.length ? importRows : `<div class="empty-side">${esc(t("allAdded"))}</div>`}</div></details>`
      : `<div class="empty-side">${esc(t("noSshConfig"))}</div>`
    return `<section class="servers-section">
      <div class="list servers-list">${rows || `<div class="empty-state"><b>${esc(t("emptyServers"))}</b><button type="button" class="tool-btn primary" data-action="add-server">${uiSvg("plus")}<span>${esc(t("addServerShort"))}</span></button></div>`}</div>
      ${sshCfg}
    </section>`
  }

  function renderAgentsList() {
    const list = agentsForView()
    if (!list.length) {
      return `<div class="empty-state">
        <b>${esc(t("agentsEmptyTitle"))}</b>
        <span>${esc(t("agentsEmptyText"))}</span>
        <button type="button" class="text primary" data-action="add-server">＋ ${esc(t("addServerShort"))}</button>
      </div>`
    }
    return list.map((ex) => renderAgentRow(ex)).join("")
  }

  function renderActivity() {
    const lines = state.activity
      .map((a) => `<div class="log-line ${a.level === "error" ? "error" : ""}"><span class="t">${esc(fmtTime(a.t))}</span><span>${esc(a.text)}</span></div>`)
      .join("")
    return `<details class="activity"><summary>${esc(t("activity"))} (${state.activity.length})</summary><div class="log-list">${lines || `<div class="log-line"><span>${esc(t("emptyLog"))}</span></div>`}</div></details>`
  }

  function renderServerModal() {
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
            <div class="field"><label>${esc(t("fieldName"))}</label><input id="m-name" type="text" value="${esc(v.name)}" placeholder="${esc(t("fieldNamePh"))}"></div>
            <div class="field"><label>${esc(t("fieldHost"))}</label><input id="m-host" type="text" value="${esc(v.host)}" placeholder="my-server / 10.0.0.5 / user@host" required><div class="hint">${esc(t("fieldHostHint"))}</div></div>
            <div class="two-col">
              <div class="field"><label>${esc(t("fieldUser"))}</label><input id="m-user" type="text" value="${esc(v.user)}" placeholder="${esc(t("fieldUserPh"))}"></div>
              <div class="field"><label>${esc(t("fieldPort"))}</label><input id="m-port" type="number" min="1" max="65535" value="${esc(v.port)}" placeholder="22"></div>
            </div>
            <div class="field"><label>${esc(t("fieldIdentity"))}</label><input id="m-identity" type="text" value="${esc(v.identityFile)}" placeholder="~/.ssh/id_ed25519"><div class="hint">${esc(t("fieldIdentityHint"))}</div></div>
            <div class="field"><label>${esc(t("fieldGatewayUrl"))}</label><input id="m-gateway" type="text" value="${esc(v.gatewayUrl)}" placeholder="http://192.168.1.10:3425"><div class="hint">${esc(t("fieldGatewayHint"))}</div></div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modal">${esc(t("cancel"))}</button>
            <button type="button" class="btn primary" id="m-save" data-action="save-server">${esc(t("save"))}</button>
          </div>
        </div>
      </div>
    </div>`
  }

  async function saveSetting(serverId, kind, key, value, def) {
    const ex = exposedFor(serverId, kind)
    if (!ex) return
    const settings = { ...(ex.desired?.settings && typeof ex.desired.settings === "object" ? ex.desired.settings : {}) }
    if (value === "" || value === def.default) delete settings[key]
    else settings[key] = value
    try {
      const res = await api("api/exposed/settings", { method: "POST", body: { serverId, kind, settings } })
      if (res?.exposed) state.exposed = res.exposed
      if (res?.error) toast("err", res.error)
    } catch (e) {
      toast("err", t("settingsSaveFailed", { msg: e.message }))
    }
    render()
  }

  async function openQuickField(el) {
    const serverId = el.dataset.serverId
    const kind = el.dataset.kind
    const key = el.dataset.key
    const ex = exposedFor(serverId, kind)
    if (!ex) return
    const def = settingsSchemaFor(kind).find((d) => d.key === key)
    if (!def) return
    const rect = el.getBoundingClientRect?.() || { left: 0, top: 0, bottom: 0, right: 0, width: 0, height: 0 }
    let models = []
    if (def.type === "model") {
      const entry = await loadKindModels(kind)
      models = entry.models || []
      if (entry.error) toast("err", entry.error)
    }
    // the pill may have been re-rendered while models loaded; locate it again
    const anchor = el.isConnected ? el.getBoundingClientRect() : rect
    const lay = popLay(anchor, 248, 300)
    const settings = ex.desired?.settings && typeof ex.desired.settings === "object" ? ex.desired.settings : {}
    const value = Object.hasOwn(settings, key) ? settings[key] : def.default
    state.popover = { serverId, kind, key, def, value, models, style: lay.style, up: lay.up, across: lay.across }
    render()
  }

  function renderPopover() {
    const p = state.popover
    if (!p) return ""
    const def = p.def
    let options = []
    if (def.type === "model") {
      options = [{ value: "", label: t("notSet") }]
      for (const m of p.models) options.push({ value: m.id, label: m.label || m.name || m.id, note: m.id })
    } else if (def.type === "choice") {
      options = (def.options || []).map((o) => ({ value: o.value, label: localized(o), note: o.note && state.lang !== "zh" ? o.note : "" }))
    }
    return `<div class="pop field-pop${p.up ? " up" : ""}${p.across ? " across" : ""}" style="${esc(p.style)}">
      <div class="pop-title">${esc(localized(def))}</div>
      <ul>${options
        .map((o) => `<li><button type="button" class="pop-item${String(o.value) === String(p.value) ? " sel" : ""}" data-action="pick-quick" data-value="${esc(o.value)}">
          <span class="v">${esc(o.label || o.value || t("defaultValue"))}</span>${o.note ? `<span class="n">${esc(o.note)}</span>` : ""}${String(o.value) === String(p.value) ? `<span class="check">✓</span>` : ""}
        </button></li>`)
        .join("")}</ul>
    </div>`
  }

  async function saveQuick(value) {
    const p = state.popover
    if (!p) return
    const ex = exposedFor(p.serverId, p.kind)
    if (!ex) return
    const settings = { ...(ex.desired?.settings && typeof ex.desired.settings === "object" ? ex.desired.settings : {}) }
    if (value === "" || value === p.def.default) delete settings[p.key]
    else settings[p.key] = value
    state.popover = null
    render()
    try {
      const res = await api("api/exposed/settings", { method: "POST", body: { serverId: p.serverId, kind: p.kind, settings } })
      if (res?.exposed) state.exposed = res.exposed
      if (res?.error) toast("err", res.error)
    } catch (e) {
      toast("err", t("settingsSaveFailed", { msg: e.message }))
    } finally {
      render()
    }
  }

  function pickerScore(q, model) {
    if (!q) return 1
    const id = String(model.id || "").toLowerCase()
    const label = String(model.label || model.name || model.id || "").toLowerCase()
    const words = q.split(/\s+/).filter(Boolean)
    const wordScore = (w) => {
      if (id === w || label === w) return 100
      if (id.startsWith(w) || label.startsWith(w)) return 60
      if (id.includes(w) || label.includes(w)) return 40
      let i = 0
      for (const ch of id) if (ch === w[i]) i++
      if (i === w.length) return 20
      if (String(model.provider || "").toLowerCase().includes(w) || providerName(model.provider).toLowerCase().includes(w)) return 10
      return 0
    }
    return wordScore(q) || (words.every((w) => wordScore(w) > 0) ? 5 : 0)
  }

  function pickerContextBadge(model) {
    const n = Number(model.context) || 0
    const label = String(model.label || model.name || model.id || "")
    if (!(n >= 1e6) || /\b\d+M\b/.test(label)) return ""
    const v = n / 1e6
    const text = `${Number.isInteger(v) ? v : v.toFixed(1)}M`
    return `<span class="badge ctx" title="${esc(fmtContext(n))}">${esc(text)}</span>`
  }

  function renderModelList(modal) {
    if (modal.loading) return `<div class="picker-state"><span class="spin"></span> ${esc(t("modelPickerLoading"))}</div>`
    if (modal.error && !modal.models.length) return `<div class="picker-state err">${esc(modal.error)}</div>`
    if (!modal.models.length) return `<div class="picker-state">${esc(t("modelPickerNoModels"))}</div>`
    const q = String(modal.query || "").trim().toLowerCase()
    const favs = favoriteSet()
    let source = modal.models
    if (modal.filter === "favorites") source = source.filter((m) => favs.has(m.id))
    else if (modal.filter && modal.filter !== "all") source = source.filter((m) => String(m.provider || "") === modal.filter)
    let rows
    if (q) {
      rows = source
        .map((m, i) => ({ m, i, s: pickerScore(q, m) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .map((x) => x.m)
    } else {
      rows = source
    }
    const resetRow =
      !q
        ? `<div class="model-row reset" role="option" tabindex="0" data-action="choose-own" title="${esc(t("useOwnConfig"))}">
            ${iconHtml(modal.icon)}
            <span class="option-words"><span class="v">${esc(t("useOwnConfig"))}</span><span class="n">${esc(t("useOwnHint"))}</span></span>
          </div>`
        : ""
    if (!rows.length) {
      const emptyText = modal.filter === "favorites" ? t("noFavorites") : modal.query ? t("modelPickerEmpty") : t("modelPickerEmpty")
      return q ? `<div class="picker-state">${esc(emptyText)}</div>` : `${resetRow}<div class="picker-state">${esc(emptyText)}</div>`
    }
    const rowIconFor = (m) => visIcon(m.provider)
    const rowHtml = (m) => {
      const allowed = !modal.allowedModels || modal.allowedModels.includes(m.id)
      const cur = modal.selected === m.id
      const fav = favs.has(m.id)
      return `<div class="model-row${cur ? " cur" : ""}${allowed ? "" : " off"}" role="option" tabindex="0" aria-selected="${cur ? "true" : "false"}" data-action="choose-model" data-model-id="${esc(m.id)}" data-disabled="${allowed ? "0" : "1"}" title="${esc(m.id)}">
        ${rowIconFor(m)}
        <span class="option-words">
          <span class="v">${esc(m.label || m.name || m.id)}</span>
          ${pickerContextBadge(m)}
          ${allowed ? "" : `<span class="n">${esc(t("modelDisabled"))}</span>`}
        </span>
        <button type="button" class="fav${fav ? " on" : ""}" data-action="toggle-favorite" data-model-id="${esc(m.id)}" title="${esc(t("favorites"))}" aria-label="${esc(t("favorites"))}" aria-pressed="${fav ? "true" : "false"}">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4l-3.6 1.9.7-4.1-3-2.9 4.1-.6z"/></svg>
        </button>
        <span class="check" aria-hidden="true">✓</span>
      </div>`
    }
    if (q) return resetRow + rows.map(rowHtml).join("")
    const groups = new Map()
    for (const m of rows) {
      const key = String(m.provider || "")
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(m)
    }
    const parts = [resetRow]
    let firstGroup = true
    for (const [provider, list] of groups) {
      parts.push(`<div class="model-group-title${firstGroup ? " first" : ""}">${esc(providerName(provider))}</div>${list.map(rowHtml).join("")}`)
      firstGroup = false
    }
    return parts.join("")
  }

  function popLay(anchor, width, want, pad = 8) {
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 760
    const w = Math.max(200, Math.min(width, vw - pad * 2))
    let left = anchor ? Math.round(anchor.left + anchor.width / 2 - w / 2) : Math.round((vw - w) / 2)
    left = Math.max(pad, Math.min(left, vw - w - pad))
    const cap = Math.min(want, vh - pad * 2)
    let up = false
    let across = false
    let maxH = cap
    let top = pad
    let bottom = null
    if (anchor) {
      const inView = anchor.bottom > 0 && anchor.top < vh && anchor.right > 0 && anchor.left < vw
      const below = vh - anchor.bottom - 8 - pad
      const above = anchor.top - 8 - pad
      if (inView && below >= 180) {
        maxH = Math.min(cap, below)
        top = Math.round(anchor.bottom + 8)
      } else if (inView && above >= 160) {
        up = true
        maxH = Math.min(cap, above)
        bottom = Math.round(vh - anchor.top + 8)
      } else {
        across = true
        maxH = cap
        top = Math.max(pad, Math.round((vh - maxH) / 2))
      }
    } else {
      maxH = cap
      top = pad
    }
    const style = up
      ? `left:${left}px;bottom:${bottom}px;max-height:${maxH}px;width:${w}px`
      : `left:${left}px;top:${top}px;max-height:${maxH}px;width:${w}px`
    const ox = anchor ? Math.max(18, Math.min(Math.round(anchor.left + Math.min(anchor.width, 60) / 2 - left), w - 18)) : 24
    return { style: `${style};--ox:${ox}px`, up, across, width: w }
  }

  function relayoutOpenPopover() {
    const m = state.modal
    if (!m) return
    if (m.mode !== "model" && m.mode !== "visibility") return
    const el = m.anchorEl
    if (!el?.isConnected) {
      closePopoverOnly()
      return
    }
    const r = el.getBoundingClientRect()
    if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
      closePopoverOnly()
      return
    }
    m.anchor = r.toJSON()
    mountPopLayer(m.mode === "model" ? renderModelModal() : renderModelListPopover())
  }
  window.addEventListener("resize", relayoutOpenPopover)

  // Magpie's placePop: the picker starts at the field's left edge, drops 5px
  // below it, flips above when needed and is held inside the viewport.
  function pickerLay(anchor) {
    const pad = 8
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 760
    const most = Math.max(120, vh - pad * 2)
    const w = Math.max(220, Math.min(490, vw - pad * 2))
    const h = Math.min(420, most)
    let x = pad
    let y = pad
    let bottom = null
    let up = false
    let maxH = h
    if (anchor) {
      x = Math.max(pad, Math.min(Math.round(anchor.left), vw - w - pad))
      y = Math.round(anchor.bottom + 5)
      if (y + h > vh - pad && anchor.top - 5 - h >= pad) {
        up = true
        bottom = Math.round(vh - anchor.top + 5)
        maxH = Math.min(h, Math.round(anchor.top - 5 - pad))
      } else if (y + h > vh - pad) {
        y = Math.max(pad, vh - pad - h)
        maxH = Math.min(h, vh - pad - y)
      } else {
        maxH = Math.min(h, vh - pad - y)
      }
    } else {
      x = Math.round((vw - w) / 2)
    }
    const ox = anchor ? Math.max(16, Math.min(w - 16, Math.round(anchor.left + anchor.width / 2 - x))) : 24
    const style = up
      ? `left:${x}px;bottom:${bottom}px;max-height:${maxH}px;width:${w}px;--ox:${ox}px`
      : `left:${x}px;top:${y}px;max-height:${maxH}px;width:${w}px;--ox:${ox}px`
    return { style, up, width: w }
  }

  function renderModelModal() {
    const m = state.modal
    const lay = pickerLay(m.anchor)
    return `<div class="pop model-picker${lay.up ? " up" : ""}" style="${lay.style}" role="dialog" aria-label="${esc(t("modelPickerTitle"))}">
      <div class="search">
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m10.5 10.5 3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <input id="model-search" type="text" placeholder="${esc(t("modelPickerSearch"))}" value="${esc(m.query)}" autocomplete="off" spellcheck="false">
      </div>
      <div class="picker-body">
        <nav class="picker-rail" aria-label="${esc(t("modelPickerTitle"))}">${renderPickerRail(m)}</nav>
        <div class="model-list" id="model-list" role="listbox">${m.busy ? `<div class="picker-state"><span class="spin"></span> ${esc(t("savingSettings"))}</div>` : renderModelList(m)}</div>
      </div>
    </div>`
  }

  async function loadProviderIcons() {
    try {
      if (!window.magpie?.read) return
      const list = await window.magpie.read("providers:list")
      if (!Array.isArray(list)) return
      let changed = false
      const map = { ...state.providerIcons }
      const names = { ...state.providerNames }
      for (const p of list) {
        if (!p || typeof p !== "object") continue
        const id = String(p.id || "").trim()
        const name = String(p.name || "").trim()
        if (id && name) {
          for (const k of [id, id.toLowerCase(), name.toLowerCase()]) {
            if (names[k] !== name) {
              names[k] = name
              changed = true
            }
          }
        }
        const src = p?.icon?.src
        if (typeof src === "string" && src.startsWith("data:image/")) {
          const icon = { src, mono: !!p.icon.mono }
          for (const k of [id.toLowerCase(), name.toLowerCase()]) {
            if (k && map[k]?.src !== icon.src) {
              map[k] = icon
              changed = true
            }
          }
        }
      }
      if (!changed) return
      state.providerIcons = map
      state.providerNames = names
      if (state.modal?.mode === "visibility") updateVisPopoverDom()
      else if (state.modal?.mode === "model") updateModelPickerDom()
      else if (state.ready && !state.modal && !state.popover) render()
    } catch {}
  }

  function keptRead(key) {
    try {
      return window.localStorage?.getItem(key) || ""
    } catch {
      return ""
    }
  }
  function keptWrite(key, value) {
    try {
      if (value) window.localStorage?.setItem(key, value)
      else window.localStorage?.removeItem(key)
    } catch {}
  }

  const MAKERS = {
    "claude-color": { en: "Anthropic", zh: "Anthropic" },
    openai: { en: "OpenAI", zh: "OpenAI" },
    "gemini-color": { en: "Google", zh: "Google" },
    "deepseek-color": { en: "DeepSeek", zh: "DeepSeek" },
    xai: { en: "xAI", zh: "xAI" },
    "qwen-color": { en: "Qwen", zh: "Qwen" },
    kimi: { en: "Moonshot AI", zh: "Moonshot AI" },
    "zhipu-color": { en: "Zhipu", zh: "智谱" },
    "minimax-color": { en: "MiniMax", zh: "MiniMax" },
    "mistral-color": { en: "Mistral", zh: "Mistral" },
    mimocode: { en: "Xiaomi", zh: "小米" },
    stepfun: { en: "StepFun", zh: "阶跃星辰" },
  }
  const MAKER_RANK = Object.keys(MAKERS)
  // Magpie's model family recognition (internal/agent/icons.go byFamily).
  const BY_FAMILY = [
    ["claude", "claude-color"],
    ["gpt", "openai"], ["o1", "openai"], ["o3", "openai"], ["o4", "openai"], ["codex", "openai"],
    ["gemini", "gemini-color"], ["gemma", "gemini-color"],
    ["deepseek", "deepseek-color"],
    ["grok", "xai"],
    ["kimi", "kimi"], ["moonshot", "kimi"],
    ["glm", "zhipu-color"],
    ["qwen", "qwen-color"], ["qwq", "qwen-color"],
    ["mistral", "mistral-color"], ["codestral", "mistral-color"], ["devstral", "mistral-color"], ["magistral", "mistral-color"],
    ["minimax", "minimax-color"],
    ["mimo", "mimocode"], ["xiaomi", "mimocode"],
    ["step", "stepfun"],
  ]
  function modelMaker(model) {
    const test = (value) => {
      let id = String(value || "").toLowerCase()
      const slash = id.indexOf("/")
      if (slash >= 0) id = id.slice(slash + 1)
      for (const [prefix, icon] of BY_FAMILY) if (id.startsWith(prefix)) return icon
      return ""
    }
    return test(model?.id) || test(model?.label || model?.name) || ""
  }
  function makerLabel(key) {
    if (!key) return state.lang === "zh" ? "其他" : "Other"
    const m = MAKERS[key]
    if (!m) return key
    return state.lang === "zh" ? m.zh || m.en : m.en
  }

  // Local icon names for built-in providers when the page read is not
  // available (or on a Magpie that does not return provider logos).
  const PROVIDER_LOCAL_ICON = {
    deepseek: "deepseek-color",
    openai: "openai",
    anthropic: "claude-color",
    claude: "claude-color",
    "claude-code": "claude-color",
    google: "gemini-color",
    gemini: "gemini-color",
    vertexai: "gemini-color",
    xai: "xai",
    grok: "xai",
    opencode: "opencode",
    "opencode-go": "opencode",
    "opencode-zen": "opencode",
    qwen: "qwen-color",
    alibaba: "qwen-color",
    moonshot: "kimi",
    kimi: "kimi",
    zai: "zhipu-color",
    zhipu: "zhipu-color",
    bigmodel: "zhipu-color",
    glm: "zhipu-color",
    minimax: "minimax-color",
    mistral: "mistral-color",
    xiaomi: "mimocode",
    mimocode: "mimocode",
    stepfun: "stepfun",
  }

  const PROVIDER_FALLBACK_NAMES = {
    deepseek: "DeepSeek",
    openai: "OpenAI",
    anthropic: "Anthropic",
    claude: "Anthropic",
    google: "Google",
    gemini: "Google",
    xai: "xAI",
    opencode: "OpenCode",
    "opencode-go": "OpenCode",
    "opencode-zen": "OpenCode",
    qwen: "Qwen",
    alibaba: "Qwen",
    moonshot: "Moonshot AI",
    kimi: "Moonshot AI",
    zai: "Zhipu",
    zhipu: "Zhipu",
    minimax: "MiniMax",
    mistral: "Mistral",
    xiaomi: "Xiaomi",
    mimocode: "Xiaomi",
    stepfun: "StepFun",
  }
  function providerName(provider) {
    const raw = String(provider || "")
    return state.providerNames?.[raw] || state.providerNames?.[raw.toLowerCase()] || PROVIDER_FALLBACK_NAMES[raw.toLowerCase()] || raw || t("otherProvider")
  }

  function visLocalIcon(iconName, cls = "") {
    if (!iconName) return ""
    if (MONO_SVG[iconName]) {
      const item = MONO_SVG[iconName]
      return `<span class="ic vis-ic logo ${cls}"><svg viewBox="${item.viewBox}" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${item.body}</svg></span>`
    }
    const src = COLOR_SVG[iconName]
    if (src) {
      return `<span class="ic vis-ic logo ${cls}"><img src="${src}" alt="" draggable="false"></span>`
    }
    return visMakerIcon("", cls)
  }

  function visMakerIcon(key, cls = "") {
    if (key && MAKERS[key]) return visLocalIcon(key, cls)
    return `<span class="ic vis-ic logo generic-maker ${cls}"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 13.4 4.9v6.2L8 14.2 2.6 11.1V4.9Z"/><path d="M8 8v6.2M2.6 4.9 8 8l5.4-3.1"/></svg></span>`
  }

  // The logo a model's row draws: its maker's, as Magpie's model list does
  // in the by-provider view; a known maker's icon or an empty slot.
  function modelLogo(m, cls = "lg") {
    // A model's icon follows where the model comes from (its provider),
    // never a separate per-agent or per-vendor adaptation.
    return m?.provider ? visIcon(m.provider, cls) : `<span class="ic lg"></span>`
  }

  const VER_NUM = /^\d+(?:\.\d+)*$/
  const VER_TAIL = /^([a-z][a-z.]*?[a-z])(\d+(?:\.\d+)*)$|^([a-z])(\d+(?:\.\d+)*)$/
  const VER_HEAD = /^(\d+(?:\.\d+)*)([a-z]+)$/
  const VER_SIZE = /^(?:[a-z]?\d+(?:\.\d+)?|\d+x\d+(?:\.\d+)?)[bmkte]$/
  const VER_PREVIEW = new Set(["preview", "exp", "experimental", "beta", "alpha"])
  const versionCache = new Map()
  function versionOf(name) {
    let f = versionCache.get(name)
    if (f) return f
    const w = String(name || "").toLowerCase().trim().split(/[-_/:@[\]\s]+/)
    const snap = []
    f = { v: [], snap: "", pre: false }
    w.forEach((x, i) => {
      if (/^\d+$/.test(x) && (x.length >= 4 || (x.length >= 2 && x[0] === "0"))) snap[i] = true
    })
    w.forEach((x, i) => {
      if (!snap[i] && /^\d\d$/.test(x) && (snap[i - 1] || /^(?:19|20)\d\d$/.test(w[i + 1] || ""))) snap[i] = true
    })
    const add = (val) => f.v.push(...val.split(".").map((n) => parseInt(n, 10) || 0))
    w.forEach((x, i) => {
      if (!x || x === "latest") return
      if (snap[i]) f.snap += (f.snap ? "-" : "") + x
      else if (VER_PREVIEW.has(x)) f.pre = true
      else if (VER_NUM.test(x)) add(x)
      else if (VER_SIZE.test(x)) return
      else {
        const tail = VER_TAIL.exec(x)
        if (tail) add(tail[2] || tail[4])
        else {
          const head = VER_HEAD.exec(x)
          if (head) add(head[1])
        }
      }
    })
    versionCache.set(name, f)
    return f
  }
  function newerVersion(a, b) {
    for (let i = 0; i < Math.min(a.v.length, b.v.length); i++) if (a.v[i] !== b.v[i]) return b.v[i] - a.v[i]
    if (a.v.length !== b.v.length) return b.v.length - a.v.length
    if (a.pre !== b.pre) return a.pre ? 1 : -1
    if (!a.snap !== !b.snap) return a.snap ? 1 : -1
    return a.snap === b.snap ? 0 : a.snap > b.snap ? -1 : 1
  }
  function newestFirst(models) {
    return [...models].sort((a, b) => newerVersion(versionOf(a.label || a.name || a.id), versionOf(b.label || b.name || b.id)))
  }

  function visGroups(modal) {
    if (!modal.byMaker) {
      const map = new Map()
      for (const m of modal.models) {
        const p = String(m.provider || "")
        if (!map.has(p)) map.set(p, [])
        map.get(p).push(m)
      }
      return [...map.entries()].map(([provider, models]) => ({
        key: provider,
        kind: "provider",
        label: providerName(provider),
        models,
      }))
    }
    const map = new Map()
    for (const m of modal.models) {
      const mk = modelMaker(m)
      const key = mk || "__other"
      if (!map.has(key)) map.set(key, { key, kind: "maker", maker: mk, label: makerLabel(mk), models: [] })
      map.get(key).models.push(m)
    }
    for (const g of map.values()) if (g.key !== "__other") g.models = newestFirst(g.models)
    const other = map.get("__other")
    if (other) {
      const collator = new Intl.Collator(state.lang === "zh" ? "zh-CN" : "en", { numeric: true, sensitivity: "base" })
      other.models = [...other.models].sort((a, b) => collator.compare(a.label || a.name || a.id, b.label || b.name || b.id))
    }
    return [...map.values()].sort((a, b) => {
      const ra = a.key === "__other" ? 999 : MAKER_RANK.includes(a.key) ? MAKER_RANK.indexOf(a.key) : 998
      const rb = b.key === "__other" ? 999 : MAKER_RANK.includes(b.key) ? MAKER_RANK.indexOf(b.key) : 998
      return ra - rb
    })
  }

  function visGroupIcon(group, cls = "") {
    if (group.kind === "maker") return visMakerIcon(group.maker || "", cls)
    return visIcon(group.key, cls)
  }

  function visIcon(provider, cls = "") {
    const raw = String(provider || "").trim()
    const icon = state.providerIcons[raw.toLowerCase()]
    if (icon?.src) {
      if (icon.mono) {
        return `<span class="ic vis-ic logo ${cls}"><span class="vis-mask" style="--i:url(&quot;${esc(icon.src)}&quot;)" aria-hidden="true"></span></span>`
      }
      return `<span class="ic vis-ic logo ${cls}"><img src="${esc(icon.src)}" alt="" draggable="false"></span>`
    }
    const local = PROVIDER_LOCAL_ICON[raw.toLowerCase()] || PROVIDER_LOCAL_ICON[providerName(raw).toLowerCase()]
    if (local) return visLocalIcon(local, cls)
    const ch = raw.slice(0, 1).toUpperCase() || "?"
    const colors = ["#4f46e5", "#0e7490", "#b45309", "#059669", "#db2777", "#7c3aed", "#2563eb", "#d97706"]
    let h = 0
    for (const c of raw) h = (h * 31 + c.charCodeAt(0)) >>> 0
    return `<span class="vis-ic ${cls}" style="background:${colors[h % colors.length]}" aria-hidden="true">${esc(ch)}</span>`
  }

  function renderVisList(modal) {
    if (modal.loadingModels) return `<div class="am-none"><span class="spin"></span> ${esc(t("visibilityLoading"))}</div>`
    if (modal.modelsError && !modal.models.length) return `<div class="am-none">${esc(modal.modelsError)}</div>`
    if (!modal.models.length) return `<div class="am-none">${esc(t("modelPickerNoModels"))}</div>`
    const current = exposedFor(modal.serverId, modal.kind)?.desired?.model || ""
    if (modal.view === "order") {
      const visible = modal.models.filter((m) => !modal.hidden.has(m.id))
      let ordered = visible
      if (Array.isArray(modal.order) && modal.order.length) {
        const pos = new Map(modal.order.map((id, i) => [id, i]))
        ordered = [...visible].sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 9999) - (pos.has(b.id) ? pos.get(b.id) : 9999))
      }
      if (!ordered.length) return `<div class="am-none">${esc(t("noMatches"))}</div>`
      return `<div class="am-rows am-order">${ordered
        .map(
          (m, i) => `<div class="am-mr am-or" draggable="true" data-order-id="${esc(m.id)}" data-order-index="${i}" title="${esc(t("dragOrderHint", { agent: modal.agentName }))}">
            <span class="grip"></span><span class="ix">${i + 1}</span>${modelLogo(m, "lg")}
            <span class="n">${esc(m.label || m.name || m.id)}</span><span class="x am-pv">${esc(providerName(m.provider))}</span>
          </div>`
        )
        .join("")}</div>`
    }
    const q = String(modal.query || "").trim().toLowerCase()
    const shownOnly = modal.view === "shown"
    const parts = []
    for (const group of visGroups(modal)) {
      const provider = group.key
      const list = group.models
      if (modal.provider && !q && provider !== modal.provider) continue
      const rows = list.filter((m) => {
        if (shownOnly && modal.hidden.has(m.id)) return false
        if (!q) return true
        return `${m.id || ""} ${m.label || ""} ${m.name || ""} ${m.provider || ""} ${providerName(m.provider)}`.toLowerCase().includes(q)
      })
      if (!rows.length) continue
      const shownCount = list.filter((m) => !modal.hidden.has(m.id)).length
      const shut = !q && !modal.provider && modal.shut.has(provider)
      const allShown = shownCount === list.length
      parts.push(`<section class="am-g${shut ? " shut" : ""}">
        <div class="am-gh">
          <button type="button" class="am-fold" data-action="vis-fold" data-provider="${esc(provider)}" aria-expanded="${shut ? "false" : "true"}">
            <span class="tw">›</span>${visGroupIcon(group)}
            <span class="gn">${esc(group.label || t("otherProvider"))}</span><span class="c">${shownCount} / ${list.length}</span>
          </button>
          <button type="button" class="am-all" data-action="vis-toggle-provider" data-provider="${esc(provider)}">${esc(allShown ? t("hideAll") : t("showAll"))}</button>
        </div>
        ${shut ? "" : `<div class="am-rows">${rows
          .map((m) => {
            const hidden = modal.hidden.has(m.id)
            const isCur = current && current === m.id
            const rowIcon = modal.byMaker ? visIcon(m.provider, "lg") : modelLogo(m, "lg")
            return `<button type="button" class="am-mr${hidden ? " off" : ""}${isCur ? " lock" : ""}" role="menuitemcheckbox" aria-checked="${hidden ? "false" : "true"}" data-action="vis-toggle-model" data-model-id="${esc(m.id)}" title="${esc(m.id)}">
              ${rowIcon}
              <span class="n">${esc(m.label || m.name || m.id)}${isCur ? `<span class="am-tag">${esc(t("currentModel"))}</span>` : ""}</span>
              ${modal.byMaker ? `<span class="x am-pv">${esc(providerName(m.provider))}</span>` : ""}
              <span class="x">${esc(fmtContext(m.context))}</span>
              <span class="ck">${hidden ? "" : "✓"}</span>
            </button>`
          })
          .join("")}</div>`}
      </section>`)
    }
    return parts.length ? parts.join("") : `<div class="am-none">${esc(modal.query ? t("noMatches") : t("noMatches"))}</div>`
  }

  function renderVisRail(m) {
    const groups = visGroups(m)
    const total = m.models.length
    const shown = total - m.hidden.size
    const rows = []
    const allOn = shown === total
    const some = shown > 0 && shown < total
    rows.push(`<div class="am-rr">
      <button type="button" class="am-ri${(!m.provider && !m.query) ? " on" : ""}" data-action="vis-provider" data-provider="">
        <span class="vis-ic all-ic" aria-hidden="true">☰</span><span class="rn">${esc(t(m.byMaker ? "allMakers" : "allProviders"))}</span><span class="c">${shown}/${total}</span>
      </button>
      <button type="button" class="am-rk${allOn ? " on" : some ? " part" : ""}" role="checkbox" aria-checked="${allOn ? "true" : some ? "mixed" : "false"}" data-action="vis-toggle-provider" data-provider="" title="${esc(allOn ? t("hideAll") : t("showAll"))}"><span class="rk-mark">${allOn ? "✓" : some ? "–" : ""}</span></button>
    </div>`)
    for (const g of groups) {
      const list = g.models
      const on = list.filter((x) => !m.hidden.has(x.id)).length
      const full = on === list.length
      const part = on > 0 && on < list.length
      rows.push(`<div class="am-rr">
        <button type="button" class="am-ri${m.provider === g.key && !m.query ? " on" : ""}" data-action="vis-provider" data-provider="${esc(g.key)}">
          ${visGroupIcon(g)}<span class="rn">${esc(g.label || t("otherProvider"))}</span><span class="c">${on}/${list.length}</span>
        </button>
        <button type="button" class="am-rk${full ? " on" : part ? " part" : ""}" role="checkbox" aria-checked="${full ? "true" : part ? "mixed" : "false"}" data-action="vis-toggle-provider" data-provider="${esc(g.key)}" title="${esc(full ? t("hideAll") : t("showAll"))}"><span class="rk-mark">${full ? "✓" : part ? "–" : ""}</span></button>
      </div>`)
    }
    return rows.join("")
  }

  function renderVisFoot(m) {
    const total = m.models.length
    const hiddenCount = m.hidden.size
    if (m.view === "order") {
      return `<span>${esc(t("dragOrderHint", { agent: m.agentName }))}</span><span class="sp"></span><button type="button" class="am-reset" data-action="vis-default-order" ${Array.isArray(m.order) ? "" : "disabled"}>${esc(t("defaultOrder"))}</button>`
    }
    return `<label class="am-only"><button type="button" class="lib-switch ${m.only ? "on" : ""}" role="switch" aria-checked="${m.only ? "true" : "false"}" data-action="vis-only"><i></i></button><span>${esc(t("onlyPicked"))}</span></label>
      <span class="sp"></span>
      <button type="button" class="am-reset am-hide${m.armHide ? " armed" : ""}" data-action="vis-hide-all" ${hiddenCount >= total - 1 && total > 0 ? "disabled" : ""}>${esc(m.armHide ? t("hideAllArmed", { n: total - hiddenCount - 1 }) : t("hideAll"))}</button>
      <span class="am-dot">·</span>
      <button type="button" class="am-reset${m.armShow ? " armed" : ""}" data-action="vis-show-all" ${hiddenCount === 0 ? "disabled" : ""}>${esc(m.armShow ? t("showAllArmed", { n: hiddenCount }) : t("showAll"))}</button>`
  }

  function updateVisPopoverDom({ resetScroll = false } = {}) {
    const m = state.modal
    if (!m || m.mode !== "visibility") return
    const box = popLayerEl.querySelector(".am-list-pop")
    if (!box) return
    box.classList.toggle("ordering", m.view === "order")
    const needRail = visGroups(m).length > 2 && (window.innerWidth || 1024) >= 600
    const hasRail = box.classList.contains("railed")
    if (needRail !== hasRail) {
      m.anchor = m.anchorEl?.isConnected ? m.anchorEl.getBoundingClientRect().toJSON() : m.anchor
      mountPopLayer(renderModelListPopover())
      return
    }
    const rail = box.querySelector(".am-rail")
    if (rail) rail.innerHTML = renderVisRail(m)
    const list = box.querySelector("#model-list")
    if (list) {
      const top = resetScroll ? 0 : list.scrollTop
      list.innerHTML = renderVisList(m)
      list.scrollTop = top
    }
    const foot = box.querySelector(".am-foot")
    if (foot) foot.innerHTML = renderVisFoot(m)
    for (const b of box.querySelectorAll(".am-by button")) b.classList.toggle("on", (b.dataset.by === "maker") === !!m.byMaker)
    for (const b of box.querySelectorAll(".am-seg button")) b.classList.toggle("on", b.dataset.view === m.view)
  }

  function renderModelListPopover() {
    const m = state.modal
    const groups = visGroups(m)
    const railed = groups.length > 2 && (window.innerWidth || 1024) >= 600
    const lay = popLay(m.anchor, railed ? 580 : 380, 560)
    const { up, across } = lay
    return `<div class="pop am-pop am-list-pop${up ? " up" : ""}${across ? " across" : ""}${railed ? " railed" : ""}${m.view === "order" ? " ordering" : ""}" style="${lay.style}" role="dialog" aria-label="${esc(t("modelListTitle", { agent: m.agentName }))}">
      <div class="am-head">
        <div class="am-ht">
          <div class="am-t">${esc(t("modelListTitle", { agent: m.agentName }))}</div>
          <div class="am-by">
            <button type="button" class="${m.byMaker ? "" : "on"}" data-action="vis-by" data-by="provider">${esc(t("byProvider"))}</button>
            <button type="button" class="${m.byMaker ? "on" : ""}" data-action="vis-by" data-by="maker">${esc(t("byMaker"))}</button>
          </div>
        </div>
        <div class="am-d">${esc(t("modelListDesc", { agent: m.agentName }))}</div>
      </div>
      <div class="am-tools">
        <label class="am-search">
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m10.5 10.5 3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
          <input id="vis-search" type="text" spellcheck="false" autocomplete="off" placeholder="${esc(t("searchModels"))}" value="${esc(m.query)}">
        </label>
        <div class="am-seg">
          <button type="button" class="${m.view === "all" ? "on" : ""}" data-action="vis-view" data-view="all">${esc(t("viewAll"))}</button>
          <button type="button" class="${m.view === "shown" ? "on" : ""}" data-action="vis-view" data-view="shown">${esc(t("viewShown"))}</button>
          <button type="button" class="${m.view === "order" ? "on" : ""}" data-action="vis-view" data-view="order">${esc(t("viewOrder"))}</button>
        </div>
      </div>
      <div class="am-body">
        ${railed ? `<div class="am-rail">${renderVisRail(m)}</div>` : ""}
        <div class="am-list" id="model-list">${renderVisList(m)}</div>
      </div>
      <div class="am-foot">${renderVisFoot(m)}</div>
    </div>`
  }

  function renderSettingControl(def, value, models) {
    const label = localized(def)
    const hint = localized(def, true)
    if (def.type === "toggle") {
      return `<label class="setting-row setting-toggle">
        <span class="setting-text"><span class="setting-label">${esc(label)}</span>${hint ? `<span class="setting-hint">${esc(hint)}</span>` : ""}</span>
        <span class="toggle-wrap"><input type="checkbox" data-setting-key="${esc(def.key)}" data-setting-type="toggle" ${value ? "checked" : ""}><span class="toggle-track"><span class="toggle-knob"></span></span></span>
      </label>`
    }
    if (def.type === "choice") {
      const opts = (def.options || []).map((o) => `<option value="${esc(o.value)}" ${String(value) === String(o.value) ? "selected" : ""}>${esc(localized(o))}</option>`).join("")
      return `<label class="setting-row"><span class="setting-text"><span class="setting-label">${esc(label)}</span>${hint ? `<span class="setting-hint">${esc(hint)}</span>` : ""}</span><span class="setting-control"><select data-setting-key="${esc(def.key)}" data-setting-type="choice">${opts}</select></span></label>`
    }
    if (def.type === "model") {
      const items = models || []
      const opts = [`<option value="" ${!value ? "selected" : ""}>${esc(t("notSet"))}</option>`]
      for (const model of items) {
        opts.push(`<option value="${esc(model.id)}" ${String(value) === String(model.id) ? "selected" : ""}>${esc(model.label || model.name || model.id)}</option>`)
      }
      if (value && !items.some((x) => x.id === value)) opts.push(`<option value="${esc(value)}" selected>${esc(value)}</option>`)
      return `<label class="setting-row"><span class="setting-text"><span class="setting-label">${esc(label)}</span>${hint ? `<span class="setting-hint">${esc(hint)}</span>` : ""}</span><span class="setting-control"><select data-setting-key="${esc(def.key)}" data-setting-type="model">${opts.join("")}</select></span></label>`
    }
    return `<label class="setting-row"><span class="setting-text"><span class="setting-label">${esc(label)}</span>${hint ? `<span class="setting-hint">${esc(hint)}</span>` : ""}</span><span class="setting-control"><input type="text" data-setting-key="${esc(def.key)}" data-setting-type="text" value="${esc(value)}" autocomplete="off"></span></label>`
  }

  function renderVisibilitySection(m) {
    let body = ""
    if (m.loadingModels) body = `<div class="picker-state"><span class="spin"></span> ${esc(t("visibilityLoading"))}</div>`
    else if (m.modelsError && !m.models.length) body = `<div class="picker-state err">${esc(m.modelsError)}</div>`
    else if (!m.models.length) body = `<div class="picker-state">${esc(t("modelPickerNoModels"))}</div>`
    else {
      const sorted = [...m.models].sort((a, b) => String(a.provider || "").localeCompare(String(b.provider || "")) || String(a.label || a.id).localeCompare(String(b.label || b.id)))
      body = `<div class="visibility-actions">
          <button type="button" class="btn tiny" data-action="select-all-models">${esc(t("visibilitySelectAll"))}</button>
          <button type="button" class="btn tiny" data-action="clear-all-models">${esc(t("visibilityClear"))}</button>
        </div>
        <div class="visibility-grid">${sorted
          .map((model) => `<label class="check-row"><input type="checkbox" name="allowed-model" value="${esc(model.id)}" ${m.allowedSelected.includes(model.id) ? "checked" : ""}><span class="check-text"><span class="check-name">${esc(model.label || model.name || model.id)}</span><span class="check-id mono">${esc(model.id)}</span></span></label>`)
          .join("")}</div>`
    }
    return `<section class="settings-section">
      <h3>${esc(t("settingsModelVisibility"))}</h3>
      <p class="hint">${esc(t("settingsModelVisibilityHint"))}</p>
      <div class="visibility-box">
        <label class="radio-line"><input type="radio" name="visibility-mode" value="all" ${m.visibilityMode === "all" ? "checked" : ""}> <span>${esc(t("visibilityAll"))}</span></label>
        <label class="radio-line"><input type="radio" name="visibility-mode" value="custom" ${m.visibilityMode === "custom" ? "checked" : ""}> <span>${esc(t("visibilityCustom"))}</span> <span class="visibility-count" id="visibility-count">${esc(t("visibilitySelectedCount", { n: m.allowedSelected.length }))}</span></label>
        <div class="visibility-custom ${m.visibilityMode === "custom" ? "" : "hidden"}" id="visibility-custom">${body}</div>
      </div>
    </section>`
  }

  function renderSettingsModal() {
    const m = state.modal
    const defs = settingsSchemaFor(m.kind)
    const basic = defs.filter((d) => !d.advanced)
    const advanced = defs.filter((d) => d.advanced)
    const control = (def) => renderSettingControl(def, Object.hasOwn(m.settingsValues, def.key) ? m.settingsValues[def.key] : def.default, m.models)
    let options = ""
    if (defs.length) {
      const heading = m.kind === "codex" ? t("codexSettings") : t("agentOptions")
      const hint = m.kind === "codex" ? t("codexSettingsHint") : t("settingsSafety")
      options = `<section class="settings-section">
        <h3>${esc(heading)}</h3>
        <p class="hint">${esc(hint)}</p>
        <div class="setting-list">${basic.map(control).join("")}</div>
        ${advanced.length ? `<details class="settings-advanced"><summary>${esc(t("settingsAdvanced"))} (${advanced.length})</summary><div class="setting-list">${advanced.map(control).join("")}</div></details>` : ""}
      </section>`
    } else {
      options = `<section class="settings-section"><p class="hint">${esc(t("settingsOtherAgent"))}</p></section>`
    }
    return `<div class="overlay" data-action="overlay">
      <div class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div class="modal-title-agent">
            ${iconHtml(m.icon)}
            <div><h2>${esc(t("settingsTitle"))} · ${esc(m.agentName)}</h2><div class="modal-sub">${esc(m.serverName)}</div></div>
          </div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="${esc(t("cancel"))}">✕</button>
        </div>
        <div class="modal-body settings-body" id="settings-form">
          ${renderVisibilitySection(m)}
          ${options}
          <p class="safety-note">${esc(t("settingsSafety"))}</p>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" data-action="close-modal">${esc(t("cancel"))}</button>
          <button type="button" class="btn primary" id="m-settings-save" data-action="save-settings">${esc(t("save"))}</button>
        </div>
      </div>
    </div>`
  }

  function renderVisibilityModal() {
    const m = state.modal
    return `<div class="overlay" data-action="overlay">
      <div class="modal wide" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div class="modal-title-agent">
            ${iconHtml(m.icon)}
            <div><h2>${esc(t("settingsModelVisibility"))} · ${esc(m.agentName)}</h2><div class="modal-sub">${esc(m.serverName)}</div></div>
          </div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="${esc(t("cancel"))}">✕</button>
        </div>
        <div class="modal-body settings-body" id="settings-form">${renderVisibilitySection(m)}</div>
        <div class="modal-foot">
          <button type="button" class="btn" data-action="close-modal">${esc(t("cancel"))}</button>
          <button type="button" class="btn primary" id="m-settings-save" data-action="save-settings">${esc(t("save"))}</button>
        </div>
      </div>
    </div>`
  }

  function renderModal() {
    const m = state.modal
    if (!m) return ""
    if (m.mode === "settings") return renderSettingsModal()
    if (m.mode === "model" || m.mode === "visibility") return ""
    return renderServerModal()
  }

  function renderGateway() {
    const gw = state.gateway || {}
    const key = state.gatewayKey || {}
    const hasKey = !!gw.hasKey
    const armed = state.armed.key === "rotate-key"
    const busy = !!state.busy.key
    const rotateTitle = armed ? t("keyConfirmRotate") : hasKey ? t("keyRotate") : t("keyCreate")
    return `<div class="profiles-gw">
      <span class="key-pill ${hasKey ? "ok" : "err"}" title="${esc(key.cliError || "")}"><i class="key-dot"></i>${esc(hasKey ? t("keyReady") : t("keyMissing"))}</span>
      <span class="bar-sep" aria-hidden="true"></span>
      <button type="button" class="tool-btn gw-rotate${armed ? " danger armed" : ""}" data-action="rotate-key" ${busy ? "disabled" : ""} title="${esc(rotateTitle)}">${busy ? `<span class="spin"></span><span>${esc(t("keyRotating"))}</span>` : `${uiSvg("rotateKey")}<span>${esc(armed ? t("keyConfirmRotate") : hasKey ? t("keyRotate") : t("keyCreate"))}</span>`}</button>
    </div>`
  }

  function render() {
    if (!state.ready) {
      root.innerHTML = state.error
        ? `<div class="empty-main"><h2>${esc(state.error)}</h2><button type="button" class="text primary" data-action="reload">${esc(t("retry"))}</button></div>`
        : `<div class="empty-main"><span class="spin"></span> ${esc(t("loading"))}</div>`
      return
    }
    root.innerHTML = `<main class="view" id="view-agents">
      ${renderSetupGuide()}
      <div class="list" id="agents">${renderAgentsList()}</div>
      <section class="profiles">
        <div class="profiles-left">
          <button type="button" class="servers-toggle${state.showServers ? " open" : ""}" data-action="toggle-servers" aria-expanded="${state.showServers ? "true" : "false"}" title="${esc(t("serversTitle"))}">
            ${uiSvg("server", "", 15)}<span>${esc(t("serversTitle"))}</span><span class="count-badge">${state.servers.length}</span>${state.servers.length ? uiSvg("chevron", "chev", 13) : ""}
          </button>
          <span class="bar-sep" aria-hidden="true"></span>
          <button type="button" class="tool-btn primary" data-action="add-server">${uiSvg("plus")}<span>${esc(t("addServerShort"))}</span></button>
          <button type="button" class="tool-btn" data-action="rescan" ${state.busy.rescan ? "disabled" : ""}>${state.busy.rescan ? `<span class="spin"></span>` : uiSvg("refresh")}<span>${esc(t("refreshAll"))}</span></button>
          <button type="button" class="tool-btn" data-action="open-setup" title="${esc(t("setupWizard"))}">${uiSvg("server")}<span>${esc(t("setupWizard"))}</span></button>
        </div>
        ${renderGateway()}
      </section>
      ${renderServersPanel()}
      ${renderActivity()}
    </main>
    ${renderModal()}
    ${renderPopover()}`
  }

  function syncVisibilityUi() {
    const m = state.modal
    if (!m || m.mode !== "settings") return
    const form = document.getElementById("settings-form")
    if (!form) return
    const modeEl = form.querySelector('input[name="visibility-mode"]:checked')
    const mode = modeEl?.value || "all"
    const custom = document.getElementById("visibility-custom")
    if (custom) custom.classList.toggle("hidden", mode !== "custom")
    const boxes = [...form.querySelectorAll('input[name="allowed-model"]')]
    const count = boxes.filter((b) => b.checked).length
    const countEl = document.getElementById("visibility-count")
    if (countEl) countEl.textContent = t("visibilitySelectedCount", { n: count })
    m.allowedSelected = boxes.filter((b) => b.checked).map((b) => b.value)
  }

  function updateModelSelectionUi() {
    const m = state.modal
    if (!m || m.mode !== "model") return
    for (const el of root.querySelectorAll(".model-item, .own-option")) {
      const id = el.dataset.modelId
      el.classList.toggle("selected", id === m.selected)
      const check = el.querySelector(".model-item-check")
      if (id === m.selected && !check) {
        const span = document.createElement("span")
        span.className = "model-item-check"
        span.textContent = "✓"
        el.appendChild(span)
      } else if (id !== m.selected && check) check.remove()
    }
    const btn = document.getElementById("m-model-save")
    if (btn) {
      const own = m.selected === "__own__"
      btn.disabled = !own && (!m.selected || (!!m.allowedModels && !m.allowedModels.includes(m.selected)))
      btn.textContent = own ? (m.connected ? t("disconnectRestore") : t("keepOwn")) : m.connected ? t("modelPickerApply") : t("modelPickerConnect")
    }
  }

  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]")
    if (state.popover && !e.target.closest(".field-pop")) {
      const act = el?.dataset.action
      if (act === "open-quick") {
        const same = state.popover.serverId === el.dataset.serverId && state.popover.kind === el.dataset.kind && state.popover.key === el.dataset.key
        if (same) {
          state.popover = null
          render()
          return
        }
        // keep the clicked pill attached for openQuickField to measure
        state.popover = null
        document.querySelector(".field-pop")?.remove()
      } else {
        state.popover = null
        if (!el) render()
      }
    }
    if ((state.modal?.mode === "model" || state.modal?.mode === "visibility") && !e.target.closest(".am-pop, .pop.model-picker")) {
      const act = el?.dataset.action
      if (el && state.modal.anchorEl === el && (act === "open-model" || act === "open-visibility" || act === "toggle-connect")) {
        closePopoverOnly()
        return
      }
      if (act !== "open-model" && act !== "open-visibility") {
        closePopoverOnly()
        if (!el) render()
      }
    }
    if (!el) {
      const row = e.target.closest(".row.agent")
      if (row && !e.target.closest(".ag-exp")) {
        const ex = exposedFor(row.dataset.serverId, row.dataset.kind)
        if (ex) {
          state.expanded = state.expanded === ex.id ? null : ex.id
          render()
        }
      }
      return
    }
    const action = el.dataset.action
    if (action === "overlay") {
      if (e.target === el) closeModal()
      return
    }
    if (action === "reload") return init()
    if (action === "add-server") return openModal("add")
    if (action === "close-modal") return closeModal()
    if (action === "edit-server") {
      e.stopPropagation()
      return openModal("edit", el.dataset.id)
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
      return armAction(`del:${el.dataset.id}`, () => deleteServer(el.dataset.id))
    }
    if (action === "import-host") return addFromSshConfig(el.dataset.alias)
    if (action === "probe") return runProbe(el.dataset.id || state.selectedId)
    if (action === "rescan") return rescanAll()
    if (action === "toggle-servers") {
      state.showServers = !state.showServers
      render()
      return
    }
    if (action === "toggle-details") {
      const id = el.dataset.entryId
      state.expanded = state.expanded === id ? null : id
      render()
      return
    }
    if (action === "open-quick") {
      openQuickField(el)
      return
    }
    if (action === "open-visibility") {
      if (state.modal?.mode === "visibility" && state.modal.anchorEl === el) {
        closePopoverOnly()
        return
      }
      openVisibilityModal(el.dataset.serverId, el.dataset.kind, el)
      return
    }
    if (action === "vis-provider") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      m.provider = el.dataset.provider || ""
      m.query = ""
      const input = popLayerEl.querySelector("#vis-search")
      if (input) input.value = ""
      updateVisPopoverDom({ resetScroll: true })
      return
    }
    if (action === "vis-toggle-provider") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      const p = el.dataset.provider || ""
      const group = p ? visGroups(m).find((g) => g.key === p) : null
      const list = p ? (group ? group.models : []) : m.models
      const free = list.filter((x) => !(x.id === exposedFor(m.serverId, m.kind)?.desired?.model))
      const allShown = free.length > 0 && free.every((x) => !m.hidden.has(x.id))
      if (allShown) {
        for (const x of free) m.hidden.add(x.id)
      } else {
        for (const x of list) m.hidden.delete(x.id)
      }
      m.armHide = false
      m.armShow = false
      if (!saveVisibilityState(m)) {
        toast("err", t("visibilityNeedOne"))
      }
      updateVisPopoverDom()
      return
    }
    if (action === "vis-toggle-model") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      const id = el.dataset.modelId
      const cur = exposedFor(m.serverId, m.kind)?.desired?.model
      if (id === cur) return
      if (m.hidden.has(id)) m.hidden.delete(id)
      else {
        if (m.models.length - m.hidden.size <= 1) {
          toast("err", t("visibilityNeedOne"))
          return
        }
        m.hidden.add(id)
      }
      m.armHide = false
      m.armShow = false
      if (!saveVisibilityState(m)) toast("err", t("visibilityNeedOne"))
      updateVisPopoverDom()
      return
    }
    if (action === "vis-fold") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      const p = el.dataset.provider || ""
      if (m.shut.has(p)) m.shut.delete(p)
      else m.shut.add(p)
      updateVisPopoverDom()
      return
    }
    if (action === "vis-view") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      const v = el.dataset.view || "all"
      m.view = v
      if (v === "order") {
        const ids = m.models.filter((x) => !m.hidden.has(x.id)).map((x) => x.id)
        if (Array.isArray(m.order) && m.order.length) {
          const pos = new Map(m.order.map((id, i) => [id, i]))
          ids.sort((a, b) => (pos.has(a) ? pos.get(a) : 9999) - (pos.has(b) ? pos.get(b) : 9999))
        }
        m.order = ids
      }
      updateVisPopoverDom({ resetScroll: true })
      return
    }
    if (action === "vis-only") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      m.only = !m.only
      saveVisibilityState(m)
      updateVisPopoverDom()
      return
    }
    if (action === "vis-hide-all" || action === "vis-show-all") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      if (action === "vis-hide-all") {
        if (!m.armHide) {
          m.armShow = false
          m.armHide = true
          updateVisPopoverDom()
          return
        }
        const cur = exposedFor(m.serverId, m.kind)?.desired?.model
        const keep = m.models.some((x) => x.id === cur) ? cur : m.models[0]?.id
        m.hidden = new Set(m.models.filter((x) => x.id !== keep).map((x) => x.id))
        m.armHide = false
      } else {
        if (!m.armShow) {
          m.armHide = false
          m.armShow = true
          updateVisPopoverDom()
          return
        }
        m.hidden = new Set()
        m.armShow = false
      }
      saveVisibilityState(m)
      updateVisPopoverDom()
      return
    }
    if (action === "vis-default-order") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      m.order = null
      saveVisibilityState(m)
      updateVisPopoverDom()
      return
    }
    if (action === "vis-by") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      const next = el.dataset.by === "maker"
      if (m.byMaker !== next) {
        m.byMaker = next
        state.modelsByPref = next ? "maker" : ""
        keptWrite("ssh-agents.modelsBy", next ? "maker" : "")
        api("api/ui-state", { method: "POST", body: { modelsBy: state.modelsByPref } }).catch(() => {})
        m.provider = ""
        m.query = ""
        m.shut = new Set()
        const input = popLayerEl.querySelector("#vis-search")
        if (input) input.value = ""
      }
      updateVisPopoverDom({ resetScroll: true })
      return
    }
    if (action === "toggle-setting" || action === "pref-toggle") {
      const serverId = el.dataset.serverId
      const kind = el.dataset.kind
      const key = el.dataset.key
      const ex = exposedFor(serverId, kind)
      if (!ex) return
      const def = settingsSchemaFor(kind).find((d) => d.key === key)
      if (!def) return
      const cur = settingValue(ex, def)
      saveSetting(serverId, kind, key, !cur, def)
      return
    }
    if (action === "pick-quick") {
      saveQuick(el.dataset.value)
      return
    }
    if (action === "rotate-key") {
      e.stopPropagation()
      return armAction("rotate-key", () => rotateGatewayKey())
    }
    if (action === "setup-create-key") return setupCreateKey()
    if (action === "confirm-gateway") return confirmGatewayUrl(el.dataset.serverId, el.dataset.url)
    if (action === "finish-setup") return finishSetup()
    if (action === "hide-setup-guide") return hideSetupGuide()
    if (action === "open-setup") return openSetupWizard()
    if (action === "save-server") return submitModal()
    if (action === "open-model") {
      if (state.modal?.mode === "model" && state.modal.anchorEl === el) {
        closePopoverOnly()
        return
      }
      return openModelModal(el.dataset.serverId, el.dataset.kind, el)
    }
    if (action === "pick-filter") {
      const m = state.modal
      if (!m || m.mode !== "model") return
      m.filter = el.dataset.filter || "all"
      updateModelPickerDom({ resetScroll: true })
      return
    }
    if (action === "toggle-favorite") {
      const m = state.modal
      if (!m || m.mode !== "model") return
      const id = el.dataset.modelId
      const favs = favoriteSet()
      if (favs.has(id)) favs.delete(id)
      else favs.add(id)
      saveFavorites()
      updateModelPickerDom()
      return
    }
    if (action === "choose-model") {
      if (el.dataset.disabled === "1") {
        toast("err", t("modelNotAllowed"))
        return
      }
      return chooseModel(el.dataset.modelId)
    }
    if (action === "choose-own") return chooseOwn()
    if (action === "pick-provider") {
      const m = state.modal
      if (!m || m.mode !== "model") return
      m.provider = el.dataset.provider || ""
      render()
      return
    }
    if (action === "open-settings") return openSettingsModal(el.dataset.serverId, el.dataset.kind)
    if (action === "toggle-connect") return toggleConnect(el.dataset.serverId, el.dataset.kind, el)
    if (action === "pick-model") {
      const m = state.modal
      if (!m || m.mode !== "model") return
      const id = el.dataset.modelId
      if (id === "__own__") {
        m.selected = "__own__"
        updateModelSelectionUi()
        return
      }
      if (el.dataset.disabled === "1") {
        toast("err", t("modelNotAllowed"))
        return
      }
      if (!m.models.some((x) => x.id === id)) return
      m.selected = id
      updateModelSelectionUi()
      return
    }
    if (action === "refresh-models") return refreshModelModal()
    if (action === "confirm-model") return submitModel()
    if (action === "save-settings") return submitSettings()
    if (action === "select-all-models" || action === "clear-all-models") {
      const form = document.getElementById("settings-form")
      if (!form) return
      const on = action === "select-all-models"
      for (const b of form.querySelectorAll('input[name="allowed-model"]')) b.checked = on
      syncVisibilityUi()
      return
    }
  })

  document.addEventListener("input", (e) => {
    const el = e.target
    if (el?.id === "model-search") {
      const m = state.modal
      if (!m || m.mode !== "model") return
      m.query = el.value || ""
      const list = document.getElementById("model-list")
      if (list) list.innerHTML = renderModelList(m)
    }
    if (el?.id === "vis-search") {
      const m = state.modal
      if (!m || m.mode !== "visibility") return
      m.query = el.value || ""
      const list = document.getElementById("model-list")
      if (list) list.innerHTML = renderVisList(m)
    }
  })

  document.addEventListener("change", (e) => {
    const el = e.target
    if (!el) return
    if (el.name === "visibility-mode") {
      if (state.modal?.mode === "settings") state.modal.visibilityMode = el.value
      syncVisibilityUi()
      return
    }
    if (el.name === "allowed-model") {
      syncVisibilityUi()
      return
    }
    const prefKey = el.dataset?.prefKey
    if (prefKey) {
      const serverId = el.dataset.serverId
      const kind = el.dataset.kind
      const ex = exposedFor(serverId, kind)
      if (!ex) return
      const def = settingsSchemaFor(kind).find((d) => d.key === prefKey)
      if (!def) return
      const value = def.type === "text" ? String(el.value || "").trim() : String(el.value || "")
      saveSetting(serverId, kind, prefKey, value, def)
    }
  })

  document.addEventListener("dragstart", (e) => {
    const row = e.target.closest?.(".am-or[draggable]")
    if (!row) return
    state.dragIndex = Number(row.dataset.orderIndex)
    e.dataTransfer.effectAllowed = "move"
    try { e.dataTransfer.setData("text/plain", row.dataset.orderId || "") } catch {}
  })

  document.addEventListener("dragover", (e) => {
    if (state.dragIndex === null) return
    if (e.target.closest?.(".am-or[draggable]")) e.preventDefault()
  })

  document.addEventListener("drop", (e) => {
    const m = state.modal
    if (!m || m.mode !== "visibility" || state.dragIndex === null) return
    const row = e.target.closest?.(".am-or[draggable]")
    if (!row) return
    e.preventDefault()
    const from = state.dragIndex
    const to = Number(row.dataset.orderIndex)
    state.dragIndex = null
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return
    const visible = m.models.filter((x) => !m.hidden.has(x.id))
    let ids = Array.isArray(m.order) && m.order.length ? [...m.order] : visible.map((x) => x.id)
    for (const x of visible) if (!ids.includes(x.id)) ids.push(x.id)
    ids = ids.filter((id) => visible.some((x) => x.id === id))
    const [moved] = ids.splice(from, 1)
    ids.splice(to, 0, moved)
    m.order = ids
    saveVisibilityState(m)
    updateVisPopoverDom()
  })

  document.addEventListener("dragend", () => {
    state.dragIndex = null
  })

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.popover) {
      state.popover = null
      render()
      return
    }
    if (e.key === "Escape" && state.modal) {
      closeModal()
      return
    }
    if (
      e.key === "Enter" &&
      state.modal &&
      (state.modal.mode === "add" || state.modal.mode === "edit") &&
      !e.isComposing &&
      e.target?.tagName === "INPUT"
    ) {
      e.preventDefault()
      submitModal()
    }
  })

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
      state.models = b.models || []
      state.modelsError = b.modelsError || ""
      state.agentSettings = b.agentSettings || {}
      state.codexSettings = b.codexSettings || state.agentSettings.codex || []
      state.exposed = b.exposed || []
      state.uiState = b.uiState || { favorites: [], modelsBy: "" }
      state.setup = b.setup || null
      state.modelFavorites = new Set(Array.isArray(state.uiState.favorites) ? state.uiState.favorites : [])
      state.modelsByPref = state.uiState.modelsBy === "maker" ? "maker" : ""
      state.overviewJson = JSON.stringify({ servers: state.servers, exposed: state.exposed })
      state.activity = (b.logs || []).slice(-40).reverse().map((l) => ({ t: l.t, level: l.level, text: l.msg }))
      state.ready = true
      if (!state.selectedId || !state.servers.some((s) => s.id === state.selectedId)) {
        state.selectedId = state.servers[0]?.id || ""
      }
      startPolling()
      render()
      loadGatewayKey()
      loadProviderIcons()
      const sel = state.servers.find((s) => s.id === state.selectedId)
      if (sel && !sel.probe) runProbe(sel.id)
    } catch (e) {
      state.error = e?.message || String(e)
      render()
    }
  }

  init()
})()
