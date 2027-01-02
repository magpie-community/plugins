(() => {
  const $ = id => document.getElementById(id);
  const token = document.querySelector('meta[name="hindsight-token"]').content;
  const defaults = {
    hindsight_api: "http://127.0.0.1:8888", bank: "hermes", recall_max_tokens: 1024,
    recall_budget: "low", recall_tags_match: "any_strict", retain_observation_scopes: "",
    injection_max_bytes: 16384, max_replay_blocks: 8, gatewayTimeoutMs: 5000, capture: false,
    recall_prefer_observations: false, port: 3482,
    allowRemote: false, allowInsecureHttp: false
  };
  const numeric = ["recall_max_tokens", "max_replay_blocks", "injection_max_bytes", "gatewayTimeoutMs", "port"];
  const checks = ["capture", "recall_prefer_observations", "allowRemote", "allowInsecureHttp"];
  const recallTypeBoxes = [
    ["observation", "recall_type_observation"],
    ["world", "recall_type_world"],
    ["experience", "recall_type_experience"]
  ];
  const owners = { auto: "自动", gateway: "网关处理", native: "交给原生", off: "关闭网关" };
  const optionsText = {
    connected: "已连接", unavailable: "服务不可用", timeout: "请求超时", unauthorized: "鉴权被拒", "rate-limited": "触发限流",
    "method-not-allowed": "服务不支持此操作", conflict: "操作冲突", invalid: "返回无法识别", "invalid-options": "配置无效", "not-found": "接口不存在",
    "check-busy": "刚检查过或正在检查，请稍后重试", "service-unavailable": "工作台暂时不可用",
    unverified: "待验证", "not-listed": "未找到该记忆库", accessible: "可正常访问", listed: "已找到"
  };
  const explanations = {
    "service-agent": "服务内部请求，跳过网关",
    "native-active": "发现有效的原生配置，网关跳过", "manual-native": "已选择原生处理，网关会跳过", "policy-off": "已手动关闭",
    "capture-off": "网关写入总开关未开启", "legacy-selected": "沿用旧名单（网关处理）", "legacy-excluded": "旧名单规则已排除",
    "native-unknown": "原生状态尚未确认", "native-unsupported": "暂时无法自动识别原生配置",
    "native-history-only": "有原生日志，但未找到当前配置",
    "native-installed-unverified": "发现原生插件配置，尚未确认是否启用",
    "native-profile-unknown": "存在多套配置，建议手动确认",
    "gateway-enabled": "由网关接管", "gateway-fallback": "未发现生效的原生配置，由网关处理", "native-conflict": "网关和原生配置可能重复处理"
  };
  const evidence = {
    disabled: "原生插件已关闭", wired: "已检测到原生插件", scoped: "已检测到原生插件（按项目生效）",
    "other-provider": "Hermes 当前使用其他记忆后端", "hermes-provider": "Hermes 原生 Hindsight 后端",
    "no-supported-integration": "在常见目录中未发现原生插件配置",
    "custom-hook": "发现自定义召回钩子",
    "installed-profile": "配置目录里有 Hindsight 插件",
    "multiple-profiles": "存在多套本机配置",
    "separate-profile": "使用独立配置目录",
    unsupported: "暂不支持自动检测，可手动切换",
    observed: "仅有历史原生日志", unknown: "暂未核实本机配置"
  };
  const codes = {
    seen: "收到请求", applied: "已注入", hit: "命中", empty: "无相关记忆", reused: "复用本轮缓存", restored: "历史变化后恢复了本轮记忆", "already-injected": "请求已有记忆块", timeout: "超时", unavailable: "服务不可用",
    "rate-limited": "触发限流", conflict: "操作冲突", "not-found": "接口不存在", budget: "等待时间不足", cooldown: "刚才请求失败，稍后重试", busy: "达到并发上限",
    cancelled: "请求已取消", unauthorized: "鉴权失败", invalid: "配置或响应无效", continuation: "工具返回后未找到对应记忆", skipped: "跳过",
    submitted: "已提交", processing: "整理中", completed: "已入库", failed: "入库失败", duplicate: "已去重",
    unconfirmed: "待确认提交结果", unidentified: "缺少轮次标识", pending: "排队中", unknown: "状态未知",
    "method-not-allowed": "服务不支持此操作", "bank-unverified": "无法核实目标记忆库",
    ...explanations
  };
  const phases = { request: "请求", injection: "注入", recall: "召回", capture: "写入", policy: "策略" };
  const failures = new Set(["timeout", "unavailable", "rate-limited", "unauthorized", "not-found", "method-not-allowed", "conflict", "invalid", "budget", "bank-unverified"]);
  const queryOutcomes = new Set(["hit", "empty", ...failures].filter(code => code !== "budget"));
  const hardRecallFailures = [...failures].filter(code => code !== "budget");
  const skippedRecallCodes = new Set(["cooldown", "busy", "cancelled", "budget"]);
  const nativeReasons = new Set(["native-active", "manual-native"]);
  const date = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const shortHour = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const shortDay = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });
  const number = new Intl.NumberFormat("zh-CN");
  const fmt = n => Number.isFinite(n) ? number.format(n) : "—";
  const fmtBytes = b => !Number.isFinite(b) || b <= 0 ? "0 B" : b < 1024 ? b + " B" : (b / 1024).toFixed(b < 10240 ? 1 : 0) + " KB";
  const time = n => n ? date.format(n) : "—";
  let eventActionFilter = "all";
  const waiting = new Map();
  let counter = 1000;
  let host, saved, dirty = false, busy = false, visible = true, stale = false;
  let baselineSnapshot = "";
  let snapshot = { agents: [], activity: { rows: [], recent: [] } };
  let stats = snapshot.activity;
  let hints = [];
  let draftRules = Object.create(null);
  let previewRows;
  let previewSeq = 0;
  let previewTimer;
  let activePanel = "agents";
  let bankCatalog = [];
  let pendingReconnect;
  const copyResetTimers = new WeakMap();

  function show(id, text, tone = "") {
    const node = $(id);
    node.textContent = text;
    node.dataset.tone = tone;
  }

  function node(tag, text, className) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function theme(data) {
    if (typeof data?.dark === "boolean") document.documentElement.dataset.theme = data.dark ? "dark" : "light";
  }

  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++counter;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error("host-timeout")); },
        method === "options.set" ? 30000 : 8000);
      waiting.set(id, { resolve, reject, timer });
      parent.postMessage({ magpie: 1, id, method, params }, host?.origin || "*");
    });
  }

  window.addEventListener("message", event => {
    if (event.source !== parent || (host?.origin && event.origin !== host.origin)) return;
    const message = event.data;
    if (message?.magpie !== 1) return;
    if (message.event === "theme") return theme(message.data);
    if (message.event === "visibility") {
      visible = message.data?.visible !== false;
      if (visible) { void refresh(); void local(); }
      else clearTimeout(localTimer);
      return;
    }
    const entry = waiting.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    waiting.delete(message.id);
    if (message.error) entry.reject(new Error("host-error"));
    else entry.resolve({ data: message.result, origin: event.origin !== "null" ? event.origin : "" });
  });

  const staleDraft = "工作台已重载。草稿仍在本页，请先记下改动，再点「放弃更改并刷新」。";

  async function api(path, data) {
    if (stale) throw new Error("expired");
    const response = await fetch(new URL("./api/" + path, location.href), {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
      headers: { "x-hindsight-token": token, "content-type": "application/json" },
      body: JSON.stringify(data ?? {}), signal: AbortSignal.timeout(path === "models" || data?.mode === "reflect" ? 32000 : 12000)
    });
    if (response.status === 403 && response.headers.get("x-hindsight-workbench") === "expired" && !stale && !pendingReconnect) {
      // Another listener on the same port can also respond with 403. Only
      // reload a recognized workbench and keep unsaved edits on screen.
      stale = true;
      if (!busy && !dirty) location.reload();
      else {
        clearTimeout(localTimer);
        renderWeb({ error: "expired" });
        renderJob(null);
        show("api-state", "连接待刷新", "warn");
        $("web-refresh").disabled = $("update").disabled = $("check-updates").disabled = true;
        $("discard").textContent = "放弃更改并刷新";
        buttons();
        show("status", staleDraft, "warn");
      }
    }
    if (!response.ok) throw new Error("local-service");
    return response.json();
  }

  function panels(id) {
    activePanel = id;
    for (const button of document.querySelectorAll("[data-panel]")) {
      const selected = button.dataset.panel === id;
      $("panel-" + button.dataset.panel).hidden = !selected;
      if (selected) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    // Sandboxed Magpie frames may have an opaque origin.
    try {
      const url = new URL(location.href);
      url.searchParams.set("panel", id);
      url.searchParams.delete("saved");
      history.replaceState(null, "", url.href);
    } catch { /* Saving still preserves the active page explicitly. */ }
    if (id === "activity") void refreshStats();
    if (id === "service") void local("status");
    if (id === "memories") {
      syncMemoryBanks();
      refreshMemoryPanel();
    }
  }

  function buttons() {
    $("save").disabled = !saved || !dirty || busy || stale;
    $("discard").disabled = !saved || (!dirty && !stale) || busy;
    $("check-draft").disabled = !saved || busy || stale;
    for (const id of ["agent_mode", "auth-mode"]) $(id).disabled = !saved || busy;
    $("save").disabled ||= !!authError();
    for (const id of [...Object.keys(defaults), "recall_tags", ...recallTypeBoxes.map(([, boxId]) => boxId)]) $(id).disabled = !saved || busy;
    for (const menu of [
      ...$("panel-agents").querySelectorAll("select"),
      ...$("agent-rows").querySelectorAll("select"),
      ...$("unsupported-rows").querySelectorAll("select")
    ]) {
      if (menu.dataset?.agent) menu.disabled = !saved || busy;
    }
    for (const btn of $("panel-agents").querySelectorAll("button")) {
      if (btn.dataset?.removeAgent) btn.disabled = !saved || busy;
    }
    $("add-agent").disabled = !saved || busy || $("agent_mode").value === "legacy";
  }

  // Compare host options independently of JSON object order, including unknown fields.
  function optionSnapshot(options) {
    return JSON.stringify(options, (_, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  }

  function normalizedDraft(data) {
    const mode = data.agent_mode ?? (Object.hasOwn(data, "agents") ? "legacy" : "auto");
    const policies = Object.create(null);
    for (const [key, policy] of Object.entries(data.agent_policies ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      const id = agentId(key);
      if (!id || !policy || typeof policy !== "object") continue;
      const entry = { recall: policy.recall ?? "auto", capture: policy.capture ?? "auto" };
      if (policy.bank) entry.bank = policy.bank;
      policies[id] = entry;
    }
    const tags = Array.isArray(data.recall_tags)
      ? [...new Set(data.recall_tags.map(v => String(v).trim()).filter(Boolean))]
      : [];
    const types = Array.isArray(data.recall_types)
      ? [...new Set(data.recall_types.map(v => String(v).trim()).filter(Boolean))].sort()
      : [];
    const out = {};
    for (const key of Object.keys(defaults)) {
      out[key] = checks.includes(key) ? data[key] === true
        : numeric.includes(key) ? (Number(data[key] ?? defaults[key]) || 0) : String(data[key] ?? defaults[key]).trim();
    }
    out.auth = $("auth-mode").value;
    out.agent_mode = mode;
    out.agent_policies = policies;
    out.recall_tags = tags;
    out.recall_types = types;
    return JSON.stringify(out);
  }

  let bankSeq = 0, savedCatalog = [];
  function authError() {
    return $("auth-mode").value === "migrate"
      ? "检测到旧版明文密钥，已暂停使用。请改用环境变量或无需密钥，验证后保存以移除旧值。" : "";
  }

  function renderAuth() {
    const mode = $("auth-mode").value;
    $("api_key_env").hidden = mode !== "env";
    $("http-option").hidden = !$("allowRemote").checked;
    const error = authError();
    const note = mode === "none" && (saved?.api_key || saved?.api_key_env)
      ? "将先验证匿名访问权限，再移除插件的密钥设置。" : "";
    $("auth-help").hidden = !error && !note;
    show("auth-help", error || note, error ? "warn" : "");
  }

  function draftPayload(edits = values()) {
    const error = authError();
    if (error) throw Error(error);
    const options = { ...saved, ...edits };
    delete options.api_key;
    options.api_key_env = $("auth-mode").value === "env" ? "MAGPIE_HINDSIGHT_API_KEY" : "";
    return { options };
  }

  function renderCatalog(banks, partial = false) {
    bankCatalog = banks;
    $("bank-options").replaceChildren(...banks.map(bank => new Option(bank.name || bank.id, bank.id)));
    show("bank-catalog-note", "可选择 " + fmt(banks.length) + " 个可用记忆库" +
      (partial ? "，也可输入完整的记忆库 ID" : "") + "。保存时将验证所选记忆库。");
  }

  function fill(options) {
    $("auth-mode").value = options.api_key ? "migrate" : options.api_key_env ? "env" : "none";
    bankSeq++;
    renderCatalog(savedCatalog);
    $("auth-mode").removeAttribute("aria-invalid");
    for (const [id, fallback] of Object.entries(defaults)) {
      if (checks.includes(id)) $(id).checked = options[id] === true;
      else $(id).value = options[id] ?? fallback;
      $(id).removeAttribute("aria-invalid");
    }
    const selectedTypes = new Set(Array.isArray(options.recall_types) ? options.recall_types : []);
    for (const [type, boxId] of recallTypeBoxes) $(boxId).checked = selectedTypes.has(type);
    $("recall_tags").value = Array.isArray(options.recall_tags) ? options.recall_tags.join(", ") : "";
    $("agent_mode").value = options.agent_mode ?? (Object.hasOwn(options, "agents") ? "legacy" : "auto");
    draftRules = Object.create(null);
    for (const [name, policy] of Object.entries(options.agent_policies ?? {})) {
      const id = agentId(name);
      if (id) draftRules[id] = { ...policy };
    }
    $("draft-result").hidden = true;
    renderAuth();
    baselineSnapshot = normalizedDraft(values());
    dirty = false;
    previewRows = undefined;
    previewSeq++;
    buttons();
    renderMode();
  }

  function values() {
    const next = {};
    for (const key of Object.keys(defaults)) {
      next[key] = checks.includes(key) ? $(key).checked
        : numeric.includes(key) ? ($(key).valueAsNumber || 0) : $(key).value.trim();
    }
    next.agent_mode = $("agent_mode").value;
    next.agent_policies = structuredClone(draftRules);
    next.recall_tags = $("recall_tags").value.split(/[,，]/).map(value => value.trim()).filter(Boolean);
    next.recall_types = recallTypeBoxes.filter(([, boxId]) => $(boxId).checked).map(([type]) => type);
    return next;
  }

  function renderMode() {
    const help = {
      legacy: saved?.agents?.length ? "按原始 Agent ID 匹配旧名单，忽略大小写。别名不会合并。" : "旧名单为空时，默认排除 hermes 和 dsh。可切换至自动识别或手动选择。",
      auto: "优先使用原生插件。无法确认原生配置时，网关会跳过对应操作。",
      manual: "只为手动指定的 Agent 启用网关召回或写入。"
    };
    show("mode-help", help[$("agent_mode").value] || "正在读取策略…");
    const timeout = Math.max(0, Math.min(8000, ($("gatewayTimeoutMs").valueAsNumber || 0) - 200));
    show("timeout-help", timeout ? "单次召回最多等 " + timeout + " 毫秒（已预留 200 毫秒给 Magpie）。" : "等待上限太短，网关会自动跳过召回。");
  }

  function changed() {
    renderAuth();
    $("draft-result").hidden = true;
    previewSeq++;
    dirty = normalizedDraft(values()) !== baselineSnapshot;
    buttons();
    renderMode();
    if (stale) return show("status", staleDraft, "warn");
    if (!dirty) {
      previewRows = undefined;
      previewSeq++;
      clearTimeout(previewTimer);
      renderAgents();
      show("status", "与已保存配置一致。");
      return;
    }
    show("status", authError() || "更改尚未保存。", authError() ? "warn" : "");
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void preview(), 160);
  }

  window.addEventListener("beforeunload", event => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  async function preview() {
    const seq = ++previewSeq;
    try {
      // Policy previews need no secret or remote request.
      const options = values();
      if (options.agent_mode === "legacy" && Array.isArray(saved.agents)) options.agents = saved.agents;
      const result = await api("preview", { options, hints });
      if (seq !== previewSeq || !dirty || result.error) return;
      previewRows = result.agents;
      renderAgents();
    } catch { if (stale) show("status", staleDraft, "warn"); }
  }

  function sum(rows, action, codes) {
    return rows.reduce((n, row) => n + (row.action === action && (!codes || codes.has(row.code)) ? row.n : 0), 0);
  }

  function currentRows() {
    return previewRows ?? snapshot.agents ?? [];
  }

  function sumField(rows, field, action, codeSet) {
    return rows.reduce((n, row) => n + (row.action === action && (!codeSet || codeSet.has(row.code)) ? (Number(row[field]) || 0) : 0), 0);
  }

  let checkIssue;
  function renderOverview() {
    const connection = snapshot.connection;
    if (checkIssue) {
      show("api-state", checkIssue.label, "warn");
      show("api-detail", checkIssue.detail, "warn");
      show("bank-state", saved?.bank || snapshot.defaultBank || defaults.bank);
      show("bank-detail", "本次未能核实记忆库");
      show("operation-state", "本次未能读取任务");
    } else if (connection?.api) {
      const connected = connection.api === "connected";
      const dbDown = connection.database === "unavailable";
      const status = dbDown ? "数据库不可用" : connection.api === "unavailable" ? "API 不可用" : "API " + (optionsText[connection.api] || "状态未知");
      show("api-state", status, !connected || dbDown ? "error" : connection.bankStatus === "accessible" ? "good" : "warn");
      const duration = Number.isFinite(connection.ms) ? " · 检查耗时 " + fmt(connection.ms) + " ms" : "";
      const db = connected ? "API 已连接 · " + (dbDown ? "数据库不可用" : "数据库" + (optionsText[connection.database] || "待检查"))
        : status + " · 数据库未检查";
      show("api-detail", connection.field === "api_key_env" ? "请检查密钥环境变量及服务地址。" : db + duration);
      show("bank-state", connection.bank ?? saved?.bank ?? snapshot.defaultBank ?? defaults.bank, connection.bankStatus === "accessible" ? "good" : "warn");
      const stats = connection.stats;
      const label = value => Number.isFinite(value) ? fmt(value) : "未知";
      show("operation-state", stats ? "待处理 " + label(stats.pending) + " · 失败 " + label(stats.failed)
        : "暂无可用统计", stats?.failed ? "warn" : "");
      const memories = connection.stats?.memories;
      const documents = connection.stats?.documents;
      const countPart = Number.isFinite(memories)
        ? " · " + fmt(memories) + " 条记忆" + (Number.isFinite(documents) ? " / " + fmt(documents) + " 份文档" : "")
        : Number.isFinite(documents) ? " · " + fmt(documents) + " 份文档" : "";
      show("bank-detail", (optionsText[connection.bankStatus] || "状态未知") + countPart);
    } else {
      show("api-state", snapshot.invalid ? "配置有误" : "API 待检查", snapshot.invalid ? "warn" : "");
      show("api-detail", "点击“检查连接”验证已保存的地址和默认库");
      show("operation-state", "等待检查");
      show("bank-state", saved?.bank ?? defaults.bank);
      show("bank-detail", "等待检查记忆库状态");
    }
    const last = snapshot.activity?.runtime;
    if (last?.revision && snapshot.revision === last.revision) {
      show("hook-state", "已生效", "good");
      show("hook-detail", "最近请求 " + time(last.last));
    } else {
      show("hook-state", snapshot.invalid ? "配置有误" : last ? "等待下次请求确认" : "尚未收到请求", "warn");
      show("hook-detail", last ? "上次请求 " + time(last.last) + " · 等待新请求" : "从接入 Magpie 的工具发条消息即可检查");
    }
    const rows = snapshot.activity?.rows ?? [];
    const hits = sum(rows, "recall", new Set(["hit"]));
    const attempted = sum(rows, "recall", queryOutcomes);
    const totalMs = sumField(rows, "ms", "recall", queryOutcomes);
    const avgMs = attempted ? Math.round(totalMs / attempted) : 0;
    const injectedBytes = sumField(rows, "bytes", "injection", new Set(["applied"]));
    const reused = sum(rows, "recall", new Set(["reused", "restored"]));
    const hitRate = attempted ? Math.round((hits / attempted) * 100) : 0;
    show("recall-state", attempted ? `${fmt(hits)} / ${fmt(attempted)}（${hitRate}%）` : rows.length ? "暂无网关召回" : "—");
    show("recall-detail", attempted
      ? `平均耗时 ${fmt(avgMs)} ms · 注入 ${fmtBytes(injectedBytes)}` + (reused ? ` · 复用 ${fmt(reused)} 次` : "")
      : rows.length ? `收到 ${fmt(sum(rows, "request", new Set(["seen"])))} 个请求，未记录网关召回查询` : "等待网关请求");
    $("hit-meter").hidden = !attempted;
    $("hit-meter").value = attempted ? hits / attempted : 0;
  }

  function policyCell(agent, action) {
    const td = node("div", undefined, "decision");
    const decision = agent.policy?.[action];
    td.append(node("span", action === "recall" ? "召回" : "写入"));
    if ($("agent_mode").value !== "legacy" && agent.id !== "unknown" && decision?.reason !== "service-agent") {
      const menu = node("select");
      menu.setAttribute("aria-label", agent.name + (action === "recall" ? "召回策略" : "写入策略"));
      menu.dataset.agent = agent.id;
      menu.dataset.action = action;
      const fallback = $("agent_mode").value === "auto" ? "auto" : "off";
      for (const [value, label] of Object.entries(owners)) menu.add(new Option(label, value));
      menu.value = draftRules[agent.id]?.[action] ?? fallback;
      menu.disabled = !saved || busy;
      menu.addEventListener("change", () => {
        if (busy) return;
        const policy = draftRules[agent.id] ?? { recall: fallback, capture: fallback };
        draftRules[agent.id] = { ...policy, [action]: menu.value };
        changed();
      });
      td.append(menu);
    }
    if (decision) {
      const text = explanations[decision.reason] ?? "待确认";
      const detail = node("small", text);
      detail.dataset.tone = decision.reason === "native-conflict" || decision.owner === "pending" ? "warn" : decision.owner === "gateway" ? "good" : "";
      td.append(detail);
    }
    return td;
  }

  function messageRow(tbody, message, columns) {
    const tr = node("tr");
    const td = node("td", message);
    td.colSpan = columns;
    tr.append(td);
    tbody.append(tr);
  }

  function hasPolicy(agent, key) {
    return Object.values(agent.policy ?? {}).some(item => {
      if (key === "unsupported") return item.reason === "native-unsupported";
      if (key === "conflict") return item.reason === "native-conflict";
      return item.owner === key && !(key === "pending" && item.reason === "native-unsupported");
    });
  }

  function bankCell(agent, activeBank) {
    const bank = node("div", undefined, "decision");
    bank.append(node("span", "网关记忆库"));
    const shared = $("bank").value || saved?.bank || snapshot.defaultBank || defaults.bank;
    const picked = (saved ? draftRules[agent.id]?.bank : agent.bankOverride) || "";
    if ($("agent_mode").value !== "legacy" && agent.id !== "unknown" && agent.policy?.recall.reason !== "service-agent" && saved) {
      const selector = node("select", undefined, "bank-select");
      selector.dataset.agent = agent.id;
      selector.dataset.action = "bank";
      selector.setAttribute("aria-label", agent.name + " 网关记忆库");
      selector.add(new Option("继承 " + shared, ""));
      const available = new Set([...bankCatalog.map(bank => bank.id), shared, picked].filter(Boolean));
      for (const id of available) selector.add(new Option(id, id));
      selector.value = picked;
      selector.title = picked || ("继承 " + shared);
      selector.disabled = busy;
      selector.addEventListener("change", () => {
        if (busy) return;
        const fallback = $("agent_mode").value === "auto" ? "auto" : "off";
        const rule = { recall: fallback, capture: fallback, ...(draftRules[agent.id] ?? {}) };
        if (selector.value) rule.bank = selector.value;
        else delete rule.bank;
        selector.title = selector.value || ("继承 " + shared);
        draftRules[agent.id] = rule;
        changed();
      });
      bank.append(selector);
    } else if (activeBank) {
      bank.append(node("strong", agent.gatewayBank ?? shared));
      bank.append(node("small", agent.bankOverride ? "为此 Agent 单独指定的库" : "网关使用默认记忆库"));
    }
    if (agent.native?.bank) bank.append(node("small",
      (agent.native.evidence === "installed-profile" ? "原生插件指定的库 " : "原生记忆库 ") + agent.native.bank));
    else if (hasPolicy(agent, "native") || agent.native?.variableBank)
      bank.append(node("small", agent.native?.variableBank ? "原生记忆库随会话或项目变化" : "尚未确认原生记忆库"));
    const proof = evidence[agent.native?.evidence] ?? "尚未确认原生插件配置";
    bank.append(node("small", agent.native?.evidence === "observed" && agent.activity?.last ? proof + " · " + time(agent.activity.last) : proof));
    return bank;
  }

  function actionLabel(owner, action) {
    if (owner === "gateway") return "网关" + action;
    if (owner === "native") return "原生" + action;
    return action + (owner === "off" ? "已关闭" : "待确认");
  }

  const expandedAgents = new Set();
  function renderAgents() {
    const agents = currentRows();
    const keyword = $("filter-agent").value.trim().toLowerCase();
    const filter = $("filter-policy").value;
    const tbody = $("agent-rows");
    const unsupBody = $("unsupported-rows");
    const unsupGroup = $("unsupported-group");
    const focused = document.activeElement?.dataset;
    // Changing ownership must not move the row while its controls are in use.
    const original = new Map((snapshot.agents ?? []).map(agent => [agent.id, agent]));
    const rank = agent => hasPolicy(agent, "conflict") ? 0 : hasPolicy(agent, "gateway") ? 1 : hasPolicy(agent, "native") ? 2 : agent.connected ? 3 : 4;
    const selected = agents.filter(agent => (!keyword || (agent.name + " " + agent.id).toLowerCase().includes(keyword)) &&
      (filter === "all" || hasPolicy(agent, filter))).sort((a, b) => rank(original.get(a.id) ?? a) - rank(original.get(b.id) ?? b) || a.name.localeCompare(b.name));
    tbody.replaceChildren();
    unsupBody.replaceChildren();
    show("agent-count", fmt(agents.length));
    const when = snapshot.discoveredAt ? "最近扫描 " + time(snapshot.discoveredAt) : "正在扫描…";
    show("discovery", when);
    for (const button of document.querySelectorAll("[data-filter]")) {
      const key = button.dataset.filter;
      button.setAttribute("aria-pressed", String(key === filter));
      show("count-" + key, fmt(agents.filter(agent => hasPolicy(agent, key)).length));
    }
    const gateways = agents.filter(agent => hasPolicy(agent, "gateway"));
    const overrides = gateways.filter(agent => agent.bankOverride).length;
    const shared = saved?.bank || snapshot.defaultBank || defaults.bank;
    const nextBank = $("bank").value || defaults.bank;
    show("shared-bank", dirty && nextBank !== shared ? nextBank + "（未保存）" : shared);
    show("bank-coverage", fmt(gateways.length - overrides) + " 个 Agent 使用默认库，" + fmt(overrides) + " 个单独指定了库");
    const byAgent = new Map();
    for (const row of snapshot.activity?.rows ?? []) {
      if (!byAgent.has(row.agent)) byAgent.set(row.agent, []);
      byAgent.get(row.agent).push(row);
    }
    const buildRow = agent => {
      const tr = node("details", undefined, "agent");
      tr.dataset.conflict = String(hasPolicy(agent, "conflict"));
      tr.open = expandedAgents.has(agent.id);
      tr.addEventListener("toggle", () => {
        if (!tr.isConnected) return;
        if (tr.open) expandedAgents.add(agent.id);
        else expandedAgents.delete(agent.id);
      });
      const header = node("summary");
      const identity = node("div");
      const glyph = node("span", agent.name.slice(0, 1).toUpperCase(), "glyph");
      glyph.dataset.color = String(agent.id.charCodeAt(0) % 6);
      const custom = node("div", undefined, "agent-footer");
      const titleSpan = node("span", agent.name, "agent-name");
      if (agent.mcp) titleSpan.append(node("span", "发现 MCP 配置", "mcp-pill"));
      identity.append(titleSpan);
      const agentRows = byAgent.get(agent.id) ?? [];
      identity.append(node("small", (agent.name === agent.id ? "" : agent.id + " · ") +
        (agentRows.length || agent.fromUsage ? "有网关请求" : agent.connected ? "已有 Magpie 接入记录" : agent.installed ? "发现配置目录" : "等待网关请求")));
      if ($("agent_mode").value !== "legacy" && saved && agent.id !== "unknown" && Object.hasOwn(draftRules, agent.id)) {
        const isCustom = !agent.installed && !agent.connected && !agent.fromUsage && !agent.activity && !agentRows.length;
        const actionBtn = node("button", isCustom ? "移除" : "重置", "secondary compact row-action");
        actionBtn.type = "button";
        actionBtn.dataset.removeAgent = agent.id;
        actionBtn.setAttribute("aria-label", (isCustom ? "移除自定义 Agent " : "重置策略 ") + agent.name);
        actionBtn.disabled = busy;
        actionBtn.addEventListener("click", () => {
          if (busy) return;
          delete draftRules[agent.id];
          changed();
          show("status", (isCustom ? "已移除自定义 Agent「" : "已重置 Agent「") + agent.name + "」" + (dirty ? "（未保存）" : "。"));
        });
        custom.append(actionBtn);
      }
      const bank = bankCell(agent, hasPolicy(agent, "gateway"));
      const queries = sum(agentRows, "recall", queryOutcomes);
      const requests = sum(agentRows, "request", new Set(["seen"]));
      const hits = sum(agentRows, "recall", new Set(["hit"]));
      const avgMs = queries ? Math.round(sumField(agentRows, "ms", "recall", queryOutcomes) / queries) : 0;
      const runtime = node("div", queries ? `查询 ${fmt(queries)} 次，命中 ${fmt(hits)} 次`
        : requests ? "未触发网关召回" : "暂无请求");
      if (agentRows.length) {
        const injected = sum(agentRows, "injection", new Set(["applied"]));
        const retained = sum(agentRows, "capture", new Set(["completed"]));
        const yielded = sum(agentRows, "policy", nativeReasons);
        if (queries || injected || retained) runtime.append(node("small", (avgMs ? `平均 ${fmt(avgMs)} ms · ` : "") + "注入 " + fmt(injected) + " 次 · 写入 " + fmt(retained) + " 次"));
        else if (yielded) runtime.append(node("small", "网关按原生策略跳过 " + fmt(yielded) + " 次召回"));
        else if (requests) runtime.append(node("small", fmt(requests) + " 个网关请求"));
        runtime.append(node("small", "最近 " + time(Math.max(...agentRows.map(row => row.last || 0)))));
      }
      const owner = agent.policy?.recall?.owner || "pending";
      const captureOwner = agent.policy?.capture?.owner || "pending";
      const label = owner === captureOwner ? owners[owner] || "待确认"
        : actionLabel(owner, "召回") + " · " + actionLabel(captureOwner, "写入");
      const state = node("span", hasPolicy(agent, "conflict") ? "可能重复 · " + label : label, "owner");
      state.dataset.tone = hasPolicy(agent, "conflict") || hasPolicy(agent, "pending") ? "warn" : hasPolicy(agent, "gateway") ? "accent" : "";
      header.append(glyph, identity, state);
      const body = node("div", undefined, "agent-body");
      custom.append(runtime);
      body.append(policyCell(agent, "recall"), policyCell(agent, "capture"), bank, custom);
      tr.append(header, body);
      return tr;
    };
    const shouldFold = filter === "all" && !keyword;
    let primaryCount = 0, foldedCount = 0;
    for (const agent of selected) {
      const hasActivity = byAgent.has(agent.id) || agent.fromUsage;
      const isNoise = shouldFold && hasPolicy(original.get(agent.id) ?? agent, "unsupported") && !hasActivity && !saved?.agent_policies?.[agent.id] && original.has(agent.id);
      if (isNoise) { unsupBody.append(buildRow(agent)); foldedCount++; }
      else { tbody.append(buildRow(agent)); primaryCount++; }
    }
    if (!primaryCount) {
      tbody.append(node("p", agents.length ? (foldedCount ? "可展开下方分组查看其他 Agent。" : "没有符合筛选条件的 Agent。") : "暂无识别结果，可重新识别或添加自定义 Agent。", "empty"));
    }
    unsupGroup.hidden = foldedCount === 0;
    show("unsupported-summary", "暂不支持自动检测且无网关记录（" + fmt(foldedCount) + "）· 点击展开");
    if (focused?.agent) {
      [...$("panel-agents").querySelectorAll("select")].find(input => input.dataset.agent === focused.agent && input.dataset.action === focused.action)?.focus({ preventScroll: true });
    }

    const agentFilter = $("stats-agent");
    const savedFilter = agentFilter.value;
    agentFilter.replaceChildren(new Option("全部 Agent", ""));
    for (const agent of agents) agentFilter.add(new Option($("agent_mode").value === "legacy" && agent.id !== agent.name ? agent.name + " (" + agent.id + ")" : agent.name, agent.id));
    agentFilter.value = agents.some(agent => agent.id === savedFilter) ? savedFilter : "";

    const simAgent = $("sim-agent");
    if (simAgent) {
      const prevSim = simAgent.value;
      simAgent.replaceChildren();
      const simList = agents.filter(agent => agent.id !== "unknown");
      if (!simList.length) simAgent.add(new Option("Claude Code (claude)", "claude"));
      for (const agent of simList) simAgent.add(new Option(agent.name + (agent.name === agent.id ? "" : " (" + agent.id + ")"), agent.id));
      simAgent.value = simList.some(agent => agent.id === prevSim) ? prevSim : (simList[0]?.id || "claude");
    }
  }

  function svgEl(tag, attrs = {}, text) {
    const el = document.createElementNS ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function renderTrendChart(series, hours) {
    const box = $("activity-chart");
    if (!box) return;
    box.replaceChildren();
    if (!series.length) {
      box.append(node("p", "此时段暂无趋势数据。", "callout"));
      return;
    }
    const bucketMs = hours <= 24 ? 3600000 : hours <= 168 ? 6 * 3600000 : 24 * 3600000;
    const map = new Map();
    for (const row of series) {
      const slot = Math.floor(row.hour / bucketMs) * bucketMs;
      const entry = map.get(slot) ?? { slot, req: 0, hit: 0, miss: 0 };
      if (row.action === "request" && row.code === "seen") entry.req += row.n;
      else if (row.action === "recall" && row.code === "hit") entry.hit += row.n;
      else if (row.action === "recall" && row.code !== "hit" && queryOutcomes.has(row.code)) entry.miss += row.n;
      map.set(slot, entry);
    }
    const points = [...map.values()].sort((a, b) => a.slot - b.slot).slice(-24);
    const maxVal = Math.max(1, ...points.map(p => Math.max(p.req, p.hit + p.miss)));
    const width = 520, height = 148, padL = 28, padR = 8, padT = 10, padB = 24;
    const plotW = width - padL - padR, plotH = height - padT - padB;
    const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "trend-svg", role: "img", "aria-label": "请求与召回时间趋势图" });
    for (const frac of [0, 0.5, 1]) {
      const y = Math.round(padT + plotH * (1 - frac));
      svg.append(svgEl("line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "trend-grid" }));
      svg.append(svgEl("text", { x: padL - 4, y: y + 3, "text-anchor": "end", class: "trend-label" }, fmt(Math.round(maxVal * frac))));
    }
    const step = plotW / Math.max(1, points.length);
    const barW = Math.max(4, Math.min(18, step * 0.62));
    const labelEvery = Math.max(1, Math.ceil(points.length / 6));
    points.forEach((p, idx) => {
      const cx = padL + idx * step + step / 2;
      const x = cx - barW / 2;
      const reqH = Math.round((p.req / maxVal) * plotH);
      const hitH = Math.round((p.hit / maxVal) * plotH);
      const missH = Math.round((p.miss / maxVal) * plotH);
      const label = hours <= 24 ? shortHour.format(p.slot) : shortDay.format(p.slot);
      const tip = `${time(p.slot)} · 请求 ${fmt(p.req)} · 命中 ${fmt(p.hit)} · 空/失败 ${fmt(p.miss)}`;
      if (reqH > 0) {
        const r = svgEl("rect", { x: x.toFixed(1), y: (padT + plotH - reqH).toFixed(1), width: barW.toFixed(1), height: reqH, rx: 2, class: "trend-bar-req" });
        r.append(svgEl("title", {}, tip));
        svg.append(r);
      }
      if (hitH > 0) {
        const r = svgEl("rect", { x: x.toFixed(1), y: (padT + plotH - hitH).toFixed(1), width: barW.toFixed(1), height: hitH, rx: 2, class: "trend-bar-hit" });
        r.append(svgEl("title", {}, tip));
        svg.append(r);
      }
      if (missH > 0) {
        const r = svgEl("rect", { x: x.toFixed(1), y: (padT + plotH - hitH - missH).toFixed(1), width: barW.toFixed(1), height: missH, rx: 2, class: "trend-bar-miss" });
        r.append(svgEl("title", {}, tip));
        svg.append(r);
      }
      if (idx % labelEvery === 0 || idx === points.length - 1) {
        svg.append(svgEl("text", { x: cx.toFixed(1), y: height - 6, "text-anchor": "middle", class: "trend-label" }, label));
      }
    });
    box.append(svg);
  }

  function renderAgentBreakdown(rows) {
    const box = $("agent-breakdown");
    if (!box) return;
    box.replaceChildren();
    const byAgent = new Map();
    for (const row of rows) {
      const entry = byAgent.get(row.agent) ?? { id: row.agent, req: 0, hit: 0, attempted: 0, ms: 0, bytes: 0, completed: 0 };
      if (row.action === "request" && row.code === "seen") entry.req += row.n;
      if (row.action === "recall" && queryOutcomes.has(row.code)) {
        entry.attempted += row.n;
        entry.ms += Number(row.ms) || 0;
        if (row.code === "hit") entry.hit += row.n;
      }
      if (row.action === "injection" && row.code === "applied") entry.bytes += Number(row.bytes) || 0;
      if (row.action === "capture" && row.code === "completed") entry.completed += row.n;
      byAgent.set(row.agent, entry);
    }
    const list = [...byAgent.values()].sort((a, b) => (b.attempted - a.attempted) || (b.req - a.req)).slice(0, 8);
    if (!list.length) {
      box.append(node("p", "此时段暂无各 Agent 网关记录。", "callout"));
      return;
    }
    const maxReq = Math.max(1, ...list.map(x => x.req || x.attempted));
    const nameMap = new Map(currentRows().map(a => [a.id, a.name]));
    for (const item of list) {
      const rowEl = node("div", undefined, "breakdown-row");
      const top = node("div", undefined, "breakdown-top");
      top.append(node("strong", nameMap.get(item.id) || item.id));
      const avg = item.attempted ? Math.round(item.ms / item.attempted) : 0;
      const rate = item.attempted ? Math.round((item.hit / item.attempted) * 100) + "% 命中" : "无网关召回记录";
      top.append(node("small", `${fmt(item.req)} 请求 · ${rate}`));
      const meter = node("meter");
      meter.setAttribute("min", "0");
      meter.setAttribute("max", String(item.attempted ? item.attempted : maxReq));
      meter.setAttribute("value", String(item.attempted ? item.hit : item.req));
      const detail = item.attempted
        ? `命中 ${fmt(item.hit)}/${fmt(item.attempted)} · 平均耗时 ${fmt(avg)} ms · 注入 ${fmtBytes(item.bytes)}` + (item.completed ? ` · 入库 ${fmt(item.completed)}` : "")
        : `收到 ${fmt(item.req)} 次请求，未记录网关召回查询`;
      rowEl.append(top, meter, node("small", detail));
      box.append(rowEl);
    }
  }

  function renderActivity() {
    const filter = $("stats-agent").value;
    const bankFilter = $("stats-bank");
    const selectedBank = bankFilter.value;
    const known = new Set((stats.rows ?? []).map(row => row.bank).filter(Boolean));
    for (const id of currentRows().map(agent => agent.gatewayBank).filter(Boolean)) known.add(id);
    bankFilter.replaceChildren(new Option("全部记忆库", ""));
    for (const id of known) bankFilter.add(new Option(id, id));
    bankFilter.value = known.has(selectedBank) ? selectedBank : "";
    const matches = row => (!filter || row.agent === filter) && (!bankFilter.value || row.bank === bankFilter.value);
    const rows = (stats.rows ?? []).filter(matches);
    const series = (stats.series ?? []).filter(matches);
    const nativeHandled = sum(rows, "policy", nativeReasons);
    const skippedPolicy = sum(rows, "policy", new Set(["policy-off", "service-agent", "legacy-excluded", "native-unsupported", "native-unknown",
      "native-profile-unknown", "native-installed-unverified", "native-history-only", "bank-unverified"]));
    const requests = sum(rows, "request", new Set(["seen"]));
    const attempted = sum(rows, "recall", queryOutcomes);
    const recallMs = sumField(rows, "ms", "recall", queryOutcomes);
    const avgLatency = attempted ? Math.round(recallMs / attempted) : null;
    const totalInjectedBytes = sumField(rows, "bytes", "injection", new Set(["applied"]));
    const metricRows = [
      ["插件收到的网关请求", rows.length ? fmt(requests) : "—"],
      ["按原生策略跳过召回", rows.length ? fmt(nativeHandled) : "—"],
      ["按其他策略跳过召回", rows.length ? fmt(skippedPolicy) : "—"],
      ["召回命中", rows.length ? fmt(sum(rows, "recall", new Set(["hit"]))) : "—"],
      ["召回无结果", rows.length ? fmt(sum(rows, "recall", new Set(["empty"]))) : "—"],
      ["召回失败", rows.length ? fmt(sum(rows, "recall", new Set(hardRecallFailures))) : "—"],
      ["召回受限或取消", rows.length ? fmt(sum(rows, "recall", skippedRecallCodes)) : "—"],
      ["平均召回耗时", avgLatency !== null ? fmt(avgLatency) + " ms" : "—"],
      ["加入请求的记忆大小", rows.length ? fmtBytes(totalInjectedBytes) : "—"],
      ["记忆注入次数", rows.length ? fmt(sum(rows, "injection", new Set(["applied"]))) : "—"],
      ["同一轮复用记忆", rows.length ? fmt(sum(rows, "recall", new Set(["reused", "restored"]))) : "—"],
      ["其中，历史变化后恢复的记忆", rows.length ? fmt(sum(rows, "recall", new Set(["restored"]))) : "—"],
      ["请求已含记忆", rows.length ? fmt(sum(rows, "recall", new Set(["already-injected"]))) : "—"],
      ["工具返回后未找到记忆", rows.length ? fmt(sum(rows, "recall", new Set(["continuation"]))) : "—"],
      ["写入已提交", rows.length ? fmt(sum(rows, "capture", new Set(["submitted"]))) : "—"],
      ["写入已完成", rows.length ? fmt(sum(rows, "capture", new Set(["completed"]))) : "—"],
      ["写入失败", rows.length ? fmt(sum(rows, "capture", new Set(["failed", ...failures]))) : "—"],
      ["写入已取消", rows.length ? fmt(sum(rows, "capture", new Set(["cancelled"]))) : "—"],
      ["写入结果待确认", rows.length ? fmt(sum(rows, "capture", new Set(["unconfirmed", "unknown"]))) : "—"]
    ];
    const target = $("activity-totals");
    target.replaceChildren();
    for (const [label, value] of metricRows) {
      const article = node("article");
      article.append(node("h3", label), node("p", value));
      target.append(article);
    }
    renderTrendChart(series, Number($("period").value) || 24);
    renderAgentBreakdown(rows);
    const callout = $("stats-callout");
    const nativeAll = (snapshot.agents ?? []).filter(agent => agent.activity && (!filter || agent.id === filter));
    if (filter && !rows.length && nativeAll.length) {
      callout.textContent = "当前筛选条件下没有网关记录。下方的原生日志样本只按 Agent 筛选。";
      callout.hidden = false;
    } else if (requests && !attempted) {
      const parts = ["此时段收到 " + fmt(requests) + " 个网关请求，但都没有触发网关召回"];
      if (nativeHandled) parts.push(fmt(nativeHandled) + " 次按原生策略跳过召回");
      if (skippedPolicy) parts.push(fmt(skippedPolicy) + " 次被策略跳过或待确认");
      if (!saved?.capture) parts.push("网关写入总开关当前关闭");
      callout.textContent = parts.join(" · ") + "。原生插件是否实际调用，请查看它的日志。可在 Agent 页测试网关召回。";
      callout.hidden = false;
    } else {
      callout.hidden = true;
    }
    const updatedLabel = stats.updatedAt ? " · 更新于 " + time(stats.updatedAt) : "";
    show("stats-source", (stats.source === "local"
      ? "本机按小时汇总，保留约 31 天，不记录对话正文"
      : "仅统计本次运行，重启后清空，不记录对话正文") + updatedLabel);
    const entries = (stats.recent ?? []).filter(event => matches(event) && (eventActionFilter === "all" || event.action === eventActionFilter));
    const names = new Map(currentRows().map(agent => [agent.id, agent.name]));
    show("event-summary", "最近 " + fmt(stats.recent?.length || 0) + " 条事件中，" + fmt(entries.length) + " 条符合筛选条件");
    const tbody = $("event-rows");
    tbody.replaceChildren();
    if (!entries.length) messageRow(tbody, "该范围暂无事件。", 6);
    for (const event of entries) {
      const tr = node("tr");
      const sizePart = (event.action === "injection" || event.action === "capture" || event.action === "recall") && event.bytes > 0
        ? " · " + fmtBytes(event.bytes) : "";
      const result = (codes[event.code] || event.code) + (event.ms ? " · " + fmt(event.ms) + " ms" : "") + sizePart;
      for (const value of [time(event.ts), names.get(event.agent) || event.agent, phases[event.action] ?? event.action, result, event.protocol || "—", event.bank || "—"]) tr.append(node("td", value));
      tbody.append(tr);
    }
    const native = $("native-activity");
    native.replaceChildren();
    const agents = nativeAll;
    if (!agents.length) {
      native.append(node("p", snapshot.nativeLogs === false
        ? "未检测到本机 Hindsight Coding Agents 日志文件（~/.hindsight/coding-agents-logs）。"
        : "暂无可用的原生活动记录。", "callout"));
    }
    for (const item of agents) {
      const line = node("div", undefined, "native-row");
      const info = item.activity;
      const items = [];
      if (info.sessions) items.push("会话 " + fmt(info.sessions));
      items.push("工具调用 " + fmt(info.tools), "检索事件 " + fmt(info.retrievals), "检索失败 " + fmt(info.errors));
      if (info.writes || info.writeErrors) items.push("原生写入 " + fmt(info.writes) + (info.writeErrors ? " / 失败 " + fmt(info.writeErrors) : ""));
      items.push("最近 " + time(info.last));
      line.append(node("strong", item.name), ...items.map(text => node("small", text)));
      native.append(line);
    }
  }

  async function refreshStats(force = false) {
    const hours = Number($("period").value);
    const refreshBtn = $("refresh-activity");
    if (force) refreshBtn.disabled = true;
    try {
      const result = !force && hours === 24 ? snapshot : await api("status", { hours, hints });
      if (Number($("period").value) !== hours) return;
      if (result.activity) stats = result.activity;
      renderActivity();
    } catch { show("stats-source", "暂时无法读取活动。", "warn"); }
    finally { if (force) refreshBtn.disabled = false; }
  }

  let refreshing;
  async function refresh(force = false) {
    if (pendingReconnect || stale) return;
    if (refreshing) {
      if (!force) return refreshing;
      await refreshing;
      if (pendingReconnect || stale) return;
    }
    refreshing = (async () => {
      try {
        const result = await api("status", { hours: 24, refresh: force, hints });
        if (pendingReconnect || stale) return;
        if (result.error) throw new Error(result.error);
        const redraw = force || result.discoveredAt !== snapshot.discoveredAt ||
          result.defaultBank !== snapshot.defaultBank ||
          JSON.stringify(result.agents) !== JSON.stringify(snapshot.agents) ||
          JSON.stringify(result.activity?.rows) !== JSON.stringify(snapshot.activity?.rows);
        snapshot = result;
        renderOverview();
        if (redraw) renderAgents();
        if (activePanel === "activity") void refreshStats();
        if (force && dirty) void preview();
      } catch {
        show("discovery", stale ? "工作台服务已更新，请重新打开。" : "本地工作台服务无响应。");
      }
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  async function getUsageHint() {
    if (!host) return;
    try {
      const response = await call("read", { name: "usage:day", params: {} });
      if (Array.isArray(response?.data?.agents)) {
        const next = response.data.agents.map(agent => agent.id ?? agent.agent ?? agent.name)
          .filter(id => typeof id === "string").slice(0, 40);
        if (JSON.stringify(next) === JSON.stringify(hints)) return false;
        hints = next;
        return true;
      }
    } catch { /* Older hosts can use local inventory and hook activity. */ }
  }

  async function loadBanks(draft = false) {
    $("read-banks").disabled = true;
    const seq = ++bankSeq;
    try {
      const result = await api("banks", draft && saved ? draftPayload() : {});
      if (seq !== bankSeq) return;
      if (!draft && Array.isArray(result.banks)) savedCatalog = result.banks;
      if (result.error) return show("bank-catalog-note", optionsText[result.error] || "读取库目录失败", "warn");
      if (!Array.isArray(result.banks)) throw new Error("bank-directory");
      renderCatalog(result.banks, result.partial);
      if (!draft) {
        syncMemoryBanks();
        if (activePanel === "memories" && memBank !== $("mem-bank").value) refreshMemoryPanel();
      }
      renderAgents();
    } catch {
      if (seq === bankSeq) show("bank-catalog-note", authError() || "读取库目录失败。检查 API 地址与权限后重试。", "warn");
    } finally { $("read-banks").disabled = false; }
  }

  async function check(draft = false, background = false) {
    const button = $(draft ? "check-draft" : "check");
    if (button.disabled || stale) return;
    if (!draft) $("service-check").disabled = true;
    button.disabled = true;
    if (draft) {
      $("draft-result").hidden = false;
      show("draft-result", "正在检查当前表单…");
    } else if (!background) show("api-state", "正在检查 API…");
    try {
      const result = await api("check", draft ? draftPayload() : {});
      if (draft && $("draft-result").hidden) return;
      if (result.error) {
        const detail = optionsText[result.error] || "检查未完成，请稍后重试";
        if (draft) show("draft-result", detail, "warn");
        else {
          checkIssue = { label: result.error === "check-busy" ? "请稍后检查 API" :
            result.error === "invalid-options" ? "配置有误" : "API 未核实", detail };
          renderOverview();
        }
        return;
      }
      if (draft) {
        const bank = result.bank ? " · " + result.bank + " " + (optionsText[result.bankStatus] ?? result.bankStatus) : "";
        show("draft-result", result.field === "api_key_env" ? "密钥缺失、格式无效或服务地址与环境变量不一致。修改后请重启 Magpie。" : (optionsText[result.api] ?? result.api) + bank + (result.field ? " · " + result.field : ""),
          result.bankStatus === "accessible" ? "good" : "warn");
      } else {
        checkIssue = undefined;
        snapshot.connection = result;
        renderOverview();
      }
    } catch {
      if (draft) show("draft-result", authError() || "未能测试当前设置，请重试。", "error");
      else {
        checkIssue = { label: "API 未核实", detail: "工作台暂时无法完成检查，请稍后重试。" };
        renderOverview();
      }
    } finally {
      if (!draft) $("service-check").disabled = false;
      button.disabled = draft && (!saved || busy);
    }
  }

  async function save() {
    if (!host || !saved || !dirty || busy) return;
    busy = true;
    buttons();
    show("status", "正在验证并保存…");
    let invalidField;
    try {
      const edits = values();
      const payload = draftPayload(edits);
      const candidate = { ...payload.options };
      const result = await api("preview", { ...payload, hints, verifyBanks: true });
      if (result.error) {
        if (result.error === "bank-unverified") {
          if (result.missing.includes(edits.bank)) {
            panels("connection");
            $("bank").setAttribute("aria-invalid", "true");
            invalidField = $("bank");
          }
          return show("status", "无法在 Hindsight 核实以下记忆库：" + result.missing.join("、") + "。请选择已有库。", "error");
        }
        if (result.error === "bank-directory-unavailable") {
          panels("connection");
          const denied = result.reason === "unauthorized";
          invalidField = $(denied ? "auth-mode" : "hindsight_api");
          return show("status", denied ? "当前身份无权列出记忆库，请检查身份验证设置。配置未保存。" : "无法读取 Hindsight 库目录，请检查 API 与权限后重试。", "error");
        }
        const field = $(["api_key", "api_key_env"].includes(result.field) ? "auth-mode" : result.field);
        if (result.field === "api_key_env") show("auth-help", "找不到密钥或环境中的地址不匹配。检查变量后重启 Magpie。", "error");
        if (result.field === "api_key") show("auth-help", "请将旧版明文密钥迁移至环境变量。", "error");
        if (["api_key", "api_key_env"].includes(result.field)) $("auth-help").hidden = false;
        if (field) {
          if (["capture", "agent_mode"].includes(result.field)) panels("agents");
          else panels("connection");
          field.setAttribute("aria-invalid", "true");
          invalidField = field;
        }
        return show("status", "配置验证失败" + (field ? "，请检查标记字段。" : "，请检查 Agent 规则。"), "error");
      }
      const { data: current } = await call("options.get");
      if (optionSnapshot(current ?? {}) !== optionSnapshot(saved)) {
        show("status", "配置在其他页面被修改。先放弃本页草稿并读取最新配置。", "error");
        return;
      }
      const oldPort = saved.port ?? defaults.port;
      const url = new URL(location.href);
      if (edits.port !== oldPort && url.protocol === "http:" &&
          ["127.0.0.1", "localhost"].includes(url.hostname) && ["/", "/workbench", "/test"].includes(url.pathname)) {
        url.port = edits.port;
      }
      url.searchParams.set("saved", "1");
      url.searchParams.set("panel", activePanel);
      pendingReconnect = { url, revision: result.revision, candidate };
      try {
        await call("options.set", { options: candidate });
      } catch (error) {
        // A host restart may discard the acknowledgment after committing.
        // Only read back the existing write. Never send it a second time.
        pendingReconnect.verify = error.message;
      }
      await reconnect();
    } catch {
      show("status", stale ? staleDraft : "保存失败，草稿仍在本页。", "error");
    } finally {
      busy = !!pendingReconnect;
      buttons();
      invalidField?.focus();
    }
  }

  async function reconnect(retry = false) {
    if (!pendingReconnect || pendingReconnect.checking) return;
    const { url, revision, candidate, verify } = pendingReconnect;
    pendingReconnect.checking = true;
    $("reconnect").hidden = true;
    if (verify) {
      show("status", "正在核对 Magpie 是否已保存配置…");
      let current;
      try { current = (await call("options.get")).data ?? {}; } catch { /* Retry read-only. */ }
      const unchanged = current && optionSnapshot(current) === optionSnapshot(saved);
      if (!current || (unchanged && verify === "host-timeout" && !retry)) {
        pendingReconnect.checking = false;
        show("reconnect", "核对保存结果");
        $("reconnect").hidden = false;
        return show("status", "暂时无法确认是否保存。草稿已保留，请稍后核对，无需重复提交。", "warn");
      }
      if (optionSnapshot(current) !== optionSnapshot(candidate)) {
        pendingReconnect = undefined;
        busy = false;
        buttons();
        return show("status", unchanged ? "宿主仍是原配置。更改未保存，草稿已保留。" :
          "宿主配置已被修改。草稿已保留，请核对后再重新读取。", "error");
      }
      delete pendingReconnect.verify;
    }
    if (dirty) {
      saved = candidate;
      fill(saved);
    }
    const ready = new URL("./ready", url);
    ready.searchParams.set("revision", revision);
    show("status", "配置已保存，正在等待工作台服务恢复…");
    const deadline = Date.now() + 35000;
    let delay = 250;
    let conflict = false;
    while (Date.now() < deadline) {
      let online = false;
      try {
        const response = await fetch(ready, { credentials: "omit", cache: "no-store",
          redirect: "error", signal: AbortSignal.timeout(1000) });
        const marked = response.headers.get("x-hindsight-workbench") === "ready";
        conflict = response.status === 204 && !marked;
        online = response.status === 204 && marked;
      } catch { /* The service listener may temporarily disappear during save. */ }
      if (online) {
        location.replace(url.href);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(1200, delay + 150);
    }
    pendingReconnect.checking = false;
    show("reconnect", "重试连接");
    $("reconnect").hidden = false;
    show("status", conflict ? "配置已保存。端口可能被其他服务占用，请返回入口检查工作台端口。" :
      "配置已保存，工作台尚未确认新配置。可重试连接，或重新打开插件。", "warn");
  }

  for (const button of document.querySelectorAll("[data-panel]")) {
    button.addEventListener("click", () => {
      if (button.dataset.panel !== activePanel) panels(button.dataset.panel);
    });
  }
  for (const id of ["auth-mode", "hindsight_api", "allowRemote", "allowInsecureHttp"]) {
    $(id).addEventListener("input", () => {
      bankSeq++;
      bankCatalog = [];
      $("bank-options").replaceChildren();
      show("bank-catalog-note", "连接已编辑，读取已有库以更新列表。");
    });
  }
  for (const id of [...Object.keys(defaults), "auth-mode", "recall_tags", ...recallTypeBoxes.map(([, boxId]) => boxId)]) {
    const evt = $(id).tagName === "SELECT" ? "change" : "input";
    $(id).addEventListener(evt, () => {
      if (!saved || busy) return;
      $(id).removeAttribute("aria-invalid");
      changed();
    });
    if (evt === "input") {
      $(id).addEventListener("change", () => {
        if (!saved || busy) return;
        $(id).removeAttribute("aria-invalid");
        changed();
      });
    }
  }
  $("agent_mode").addEventListener("change", () => {
    if (!saved || busy) return;
    const legacy = saved && (saved.agent_mode ?? (Object.hasOwn(saved, "agents") ? "legacy" : "auto")) === "legacy";
    if (legacy && $("agent_mode").value === "manual") {
      for (const id of saved.agents ?? []) {
        const name = agentId(id);
        if (name && !Object.hasOwn(draftRules, name)) draftRules[name] = { recall: "gateway", capture: "gateway" };
      }
      for (const agent of snapshot.agents) {
        const id = agentId(agent.id);
        if (!id || id === "unknown" || Object.hasOwn(draftRules, id)) continue;
        const recall = agent.policy?.recall.owner === "gateway" ? "gateway" : "off";
        const capture = recall === "gateway" ? "gateway" : "off";
        draftRules[id] = { recall, capture };
      }
    }
    changed();
  });
  $("filter-agent").addEventListener("input", renderAgents);
  $("filter-policy").addEventListener("change", renderAgents);
  for (const button of document.querySelectorAll("[data-filter]")) {
    button.addEventListener("click", () => {
      $("filter-policy").value = $("filter-policy").value === button.dataset.filter ? "all" : button.dataset.filter;
      renderAgents();
    });
  }
  $("period").addEventListener("change", () => void refreshStats());
  $("refresh-activity").addEventListener("click", () => void refreshStats(true));
  $("stats-agent").addEventListener("change", renderActivity);
  $("stats-bank").addEventListener("change", renderActivity);
  for (const btn of document.querySelectorAll("[data-event-action]")) {
    btn.addEventListener("click", () => {
      eventActionFilter = btn.dataset.eventAction || "all";
      for (const b of document.querySelectorAll("[data-event-action]")) {
        b.setAttribute("aria-pressed", String(b.dataset.eventAction === eventActionFilter));
      }
      renderActivity();
    });
  }
  $("sim-form").addEventListener("submit", async event => {
    event.preventDefault();
    const query = $("sim-query").value.trim();
    const agent = $("sim-agent").value || "claude";
    const forceGateway = $("sim-force").checked;
    const box = $("sim-result");
    const meta = $("sim-meta");
    if (!query) {
      box.hidden = false;
      meta.replaceChildren(node("span", "请输入一句测试问题。", "state-pill"));
      show("sim-block", "");
      return;
    }
    $("sim-run").disabled = true;
    box.hidden = false;
    meta.replaceChildren(node("span", "正在测试网关召回…"));
    show("sim-block", "请稍候…");
    try {
      const payload = { agent, query, forceGateway };
      if (dirty && saved) Object.assign(payload, draftPayload());
      const res = await api("simulate", payload);
      meta.replaceChildren();
      if (res.error) {
        meta.append(node("span", "失败：" + (optionsText[res.error] || codes[res.error] || res.error), "state-pill"));
        if (res.bank) meta.append(node("span", "目标库：" + res.bank));
        if (res.ms) meta.append(node("span", fmt(res.ms) + " ms"));
        show("sim-block", "未能完成查询，请根据上方提示检查连接、权限或等待时间。");
        return;
      }
      const ownerLabel = { gateway: "网关负责", native: "交给原生", off: "已关闭", pending: "待确认" }[res.policy?.recall?.owner] || "未知";
      meta.append(node("span", "策略：" + ownerLabel, "fact-pill"));
      if (res.policy?.recall?.reason) meta.append(node("span", explanations[res.policy.recall.reason] || res.policy.recall.reason));
      meta.append(node("span", "记忆库：" + res.bank));
      if (!res.executed) {
        show("sim-block", "当前策略会跳过网关召回，本次未发送查询。勾选上方选项即可单独测试一次。");
        return;
      }
      if (res.forced) meta.append(node("span", "仅本次忽略策略", "state-pill"));
      meta.append(node("span", "耗时 " + fmt(res.ms) + " ms"));
      meta.append(node("span", "命中 " + fmt(res.count) + " 条"));
      meta.append(node("span", "预计加入请求 " + fmtBytes(res.bytes)));
      show("sim-block", res.block || "（查询成功，但没有匹配到相关记忆，实际请求不会被修改。）");
    } catch {
      meta.replaceChildren(node("span", "测试请求失败，请检查工作台连接。", "state-pill"));
      show("sim-block", "");
    } finally {
      $("sim-run").disabled = false;
    }
  });
  $("manage-banks").addEventListener("click", () => {
    panels("connection");
    $("bank").focus();
  });
  $("mem-goto-conn").addEventListener("click", () => panels("connection"));
  const factLabels = {
    observation: "观察总结", world: "世界知识", experience: "经验事实",
    document: "源文档", "mental-model": "心智模型", directive: "行为指令",
    page: "知识页面", operation: "后台任务", reflect: "反思问答"
  };
  const taskNames = { batch_retain: "批量写入", retain: "写入记忆", consolidation: "整理记忆",
    refresh_mental_model: "刷新心智模型", reflect: "反思问答" };
  const opStatusLabels = { pending: "排队中", processing: "执行中", completed: "已完成", failed: "失败", cancelled: "已取消" };
  const queryPlaceholders = {
    list: "输入关键词搜索记忆…",
    recall: "输入问题测试语义召回（如：我平时偏好什么语言）…",
    reflect: "输入问题让 Hindsight 综合反思（会调用后端模型，需数秒）…",
    documents: "输入关键词搜索源文档…",
    "mental-models": "查看当前库的心智模型（无需关键词）",
    directives: "查看当前库的行为指令（无需关键词）",
    pages: "输入关键词过滤知识页面…",
    sessions: "搜索会话 ID…",
    "session-activity": "指定会话 ID，留空统计全部会话",
    operations: "查看最近后台任务（无需关键词）"
  };
  let memBank = "", memOffset = 0, memTotal = 0, memSeq = 0, metaSeq = 0, detailSeq = 0;
  let memDocFilter = "";
  let memDialogCopyText = "";
  let memDialogDocId = "";
  const memLimit = 15;
  function updateQueryPlaceholder() {
    const mode = $("mem-mode").value;
    $("mem-query").placeholder = queryPlaceholders[mode] || queryPlaceholders.list;
    $("mem-type").hidden = mode !== "list" && mode !== "recall";
    $("mem-budget").hidden = mode !== "recall" && mode !== "reflect";
    $("mem-prefer-obs-wrap").hidden = mode !== "recall";
    $("mem-tag").hidden = !["list", "recall", "reflect", "documents", "mental-models", "pages", "directives"].includes(mode);
    $("mem-query").hidden = ["mental-models", "directives", "operations"].includes(mode);
  }
  function activeTagFilters() {
    if ($("mem-tag").hidden) return [];
    const raw = $("mem-tag").value.trim();
    return raw ? raw.split(/[,，]/).map(t => t.trim()).filter(Boolean) : [];
  }
  function renderMemoryFilterChips() {
    const box = $("mem-filter-chips");
    const chips = [];
    for (const tag of activeTagFilters()) {
      const chip = node("span", "标签：" + tag, "filter-chip");
      const btn = node("button", "×");
      btn.type = "button";
      btn.setAttribute("aria-label", "移除标签过滤 " + tag);
      btn.addEventListener("click", () => {
        const rest = activeTagFilters().filter(t => t !== tag);
        $("mem-tag").value = rest.join(", ");
        void loadMemories(0);
      });
      chip.append(btn);
      chips.push(chip);
    }
    if (memDocFilter) {
      const chip = node("span", "文档：" + memDocFilter.slice(0, 12) + (memDocFilter.length > 12 ? "…" : ""), "filter-chip");
      chip.title = memDocFilter;
      const btn = node("button", "×");
      btn.type = "button";
      btn.setAttribute("aria-label", "清除文档过滤");
      btn.addEventListener("click", () => {
        memDocFilter = "";
        void loadMemories(0);
      });
      chip.append(btn);
      chips.push(chip);
    }
    box.hidden = chips.length === 0;
    box.replaceChildren(...chips);
  }
  function syncMemoryBanks() {
    const select = $("mem-bank");
    const shared = saved?.bank ?? snapshot.defaultBank ?? defaults.bank;
    const prev = select.value || shared;
    const ids = new Set([shared, ...savedCatalog.map(b => b.id), ...(snapshot.agents ?? []).map(a => a.gatewayBank)].filter(Boolean));
    select.replaceChildren(...[...ids].map(id => new Option(id, id)));
    select.value = ids.has(prev) ? prev : shared;
  }
  function refreshMemoryPanel(force = false) {
    const bank = $("mem-bank").value || defaults.bank;
    const changed = memBank !== bank;
    const seq = ++metaSeq;
    if (changed) {
      memBank = bank;
      memDocFilter = memDialogCopyText = memDialogDocId = "";
      $("mem-query").value = $("mem-tag").value = "";
      detailSeq++;
      if ($("memory-dialog").open) $("memory-dialog").close();
    }
    $("mem-profile").hidden = true;
    $("mem-profile").textContent = "";
    $("mem-tag-options").replaceChildren();
    void loadMemoryStats(bank, seq);
    void loadMemoryProfile(bank, seq);
    void loadMemoryTags(bank, seq);
    if (changed || force) void loadMemories(changed ? 0 : memOffset);
  }
  async function loadMemoryTags(bank, seq) {
    try {
      const data = await api("memories", { mode: "tags", bank, limit: 50, offset: 0 });
      if (seq !== metaSeq || data.error || !Array.isArray(data.items)) return;
      $("mem-tag-options").replaceChildren(...data.items.map(entry => {
        const opt = new Option(entry.tag + " (" + fmt(entry.count) + ")", entry.tag);
        return opt;
      }));
    } catch { /* Autocomplete list is optional; manual tag input still works. */ }
  }
  async function loadMemoryProfile(bank, seq) {
    const box = $("mem-profile");
    try {
      const data = await api("memories", { mode: "profile", bank });
      if (seq !== metaSeq) return;
      const p = data?.profile;
      if (!p || data.error) { box.hidden = true; return; }
      const parts = [];
      if (p.mission) parts.push("记忆库准则：" + p.mission);
      const traits = [];
      if (Number.isFinite(p.skepticism)) traits.push("审慎 " + p.skepticism);
      if (Number.isFinite(p.literalism)) traits.push("字面 " + p.literalism);
      if (Number.isFinite(p.empathy)) traits.push("共情 " + p.empathy);
      if (traits.length) parts.push("性格参数：" + traits.join(" / "));
      if (parts.length) {
        box.textContent = parts.join(" · ");
        box.hidden = false;
      } else {
        box.hidden = true;
      }
    } catch {
      if (seq === metaSeq) box.hidden = true;
    }
  }
  async function loadMemoryStats(bank, seq) {
    const box = $("mem-stats");
    box.replaceChildren(node("p", "正在读取记忆库统计…", "callout"));
    try {
      const data = await api("memories", { mode: "stats", bank });
      if (seq !== metaSeq) return;
      if (data.error || !data.stats) throw Error(data.error || "unavailable");
      const s = data.stats;
      const cards = [
        ["记忆单元", fmt(s.totalNodes), s.byType ? `世界 ${fmt(s.byType.world)} · 经验 ${fmt(s.byType.experience)}` : ""],
        ["源文档", fmt(s.totalDocuments), `关联边 ${fmt(s.totalLinks)}`],
        ["观察总结", fmt(s.totalObservations), s.lastConsolidatedAt ? "最近整理 " + time(Date.parse(s.lastConsolidatedAt)) : ""],
        ["待处理 / 失败", `${fmt(s.pendingOperations)} / ${fmt(s.failedOperations)}`, s.lastWriteAt ? "最近写入 " + time(Date.parse(s.lastWriteAt)) : ""]
      ];
      box.replaceChildren(...cards.map(([label, value, sub]) => {
        const art = node("article");
        art.append(node("h3", label), node("p", value));
        if (sub) art.append(node("small", sub));
        return art;
      }));
    } catch {
      if (seq !== metaSeq) return;
      box.replaceChildren(node("p", "暂时无法读取记忆库统计，请确认 Hindsight API 可达。", "callout"));
    }
  }
  function formatScores(scores) {
    if (!scores || typeof scores !== "object") return "";
    const parts = [];
    if (Number.isFinite(scores.final)) parts.push("综合 " + scores.final.toFixed(2));
    if (Number.isFinite(scores.reranker)) parts.push("重排 " + scores.reranker.toFixed(2));
    if (Number.isFinite(scores.semantic)) parts.push("语义 " + scores.semantic.toFixed(2));
    if (Number.isFinite(scores.keyword)) parts.push("关键词 " + scores.keyword.toFixed(2));
    return parts.join(" · ");
  }
  async function openMemoryDetail(kind, id, fallbackText = "") {
    if (!id) return;
    const bank = $("mem-bank").value || defaults.bank;
    const dialog = $("memory-dialog");
    const seq = ++detailSeq;
    memDialogCopyText = fallbackText;
    memDialogDocId = kind === "document" ? id : "";
    show("memory-dialog-title", kind === "document" ? "文档详情" : kind === "page" ? "知识页面" : "记忆详情");
    $("memory-dialog-meta").replaceChildren();
    show("memory-dialog-text", "正在读取完整内容…");
    $("memory-dialog-extra").replaceChildren();
    $("memory-dialog-doc").hidden = kind !== "document";
    show("memory-dialog-copy-status", "");
    dialog.showModal();
    try {
      const mode = kind === "document" ? "document" : kind === "page" ? "page" : "memory";
      const data = await api("memories", { mode, bank, id });
      if (seq !== detailSeq || !dialog.open) return;
      if (data.error) throw Error(data.error);
      const meta = $("memory-dialog-meta");
      const extra = $("memory-dialog-extra");
      if (kind === "page" && data.page) {
        const p = data.page;
        memDialogCopyText = p.text || "";
        memDialogDocId = "";
        show("memory-dialog-title", p.name || "知识页面");
        meta.append(node("span", factLabels.page, "fact-pill"));
        if (p.at) meta.append(node("span", time(Date.parse(p.at))));
        for (const tag of p.tags ?? []) meta.append(node("span", tag, "tag-pill"));
        show("memory-dialog-text", p.text || "（页面暂无内容）");
        if (p.description) extra.append(node("small", "说明：" + p.description));
        if (p.truncated) extra.append(node("small", "内容过长，已截断至 20,000 字符。"));
        extra.append(node("small", "页面 ID：" + p.id));
        $("memory-dialog-doc").hidden = true;
      } else if (kind === "document" && data.document) {
        const d = data.document;
        memDialogCopyText = d.originalText || d.context || "";
        memDialogDocId = d.id;
        meta.append(node("span", factLabels.document, "fact-pill"));
        if (d.createdAt) meta.append(node("span", time(Date.parse(d.createdAt))));
        meta.append(node("span", fmt(d.memoryUnitCount) + " 个记忆单元"));
        for (const tag of d.tags ?? []) meta.append(node("span", tag, "tag-pill"));
        show("memory-dialog-text", d.originalText || "（无原文）");
        if (d.context) extra.append(node("small", "上下文：" + d.context));
        if (d.truncated) extra.append(node("small", "内容过长，已截断至 20,000 字符。"));
        extra.append(node("small", "文档 ID：" + d.id));
        $("memory-dialog-doc").hidden = false;
      } else if (data.memory) {
        const m = data.memory;
        memDialogCopyText = m.text || "";
        memDialogDocId = m.documentId || "";
        meta.append(node("span", factLabels[m.type] || m.type || "记忆", "fact-pill"));
        if (m.state && m.state !== "valid") meta.append(node("span", m.state, "state-pill"));
        if (m.at) meta.append(node("span", time(Date.parse(m.at))));
        for (const tag of m.tags ?? []) meta.append(node("span", tag, "tag-pill"));
        show("memory-dialog-text", m.text || "（无正文）");
        if (m.context) extra.append(node("small", "上下文：" + m.context));
        if (m.invalidationReason) extra.append(node("small", "失效原因：" + m.invalidationReason));
        if (m.entities?.length) extra.append(node("small", "实体：" + m.entities.join("、")));
        if (m.editedAt) extra.append(node("small", "编辑于：" + time(Date.parse(m.editedAt))));
        if (m.consolidatedAt) extra.append(node("small", "整理于：" + time(Date.parse(m.consolidatedAt))));
        if (m.truncated) extra.append(node("small", "内容过长，已截断至 20,000 字符。"));
        if (m.sourceMemoryIds?.length) extra.append(node("small", "来源记忆：" + m.sourceMemoryIds.slice(0, 6).join(", ")));
        extra.append(node("small", "记忆 ID：" + m.id + (m.documentId ? " · 文档 ID：" + m.documentId : "")));
        $("memory-dialog-doc").hidden = !m.documentId;
      }
    } catch (error) {
      if (seq !== detailSeq || !dialog.open) return;
      show("memory-dialog-text", "读取失败：" + (optionsText[error.message] || error.message));
    }
  }
  function renderSessionActivity(list, data) {
    const days = new Map();
    for (const key of ["turns", "thoughts"]) {
      for (const point of data[key]) {
        const day = new Date(point.at).toLocaleDateString();
        const counts = days.get(day) ?? { turns: 0, thoughts: 0 };
        counts[key] += point.count;
        days.set(day, counts);
      }
    }
    show("mem-status", "近 7 天 · 按本地日期汇总 · " + fmt(data.ms) + " ms");
    if (!days.size) list.append(node("p", "这段时间没有会话活动。", "callout"));
    const max = Math.max(1, ...Array.from(days.values(), row => row.turns));
    for (const [day, counts] of days) {
      const row = node("article", undefined, "memory-card");
      const meter = node("meter");
      meter.max = max;
      meter.value = counts.turns;
      meter.setAttribute("aria-label", day + " 用户轮次");
      row.append(node("strong", day), node("span", fmt(counts.turns) + " 个用户轮次 · " + fmt(counts.thoughts) + " 条思考"), meter);
      list.append(row);
    }
  }

  async function loadMemories(offset = 0, submitted = false) {
    updateQueryPlaceholder();
    renderMemoryFilterChips();
    memOffset = Math.max(0, offset);
    const seq = ++memSeq;
    const mode = $("mem-mode").value;
    const bank = $("mem-bank").value || defaults.bank;
    const q = $("mem-query").hidden ? "" : $("mem-query").value.trim();
    $("mem-search").textContent = mode === "reflect" ? "调用模型" : mode === "recall" ? "召回" : "查询";
    $("mem-list").replaceChildren();
    $("mem-pager").hidden = true;
    const type = $("mem-type").value;
    const tags = activeTagFilters();
    $("mem-search").disabled = true;
    show("mem-status", mode === "recall" ? "正在执行语义召回预览…"
      : mode === "reflect" ? "正在等待 Hindsight 生成回答…"
      : "正在读取记忆库…");
    try {
      if ((mode === "recall" || mode === "reflect") && (!q || !submitted)) {
        $("mem-list").replaceChildren(node("p", mode === "reflect"
          ? "提交问题后，Hindsight 会调用模型生成回答，可能产生费用。更改条件不会自动调用。"
          : "请输入一个问题（例如“我平时偏好什么语言”），按当前筛选条件预览这个库的召回结果。", "callout"));
        $("mem-pager").hidden = true;
        show("mem-status", "");
        return;
      }
      const payload = { mode, bank, q, type, limit: memLimit, offset: memOffset };
      if (tags.length > 50) return show("mem-status", "最多支持 50 个标签。", "warn");
      if (tags.length) payload.tags = tags;
      if (mode === "session-activity") {
        payload.session_id = q;
        payload.start_date = new Date(Date.now() - 7 * 86400000).toISOString();
        payload.bucket_minutes = 60;
      }
      if (mode === "list" && memDocFilter) payload.document_id = memDocFilter;
      if (mode === "recall" || mode === "reflect") {
        payload.budget = $("mem-budget").value || "low";
        if (mode === "recall" && $("mem-prefer-obs").checked) payload.prefer_observations = true;
      }
      const data = await api("memories", payload);
      if (seq !== memSeq) return;
      if (data.error) throw Error(data.error);
      const list = $("mem-list");
      list.replaceChildren();

      if (data.unsupported) {
        show("mem-status", mode === "session-activity" ? "会话活动需 1.4 或更新版并启用会话功能。"
          : "此服务未提供会话列表。请检查版本与会话设置。", "warn");
        return;
      }
      if (mode === "session-activity") return renderSessionActivity(list, data);
      if (mode === "reflect") {
        const card = node("article", undefined, "memory-card");
        card.dataset.type = "reflect";
        const meta = node("div", undefined, "memory-meta");
        meta.append(node("span", factLabels.reflect, "fact-pill"));
        meta.append(node("span", "检索深度 " + ({ low: "快速", mid: "均衡", high: "深度" }[data.budget || "low"] || data.budget)));
        if (data.abstained) meta.append(node("span", "无足够依据（已拒答）", "state-pill"));
        if (data.basedOn) {
          meta.append(node("span", `引用：记忆 ${fmt(data.basedOn.memories)} · 心智模型 ${fmt(data.basedOn.mentalModels)} · 指令 ${fmt(data.basedOn.directives)}`));
        }
        card.append(meta, node("p", data.text || "（无返回内容）", "memory-text"));
        if (data.text) {
          const actions = node("div", undefined, "memory-actions");
          const copyBtn = node("button", "复制回答", "secondary compact");
          copyBtn.type = "button";
          const copyStatus = node("span", "", "copy-status");
          copyBtn.addEventListener("click", () => void copyText(data.text, { button: copyBtn, statusEl: copyStatus, successText: "已复制。" }));
          actions.append(copyBtn, copyStatus);
          card.append(actions);
        }
        list.append(card);
        show("mem-status", `反思完成 · 耗时 ${fmt(data.ms)} ms`);
        $("mem-pager").hidden = true;
        return;
      }

      memTotal = data.total || 0;
      const items = data.items ?? [];
      const unitLabel = mode === "documents" ? "篇文档" : mode === "mental-models" ? "个心智模型"
        : mode === "directives" ? "条行为指令" : mode === "pages" ? "个知识页面"
        : mode === "operations" ? "条后台任务" : "条记录";
      let statusMsg = (mode === "recall" ? "语义召回返回 " : "共 ") +
        fmt(memTotal) + " " + unitLabel + " · " + fmt(data.ms) + " ms";
      if (mode === "recall" && Array.isArray(saved?.recall_tags) && saved.recall_tags.length) {
        const savedKey = [...saved.recall_tags].sort().join(",");
        const activeKey = [...tags].sort().join(",");
        if (savedKey !== activeKey) {
          statusMsg += "（提示：网关已配置召回标签 " + saved.recall_tags.join(", ") + "，与此处的筛选条件不同）";
        }
      }
      show("mem-status", statusMsg);
      if (!items.length) {
        list.append(node("p", "当前条件下暂无记录。", "callout"));
        $("mem-pager").hidden = true;
        return;
      }
      for (const item of items) {
        const card = node("article", undefined, "memory-card");
        if (mode === "sessions") {
          const activity = node("button", "查看近 7 天活动", "secondary compact");
          activity.type = "button";
          activity.disabled = !item.id;
          activity.addEventListener("click", () => {
            $("mem-mode").value = "session-activity";
            $("mem-query").value = item.id;
            void loadMemories(0);
          });
          card.append(node("strong", item.id || "无会话标识"),
            node("p", fmt(item.messageCount) + " 条消息 · " + fmt(item.turnCount) + " 轮 · 已保存 " + fmt(item.savedTurnCount) + " 轮 · 待保存 " + fmt(item.unsavedTurnCount) + " 轮"),
            node("small", item.at ? "最近活动 " + new Date(item.at).toLocaleString() : "暂无活动时间"), activity);
          list.append(card);
          continue;
        }
        const kind = mode === "documents" ? "document" : mode === "mental-models" ? "mental-model"
          : mode === "directives" ? "directive" : mode === "pages" ? "page"
          : mode === "operations" ? "operation" : (item.type || "observation");
        card.dataset.type = kind;
        const meta = node("div", undefined, "memory-meta");
        meta.append(node("span", factLabels[kind] || kind, "fact-pill"));
        if (mode === "mental-models") {
          if (item.isStale) meta.append(node("span", "待刷新", "state-pill"));
          if (item.isPage) meta.append(node("span", "知识页", "tag-pill"));
        } else if (mode === "directives") {
          meta.append(node("span", item.isActive ? "生效中" : "已停用", item.isActive ? "tag-pill" : "state-pill"));
          if (item.priority) meta.append(node("span", "优先级 " + fmt(item.priority)));
        } else if (mode === "pages") {
          if (item.isStale) meta.append(node("span", "待刷新", "state-pill"));
          if (item.path && item.path !== item.name) meta.append(node("span", item.path));
        } else if (mode === "operations") {
          meta.append(node("span", opStatusLabels[item.status] || item.status || "未知", item.status === "failed" ? "state-pill" : "tag-pill"));
          if (item.type) meta.append(node("span", taskNames[item.type] || item.type));
          if (item.itemsCount) meta.append(node("span", fmt(item.itemsCount) + " 项"));
        } else if (mode !== "documents" && item.state && item.state !== "valid") {
          meta.append(node("span", item.state, "state-pill"));
        }
        if (item.at) meta.append(node("span", time(Date.parse(item.at))));
        if (mode === "documents") meta.append(node("span", fmt(item.memoryCount) + " 个记忆单元 · " + fmt(item.textLength) + " 字符"));
        else if (item.proofCount) meta.append(node("span", "引用 " + fmt(item.proofCount)));
        if (mode === "recall") {
          const scoreSummary = formatScores(item.scores);
          if (scoreSummary) meta.append(node("span", scoreSummary));
          else if (Number.isFinite(item.score)) meta.append(node("span", "分数 " + item.score.toFixed(2)));
        }
        for (const tag of (item.tags ?? [])) {
          const pill = node("button", tag, "tag-pill");
          pill.type = "button";
          pill.title = "按标签筛选：" + tag;
          pill.addEventListener("click", () => {
            $("mem-tag").value = tag;
            if (!["list", "recall", "documents"].includes($("mem-mode").value)) $("mem-mode").value = "list";
            void loadMemories(0);
          });
          meta.append(pill);
        }
        card.append(meta);
        if (mode === "documents") {
          card.append(node("p", item.context || ("文档 ID：" + item.id), "memory-text"));
        } else if (mode === "mental-models") {
          card.append(node("p", item.name + (item.content ? "\n" + item.content : ""), "memory-text"));
          if (item.sourceQuery) card.append(node("small", "源查询：" + item.sourceQuery));
        } else if (mode === "directives") {
          card.append(node("p", (item.name ? `【${item.name}】` : "") + item.content, "memory-text"));
        } else if (mode === "pages") {
          card.append(node("p", item.name, "memory-text"));
          if (item.description) card.append(node("small", item.description));
        } else if (mode === "operations") {
          card.append(node("p", `任务 ${item.id || "—"}` + (item.documentId ? ` · 文档 ${item.documentId}` : "") + (item.mentalModelId ? ` · 心智模型 ${item.mentalModelId}` : ""), "memory-text"));
          if (item.error) card.append(node("small", "错误：" + item.error));
        } else {
          card.append(node("p", item.text, "memory-text"));
          if (item.context) card.append(node("small", item.context));
        }
        const actions = node("div", undefined, "memory-actions");
        if (item.id && ["list", "recall", "documents", "pages"].includes(mode)) {
          const detailBtn = node("button", "展开全文", "secondary compact");
          detailBtn.type = "button";
          const detailKind = mode === "documents" ? "document" : mode === "pages" ? "page" : "memory";
          detailBtn.addEventListener("click", () => void openMemoryDetail(detailKind, item.id, mode === "documents" ? item.context : (item.text || item.name)));
          actions.append(detailBtn);
        }
        if (mode === "documents" && item.id) {
          const drillBtn = node("button", "查看关联记忆", "secondary compact");
          drillBtn.type = "button";
          drillBtn.addEventListener("click", () => {
            memDocFilter = item.id;
            $("mem-mode").value = "list";
            updateQueryPlaceholder();
            void loadMemories(0);
          });
          actions.append(drillBtn);
        }
        const copySource = item.text || item.content || "";
        if (!["documents", "pages", "operations"].includes(mode) && copySource) {
          const copyBtn = node("button", "复制", "secondary compact");
          copyBtn.type = "button";
          const copyStatus = node("span", "", "copy-status");
          copyStatus.setAttribute("role", "status");
          copyBtn.addEventListener("click", () => void copyText(copySource, {
            button: copyBtn,
            statusEl: copyStatus,
            successText: "已复制。"
          }));
          actions.append(copyBtn, copyStatus);
        }
        if (actions.children.length) card.append(actions);
        list.append(card);
      }
      const showPager = ["list", "documents", "operations", "mental-models", "pages", "directives", "sessions"].includes(mode) && memTotal > memLimit;
      $("mem-pager").hidden = !showPager;
      if (showPager) {
        $("mem-prev").disabled = memOffset <= 0;
        $("mem-next").disabled = memOffset + memLimit >= memTotal;
        show("mem-page-info", `${fmt(Math.floor(memOffset / memLimit) + 1)} / ${fmt(Math.ceil(memTotal / memLimit))} 页`);
      }
    } catch (error) {
      if (seq !== memSeq) return;
      show("mem-status", "读取失败：" + (optionsText[error.message] || error.message), "error");
      $("mem-list").replaceChildren();
      $("mem-pager").hidden = true;
    } finally {
      if (seq === memSeq) $("mem-search").disabled = false;
    }
  }
  $("mem-form").addEventListener("submit", event => { event.preventDefault(); void loadMemories(0, true); });
  $("mem-mode").addEventListener("change", () => { memDocFilter = ""; $("mem-query").value = ""; updateQueryPlaceholder(); void loadMemories(0); });
  $("mem-type").addEventListener("change", () => void loadMemories(0));
  $("mem-budget").addEventListener("change", () => { if ($("mem-query").value.trim()) void loadMemories(0); });
  $("mem-prefer-obs").addEventListener("change", () => { if ($("mem-query").value.trim()) void loadMemories(0); });
  $("mem-tag").addEventListener("change", () => void loadMemories(0));
  $("mem-bank").addEventListener("change", () => refreshMemoryPanel());
  $("mem-refresh").addEventListener("click", () => refreshMemoryPanel(true));
  $("mem-prev").addEventListener("click", () => void loadMemories(Math.max(0, memOffset - memLimit)));
  $("mem-next").addEventListener("click", () => void loadMemories(memOffset + memLimit));
  $("memory-dialog-close").addEventListener("click", () => $("memory-dialog").close());
  $("memory-dialog-copy").addEventListener("click", () => void copyText(memDialogCopyText, {
    button: $("memory-dialog-copy"),
    statusEl: $("memory-dialog-copy-status"),
    successText: "已复制全文。"
  }));
  $("memory-dialog-doc").addEventListener("click", () => {
    if (!memDialogDocId) return;
    $("memory-dialog").close();
    memDocFilter = memDialogDocId;
    $("mem-mode").value = "list";
    updateQueryPlaceholder();
    void loadMemories(0);
  });
  $("read-banks").addEventListener("click", () => void loadBanks(true));
  $("refresh-agents").addEventListener("click", async () => {
    $("refresh-agents").disabled = true;
    try { await getUsageHint(); await refresh(true); }
    finally { $("refresh-agents").disabled = false; }
  });
  const localErrors = {
    "api-unverified": "无法确认端口与当前安装的归属，请在服务原有环境中维护。",
    "api-incompatible": "软件源有新版，但当前 Python 环境没有兼容的升级方案。已保留原版本。",
    "api-version-unknown": "无法确认最新版本，未继续安装。请检查软件源与网络。",
    "no-port": "端口 9999 和 19999 均不可用。",
    "not-managed": "外部启动的 Web 请在原启动器中停止。",
    "start-failed": "Web 未能启动。请检查端口、安装包和 Node.js 环境。",
    "stop-failed": "停止超时，请重新检查状态。",
    "api-missing": "未找到 Hindsight_Server 对应的 Python 虚拟环境。",
    "api-running": "API 正在运行，或安装文件无法写入。请检查服务和文件权限。",
    "api-corrupted": "发现上次更新留下的目录。请先检查虚拟环境，再继续更新。",
    "api-timeout": "PyPI 查询或安装超时，请检查网络或代理设置后重试。",
    "api-update": "API 更新或校验失败，请检查 PyPI 连接和 Python 环境。",
    "dependency-change": "更新需要更换其他 Python 依赖，已暂停。请在维护时段手动更新。",
    "web-update": "未能安装 Web。请检查 npm 网络连接和安装目录权限。",
    "not-local": "仅支持更新本机 8888 服务。",
    "offline": "暂时无法验证控制台网页，请刷新后再打开。",
    "web-pending": "Web 已启动，网页暂未就绪。稍后会自动刷新。",
    "web-missing": "未找到可用的 Web 安装包。请手动启动以尝试安装。",
    "port-changed": "上次使用的端口已不可用。请刷新状态，确认启动端口。",
    "instance-changed": "Web 状态已变化，为避免操作其他实例，本次没有执行。请核对当前状态。",
    "node-missing": "找不到 Node.js。请检查安装和 Magpie 的 PATH 后重试。",
    "operation-timeout": "等待操作结果超时，请先刷新 Web 状态。",
    "local-failed": "本机管理未能完成，请检查 Node.js 和目录权限。",
    busy: "另一项操作正在进行。",
    unsupported: "本机服务管理仅支持 Windows。"
  };
  const progress = { latest: "正在查询 PyPI 和 npm…", start: "正在启动 Web，首次安装可能需要几分钟…", stop: "正在停止 Web…",
    update: "正在准备更新本机服务…", open: "正在打开浏览器…" };
  let web, localTimer, localSeq = 0, localDismissedKey = "", localAction = false;
  function formatElapsed(startedAt) {
    if (!startedAt) return "";
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    return seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒";
  }
  function activeMaintenanceCommand() {
    if (web?.apiBroken?.length) return web.diagnosticCommand || "";
    if (web?.apiLocked) return web.maintenanceCommand || "";
    return "";
  }
  function newerRelease(latest, current) {
    if (!latest || !current || latest === current) return false;
    if (![latest, current].every(v => /^\d+(?:\.\d+)+$/.test(v))) return false;
    const a = latest.split(".").map(Number), b = current.split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    }
    return false;
  }
  function renderUpdateDialog() {
    const apiCur = web?.apiVersion || "未知";
    const apiNew = web?.latest?.api;
    const webCur = web?.installed || web?.version || "未安装";
    const webNew = web?.latest?.web;
    const planParts = [];
    if (newerRelease(apiNew, apiCur)) planParts.push("API：" + apiCur + " → " + apiNew);
    else if (apiNew) planParts.push("API：" + apiCur + "（无需更新）");
    else planParts.push("API：当前 " + apiCur + "（更新时向 PyPI 查询最新版）");
    if (webNew && (!web?.installed || newerRelease(webNew, webCur))) planParts.push("Web：" + webCur + " → " + webNew);
    else if (webNew) planParts.push("Web：" + webCur + "（无需更新）");
    else planParts.push("Web：当前 " + webCur);
    show("update-plan", planParts.join(" · ") + "。");
    const warn = $("update-warning");
    const box = $("dialog-maint-box");
    const cmdInput = $("dialog-maint-cmd");
    const copyBtn = $("dialog-copy-maint");
    if (web?.apiBroken?.length) {
      warn.textContent = "检测到残留目录：" + web.apiBroken.join(", ") + "。请先在 PowerShell 中检查残留目录并修复虚拟环境再更新。";
      warn.hidden = false;
      $("confirm-update").disabled = true;
      const diag = web.diagnosticCommand || "";
      box.hidden = !diag;
      cmdInput.value = diag;
      copyBtn.textContent = "复制检查命令";
      copyBtn.dataset.origLabel = "复制检查命令";
    } else if (web?.apiLocked) {
      const apiHasUpdate = Boolean(newerRelease(apiNew, apiCur));
      warn.textContent = apiHasUpdate
        ? "API 文件被占用或没有写入权限。请先备份，再用管理员 PowerShell 执行维护命令。命令会按需停服、更新、重启并检查连接。"
        : "API 文件被占用或没有写入权限。维护命令会先检查版本。仅更新 Web 时不会停止 API。";
      warn.hidden = false;
      $("confirm-update").disabled = true;
      const cmd = web.maintenanceCommand || "";
      box.hidden = !cmd;
      cmdInput.value = cmd;
      copyBtn.textContent = "复制维护命令";
      copyBtn.dataset.origLabel = "复制维护命令";
    } else if (web && !web.localApi) {
      warn.textContent = "当前配置使用远端 Hindsight API，仅支持更新本机 8888 服务。";
      warn.hidden = false;
      $("confirm-update").disabled = true;
      box.hidden = true;
      cmdInput.value = "";
    } else if (web && !web.apiVersion) {
      warn.textContent = "未检测到 Hindsight_Server 虚拟环境，无法自动更新 API。";
      warn.hidden = false;
      $("confirm-update").disabled = true;
      box.hidden = true;
      cmdInput.value = "";
    } else {
      warn.hidden = true;
      $("confirm-update").disabled = false;
      box.hidden = true;
      cmdInput.value = "";
    }
  }
  function renderWeb(state) {
    const { online, connected, managed, port, job, available } = state;
    const external = online && !managed;
    const running = !!job?.running;
    const blocked = state.error === "unsupported" || state.error === "not-local";
    const toggle = $("web-toggle"), open = $("web-open");
    const lost = state.interrupted;
    let title, detail, tone = "warn";
    if (blocked) {
      title = "请在部署端管理";
      detail = state.error === "unsupported" ? "此处只支持在 Windows 上管理 Web。"
        : "仅支持本机免密 API（http://127.0.0.1:8888）。其他地址、代理或带密钥的服务，请在原部署环境管理 Web。";
      $("local-panel").hidden = true;
      $("managed-elsewhere").hidden = false;
      show("managed-elsewhere", detail);
      tone = "";
    } else if (state.error === "expired") {
      title = "工作台已重载";
      detail = "请先处理本页草稿，刷新工作台后再管理 Web。";
    } else if (state.error) {
      title = "状态待确认";
      detail = "暂时无法读取 Web 状态，请刷新重试。";
    } else if (online) {
      title = external ? "由其他程序管理" : "运行中";
      detail = "http://127.0.0.1:" + port + "/dashboard";
      if (state.otherApi) detail += " · 此网页连接的是其他 API";
      else if (state.healthUnknown) detail += " · 网页可用，暂时无法确认 API 状态";
      else if (!connected) detail += " · 网页可用，但未连上 API";
      else tone = "good";
      if (external) detail += " · 请在原启动器中停止";
      if (port === 19999) detail += " · 正在使用备用端口";
      if (managed && state.resumeUnavailable) detail += " · 重载插件后可能需要手动启动";
    } else if (managed) {
      title = "网页暂未就绪";
      detail = "Web 进程还在，端口 " + port + " 暂未返回控制台。请稍后刷新，或停止后重新启动。";
    } else if (state.uncertain) {
      title = "端口待确认";
      detail = available ? "另一个端口正在使用，尚未确认是否为 Hindsight。请先刷新，或在 " + available + " 上启动。"
        : "9999 和 19999 都无法使用。请检查端口占用或系统权限后刷新。";
    } else {
      title = lost ? "上次运行已中断" : "未运行";
      detail = lost ? "未检测到上次启动的 Web。可以手动重新启动。"
        : "关闭网页服务不会停止 Hindsight API。首次启动可能需要从 npm 下载。";
      tone = lost ? "warn" : "";
    }
    if (running && ["start", "stop", "resume"].includes(job.action)) {
      title = { start: "正在启动", stop: "正在停止", resume: "正在检查上次运行" }[job.action];
      detail = "操作完成后会自动刷新。";
      tone = "accent";
    }
    show("web-state", title, tone);
    show("web-detail", detail);
    toggle.hidden = !!state.error || external || !managed && !available;
    toggle.disabled = running || toggle.hidden;
    show("web-toggle", managed ? "停止 Web" : state.uncertain && available ? "在 " + available + " 启动" : "启动 Web");
    toggle.className = managed ? "secondary" : "";
    open.hidden = !online || !!state.error;
    open.disabled = open.hidden || running;
    $("web-refresh").disabled = false;
  }

  function renderVersions(state) {
    const { job, latest } = state;
    const busy = !!job?.running;
    $("local-panel").hidden = false;
    $("managed-elsewhere").hidden = true;
    const label = (name, current, remote) => name + " " + current +
      (newerRelease(remote, current) ? "（可更新至 " + remote + "）" : current === remote ? "（最新）" : "");
    const apiLabel = state.apiVersion ? label("已安装 API", state.apiVersion, latest?.api)
      : state.apiAmbiguous ? "检测到多个 API 版本，请检查虚拟环境" : "未找到可维护的本机 API 虚拟环境";
    const webLabel = state.installed ? label("已安装 Web", state.installed, latest?.web) : "未找到本机 Web 安装包";
    const sameApi = state.apiVersion && state.apiRunning === state.apiVersion;
    const running = state.apiRunning ? label("运行中 API", state.apiRunning, sameApi ? latest?.api : null) : "未能确认 API 运行版本";
    const active = state.version && state.installed !== state.version ? " · 运行中 Web " + state.version : "";
    show("versions", [running, sameApi ? "" : apiLabel, webLabel + active].filter(Boolean).join(" · "));
    const apiHasUpdate = newerRelease(latest?.api, state.apiVersion);
    const unavailable = [!latest?.api && "PyPI", !latest?.web && "npm"].filter(Boolean);
    show("version-check", web.latestCheckedAt
      ? "上次检查 " + new Date(web.latestCheckedAt).toLocaleString() +
        (unavailable.length ? " · 未取得 " + unavailable.join("、") + " 的版本信息" : "")
      : "检查更新时将访问 PyPI 和 npm。", web.latestCheckedAt && unavailable.length ? "warn" : "");
    const hint = $("local-hint");
    const maintBox = $("local-maint-box");
    const maintCmd = $("local-maint-cmd");
    if (web.apiBroken?.length) {
      const diag = web.diagnosticCommand || "";
      show("local-hint-text", "检测到虚拟环境残留目录（" + web.apiBroken.join(", ") + "），可能是上次更新中断导致。可运行下方只读命令检查残留位置。");
      maintCmd.value = diag;
      maintCmd.hidden = !diag;
      $("copy-maint").textContent = "复制检查命令";
      $("copy-maint").dataset.origLabel = "复制检查命令";
      $("copy-maint").hidden = !diag;
      $("recheck-lock").hidden = false;
      maintBox.hidden = false;
      hint.hidden = false;
    } else if (web.apiLocked && apiHasUpdate) {
      const cmd = web.maintenanceCommand || "";
      show("local-hint-text", "API " + latest.api + " 可用。启动文件被占用或不可写。请先备份数据库，再在管理员 PowerShell 中运行维护命令。");
      maintCmd.value = cmd;
      maintCmd.hidden = !cmd;
      $("copy-maint").textContent = "复制维护命令";
      $("copy-maint").dataset.origLabel = "复制维护命令";
      $("copy-maint").hidden = !cmd;
      $("recheck-lock").hidden = false;
      maintBox.hidden = false;
      hint.hidden = false;
    } else {
      maintCmd.value = "";
      maintBox.hidden = true;
      hint.hidden = true;
    }
    $("check-updates").disabled = busy;
    $("update").disabled = busy || !state.localApi || !state.apiVersion;
    show("update", busy && job.action === "update" ? "正在更新…" : "查看更新方案");
    if ($("update-dialog").open) renderUpdateDialog();
  }

  function localMessage(text = "", tone = "", key = "") {
    if (key && key === localDismissedKey) text = "";
    $("local-result").hidden = !text;
    $("local-result").dataset.tone = tone;
    $("local-result").dataset.jobKey = key;
    show("local-result-text", text, tone);
  }

  function renderJob(job, state) {
    $("local-progress").hidden = !job?.running;
    if (job?.running) {
      localMessage();
      const total = job.total || 1;
      const step = Math.min(total, Math.max(0, job.step || 0));
      $("job-bar").max = total;
      $("job-bar").value = step || 0.2;
      show("job-label", job.label || progress[job.action] || "正在处理…");
      show("job-meta", [total > 1 && step ? "第 " + step + " 步，共 " + total + " 步" : "",
        formatElapsed(job.startedAt)].filter(Boolean).join(" · "));
      show("job-detail", job.detail || "");
      return;
    }
    const key = job && job.action + ":" + (job.finishedAt || job.startedAt || 0);
    // A terminal error is a report about that attempt. Never keep warning
    // about a failed start after the same dashboard has become available.
    if (!job || job.finishedAt && Date.now() - job.finishedAt > 120000) return localMessage();
    if (job.error) {
      const recovered = (["start", "resume"].includes(job.action) && state.online && state.managed)
        || (job.action === "stop" && !state.managed && !state.uncertain);
      if (recovered) return localMessage();
      const text = (job.changed ? "API 已更新，重启服务后生效。" : "") +
        (localErrors[job.error] || "本机操作未完成，请刷新后重试。") +
        (job.detail ? " " + job.detail : "");
      return localMessage(text, job.error === "web-pending" ? "warn" : "error", key);
    }
    if (job.action === "update") {
      const webPart = job.webSkipped && state.version && state.version !== job.web
        ? "已安装 Web " + job.web + "，重启 Web 后生效。"
        : job.webSkipped ? "Web " + job.web + " 已是最新。"
        : "Web " + job.web + " 已安装，下次启动生效。";
      localMessage((job.changed ? "API 已更新至 " + job.apiVersion + "，启动服务后生效。" :
        "API " + job.apiVersion + " 无需更新。") + webPart, "good", key);
    } else if (job.action === "resume" && job.resumed && state.online && state.managed) {
      localMessage("插件已重新加载，Web 控制台已恢复。", "good", key);
    } else localMessage();
  }

  async function local(action = activePanel === "service" ? "status" : "web") {
    const reading = action === "web" || action === "status";
    if (pendingReconnect || stale || localAction || (reading && (!visible || document.hidden))) return;
    const started = Date.now(), seq = ++localSeq;
    localAction = !reading;
    clearTimeout(localTimer);
    let delay = 15000;
    const disable = () => {
      for (const id of ["web-open", "web-toggle", "update", "check-updates", "web-refresh"]) $(id).disabled = true;
    };
    $("web-refresh").disabled = true;
    if (!reading) {
      localDismissedKey = "";
      disable();
      renderJob({ action, running: true, startedAt: started });
    }
    try {
      const data = { action };
      if (web?.instance && ["start", "open", "stop"].includes(action)) data.instance = web.instance;
      const state = await api("local", data);
      if (seq !== localSeq || stale || pendingReconnect) return;
      // A sleep/wake cycle can complete a pre-sleep fetch long after its
      // observation ceased to be useful. Never replay an action automatically.
      if (Date.now() - started > 15000 || state.error === "refresh-required") {
        disable();
        delay = 100;
        return;
      }
      if (["not-local", "unsupported"].includes(state.error)) {
        web = undefined;
        renderWeb(state);
        renderJob(null);
        delay = 0;
        return;
      }
      if (state.error) throw Error(state.error);
      if (!reading && action !== "latest") {
        renderJob(state.job, state);
        delay = 350;
        return;
      }
      web = state;
      renderWeb(state);
      renderJob(state.job, state);
      if (action !== "web") renderVersions(state);
      if (state.job?.running) delay = 900;
      else if (action === "web" && activePanel === "service") delay = 100;
    } catch (error) {
      if (seq !== localSeq || pendingReconnect || stale) return;
      delay = error.message === "busy" ? 750 : 3000;
      web = undefined;
      disable();
      $("local-progress").hidden = true;
      renderWeb({ error: error.message || "unavailable" });
      localMessage(localErrors[error.message] || (reading
        ? "工作台没有响应。稍后会自动重试。" : "还没收到操作结果，请先刷新状态，避免重复操作。"), "warn");
    } finally {
      if (seq === localSeq) {
        localAction = false;
        if (delay && visible && !document.hidden && !stale && !pendingReconnect) localTimer = setTimeout(() => void local(), delay);
      }
    }
  }
  async function copyText(text, { button, statusEl, textarea, serverCopyAction, successText = "已复制。" } = {}) {
    const setStatus = (msg, tone = "") => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.dataset.tone = tone;
    };
    const markButton = () => {
      if (!button) return;
      const orig = button.dataset.origLabel || button.textContent;
      button.dataset.origLabel = orig;
      button.textContent = "已复制 ✓";
      clearTimeout(copyResetTimers.get(button));
      copyResetTimers.set(button, setTimeout(() => { button.textContent = orig; }, 2000));
    };
    if (!text) {
      setStatus("暂无可复制内容", "warn");
      return false;
    }
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        markButton();
        setStatus(successText, "good");
        return true;
      }
    } catch { /* Fall through to execCommand / server copy fallback. */ }
    let temp;
    try {
      const target = textarea && !textarea.hidden ? textarea : (temp = document.createElement("textarea"));
      if (temp) {
        temp.value = text;
        temp.setAttribute("readonly", "");
        temp.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
        const hostEl = button?.closest?.("dialog[open]") || statusEl?.closest?.("dialog[open]") || document.body;
        hostEl.append(temp);
      }
      target.focus?.();
      target.select?.();
      target.setSelectionRange?.(0, text.length);
      if (document.execCommand?.("copy") === true) {
        markButton();
        setStatus(successText, "good");
        return true;
      }
    } catch { /* Fall through to server-side fallback or manual selection. */ }
    finally {
      temp?.remove?.();
    }
    if (serverCopyAction) {
      try {
        const res = await api("local", { action: serverCopyAction });
        if (res?.copied === true) {
          markButton();
          setStatus(successText, "good");
          return true;
        }
      } catch { /* Fall through to manual copy instruction. */ }
    }
    if (textarea) {
      textarea.focus?.();
      textarea.select?.();
      textarea.setSelectionRange?.(0, text.length);
    }
    setStatus("自动复制受限，已选中命令，请按 Ctrl+C 复制。", "warn");
    return false;
  }
  function bindAutoSelect(id) {
    const el = $(id);
    const selectAll = () => { el.select?.(); el.setSelectionRange?.(0, el.value.length); };
    el.addEventListener("click", selectAll);
    el.addEventListener("focus", selectAll);
  }
  bindAutoSelect("local-maint-cmd");
  bindAutoSelect("dialog-maint-cmd");
  $("local-result-dismiss").addEventListener("click", () => {
    localDismissedKey = $("local-result").dataset.jobKey || "";
    $("local-result").hidden = true;
    show("local-result-text", "");
  });
  $("copy-maint").addEventListener("click", () => void copyText(activeMaintenanceCommand(), {
    button: $("copy-maint"),
    statusEl: $("local-copy-status"),
    textarea: $("local-maint-cmd"),
    serverCopyAction: "copy-maintenance",
    successText: web?.apiBroken?.length ? "已复制检查命令，请在 PowerShell 中运行。" : "已复制，请在管理员 PowerShell 中运行。"
  }));
  $("dialog-copy-maint").addEventListener("click", () => void copyText(activeMaintenanceCommand(), {
    button: $("dialog-copy-maint"),
    statusEl: $("dialog-copy-status"),
    textarea: $("dialog-maint-cmd"),
    serverCopyAction: "copy-maintenance",
    successText: web?.apiBroken?.length ? "已复制检查命令，请在 PowerShell 中运行。" : "已复制，请在管理员 PowerShell 中运行。"
  }));
  $("recheck-lock").addEventListener("click", () => void local());
  $("check-updates").addEventListener("click", () => void local("latest"));
  $("web-refresh").addEventListener("click", () => void local());
  window.addEventListener("pageshow", event => { if (event.persisted && visible) void local(); });
  document.addEventListener?.("visibilitychange", () => {
    if (!document.hidden && visible) void local();
    else clearTimeout(localTimer);
  });
  $("web-toggle").addEventListener("click", () => void local(web?.managed ? "stop" : "start"));
  $("web-open").addEventListener("click", () => void local("open"));
  $("update").addEventListener("click", () => {
    show("dialog-copy-status", "");
    renderUpdateDialog();
    $("update-dialog").showModal();
    void local();
  });
  $("cancel-update").addEventListener("click", () => $("update-dialog").close());
  $("confirm-update").addEventListener("click", () => {
    $("update-dialog").close();
    void local("update");
  });
  $("check").addEventListener("click", () => { void check(); void local(); });
  $("service-check").addEventListener("click", () => void check());
  $("go-operations").addEventListener("click", () => {
    $("mem-mode").value = "operations";
    $("mem-bank").value = saved?.bank ?? snapshot.defaultBank ?? defaults.bank;
    memBank = "";
    panels("memories");
  });
  $("test-models").addEventListener("click", () => $("model-dialog").showModal());
  $("cancel-models").addEventListener("click", () => $("model-dialog").close());
  $("confirm-models").addEventListener("click", async () => {
    $("model-dialog").close();
    $("test-models").disabled = true;
    show("model-state", "正在测试已保存的默认库…");
    try {
      const result = await api("models", { confirm: true });
      const roles = { retain: "写入", consolidation: "整理", reflect: "反思" };
      const states = { connected: "可用", not_configured: "未配置", auth_failed: "模型授权失败", unreachable: "无法访问", timeout: "超时" };
      if (result.error) return show("model-state", ["not-found", "method-not-allowed"].includes(result.error)
        ? "服务不支持此检查或已禁用。" : optionsText[result.error] || "模型检查不可用", "warn");
      show("model-state", result.operations.map(row => roles[row.operation] + " " + states[row.status]).join(" · "),
        result.operations.every(row => row.status === "connected") ? "good" : "warn");
    } catch { show("model-state", "未能完成模型检查。", "warn"); }
    finally { $("test-models").disabled = false; }
  });
  $("check-draft").addEventListener("click", () => void check(true));
  $("save").addEventListener("click", () => void save());
  $("reconnect").addEventListener("click", () => void reconnect(true));
  $("discard").addEventListener("click", async () => {
    if (stale) {
      dirty = false;
      location.reload();
      return;
    }
    try {
      const response = await call("options.get");
      saved = response.data ?? {};
      fill(saved);
      await refresh();
      void loadBanks();
      show("status", "草稿已放弃。");
    } catch { show("status", "无法重新读取配置。", "error"); }
  });
  $("back").addEventListener("click", () => history.back());
  $("add-agent").addEventListener("click", () => {
    $("manual-id").value = "";
    show("dialog-error", "");
    $("agent-dialog").showModal();
    $("manual-id").focus();
  });
  $("close-dialog").addEventListener("click", () => $("agent-dialog").close());
  $("manual-id").addEventListener("input", () => show("dialog-error", ""));
  $("confirm-agent").addEventListener("click", () => {
    if (!saved || busy) return;
    const id = agentId($("manual-id").value);
    if (!/^[a-z0-9][a-z0-9._# -]{0,127}$/.test(id) || id === "unknown") return show("dialog-error", "请输入有效的 Agent ID。");
    if (currentRows().some(row => row.id === id) || Object.hasOwn(draftRules, id)) return show("dialog-error", "这个 Agent 已在列表中。");
    const policy = $("agent_mode").value === "auto" ? "auto" : "off";
    draftRules[id] = { recall: policy, capture: policy };
    $("agent-dialog").close();
    const keyword = $("filter-agent").value.trim().toLowerCase();
    if (keyword && !id.includes(keyword)) $("filter-agent").value = "";
    if ($("filter-policy").value !== "all") $("filter-policy").value = "all";
    changed();
    show("status", "已添加 Agent「" + id + "」（未保存）");
  });
  $("manual-id").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) $("confirm-agent").click();
  });

  void (async () => {
    buttons();
    if (parent !== window) {
      try {
        const hello = await call("hello");
        host = { origin: hello.origin };
        visible = hello.data?.visible !== false;
        theme(hello.data);
        saved = (await call("options.get")).data ?? {};
        fill(saved);
        show("status", new URLSearchParams(location.search).has("saved") ? "已保存。等待网关确认新配置。" : "配置已读取。");
        void getUsageHint().then(async changed => {
          if (!changed) return;
          await refreshing;
          if (visible) void refresh();
        });
      } catch {
        show("status", "Magpie 设置接口不可用。状态可查看，保存需从 Magpie 重新打开。", "warn");
      }
    } else {
      show("status", "本地预览模式。从 Magpie 打开可编辑策略。");
    }
    const panel = new URLSearchParams(location.search).get("panel");
    if (["activity", "connection", "memories", "service"].includes(panel)) panels(panel);
    if (activePanel !== "service") void local();
    $("back").hidden = !(parent !== window && document.referrer && /\/settings\.html(?:[?#]|$)/i.test(document.referrer));
    await refresh();
    void loadBanks();
    function checkIfDue() {
      if (visible && !stale && !pendingReconnect && !$("check").disabled &&
          Date.now() - (snapshot.connection?.checkedAt || 0) >= 60000) void check(false, true);
    }
    checkIfDue();
    setInterval(() => {
      if (visible && !document.hidden && !stale && !pendingReconnect) void refresh().then(checkIfDue);
    }, 15000);
  })();
})();
