(() => {
  const $ = id => document.getElementById(id);
  const token = document.querySelector('meta[name="call-compact-token"]').content;
  let snapshot = null, rawOptions = {}, filter = "all", selected = "", busy = false, toastTimer;
  let providerCatalog = [], selectedProviders = new Set();
  let summaryCatalog = [], selectedSummary = "";
  const labels = { counting: "计数中", near: "接近阈值", due: "等待发送信号", waiting: "等待压缩确认", compacting: "客户端正在压缩", "summary-ready": "摘要已返回，待确认", error: "请求未完成", "turn-limit": "上游轮次已满", paused: "已暂停跟踪", legacy: "旧版记录 · 已停用" };
  const descriptions = {
    counting: "正在累计普通模型请求，工具循环中的推理同样计数。",
    near: "本轮调用次数已接近设置的阈值。",
    due: "本轮已到阈值，下一次普通推理将检查压缩条件。",
    waiting: "已向客户端请求压缩，正在等待该代理带回新摘要。",
    compacting: "观察到客户端发起压缩请求。摘要生成期间保留本轮次数，失败时不会清零。",
    "summary-ready": "压缩请求已成功返回，本轮暂从 0 开始；下一次请求带回新摘要后确认。若客户端仍发送旧历史，会恢复原有计数。",
    error: "最近一次请求失败或未完整结束，已计入次数。完成回执由 Magpie 尽力通知。",
    "turn-limit": "已检测到供应商会话限次。本地次数与供应商计数可能不同；插件会尝试请求原生压缩恢复。后续带回新摘要时确认新周期。",
    paused: "记录已保留，当前开关或供应商选择不再覆盖这个对话。",
    legacy: "旧版记录未区分代理，已保留为历史，不再累计或触发压缩。每个代理的新计数从升级后的首次请求开始。",
  };
  const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const number = value => new Intl.NumberFormat("zh-CN").format(value || 0);
  const client = agent => ({ codex: "Codex", claude: "Claude Code", "claude-desktop": "Claude Desktop" })[agent] || agent;
  const role = s => s.version !== 2 ? "旧版合计" : s.role === "subagent" ? "子代理" : "主代理";
  const short = value => value.length > 19 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
  const stamp = value => value ? new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "尚未记录";
  const relative = value => {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
    if (seconds < 10) return "刚刚";
    if (seconds < 60) return `${seconds} 秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
    return `${Math.floor(seconds / 86400)} 天前`;
  };
  function toast(text) {
    clearTimeout(toastTimer); $("toast").textContent = text; $("toast").hidden = false;
    toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3500);
  }
  async function api(path, data) {
    const response = await fetch(new URL(`api/${path}`, location.href), {
      method: data ? "POST" : "GET", headers: { "X-Call-Compact-Token": token, ...(data ? { "Content-Type": "application/json" } : {}) },
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(7000),
    });
    const value = await response.json();
    if (!response.ok) {
      if (value.error === "page-reloaded") { location.reload(); throw new Error("服务已重启，正在重新连接…"); }
      throw new Error(value.error || `连接失败 (${response.status})`);
    }
    return value;
  }
  function progress(item) {
    if (!snapshot.options.triggerOnInterval) return "";
    return `<div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, item.count / item.interval * 100)}%"></div></div>`;
  }
  function render() {
    if (!snapshot) return;
    const { sessions, options } = snapshot;
    $("metric-total").textContent = number(sessions.filter(s => s.version === 2).length);
    $("metric-active").textContent = number(sessions.filter(s => s.version === 2 && s.active).length);
    $("metric-waiting").textContent = number(sessions.filter(s => ["waiting", "compacting", "summary-ready"].includes(s.status)).length);
    $("metric-errors").textContent = number(sessions.reduce((sum, s) => sum + (s.failedResponses || 0), 0));
    $("enabled-badge").textContent = !options.enabled ? "已暂停" : options.providers.length || options.modelPrefixes.length ? "已启用" : "待选择供应商";
    $("enabled-badge").classList.toggle("off", !options.enabled);
    const scopes = [...options.providers, ...options.modelPrefixes];
    const policy = options.triggerOnInterval ? `每 <strong>${number(options.interval)}</strong> 次调用请求压缩` : options.recoverTurnLimit ? "仅在上游会话限次时请求压缩" : "仅记录调用次数";
    $("policy-text").innerHTML = `${policy}<span aria-hidden="true"> · </span><span>${escape(scopes.join("、") || "请先选择供应商")}</span>`;
    const query = $("search").value.trim().toLowerCase();
    const agent = $("client-filter").value;
    const scope = $("role-filter").value;
    let rows = sessions.filter(s => {
      if (agent !== "all" && agent !== s.agent) return false;
      if (scope === "legacy" ? s.version === 2 : s.version !== 2 || (scope !== "all" && scope !== s.role)) return false;
      if (query && ![s.session, s.subagent, s.label, s.model, s.provider, s.cwd].some(v => String(v || "").toLowerCase().includes(query))) return false;
      if (filter === "near" && !["near", "due"].includes(s.status)) return false;
      if (filter === "waiting" && !["waiting", "compacting", "summary-ready"].includes(s.status)) return false;
      if (filter === "error" && !["error", "turn-limit"].includes(s.status)) return false;
      return true;
    });
    if ($("sort").value === "count") rows = rows.toSorted((a, b) => b.count - a.count || b.updatedAt.localeCompare(a.updatedAt));
    $("result-count").textContent = `${rows.length} 个对话`;
    // Preserve keyboard focus across refreshes, and skip rebuilding identical rows.
    const html = rows.map(s => `<tr class="${s.status}" data-key="${s.key}" tabindex="0" aria-label="${escape(s.label || short(s.session))}，${s.count} 次，${labels[s.status]}">
      <td><div class="conversation"><span class="client-mark ${s.agent.startsWith("claude") ? "claude" : "codex"}" aria-hidden="true">${s.agent.startsWith("claude") ? "✳" : "⌘"}</span><div class="conversation-copy"><div class="session-name">${escape(s.label || `${client(s.agent)} · ${short(s.subagent || s.session)}`)}<span class="role-label">${role(s)}</span></div><div class="session-sub" title="${escape(s.model)} · 会话 ${escape(s.session)}">${escape(s.model)}${s.role === "subagent" ? ` · ${escape(short(s.session))}` : ""}</div></div></div></td>
      <td><div class="count-info"><strong>${number(s.count)}</strong><span>${options.triggerOnInterval ? `/ ${number(s.interval)}` : "次"}</span><small>${s.turnLimitPending ? "上游已限次" : !options.triggerOnInterval ? "本地统计" : s.remaining ? `还差 ${number(s.remaining)} 次` : "已到阈值"}</small></div>${progress(s)}</td>
      <td><span class="status ${s.status}">${labels[s.status]}</span></td><td class="cycle-cell"><span class="cycle-value">${number(s.cycle + 1)}</span></td>
      <td><div class="recent-main" title="${stamp(s.lastActivityAt || s.lastRequestAt || s.updatedAt)}">${relative(s.lastActivityAt || s.lastRequestAt || s.updatedAt)}</div><div class="recent-sub">${s.active ? "近期有调用" : "暂无近期调用"}</div></td><td class="row-action"><button class="icon-button" aria-label="查看对话详情">›</button></td></tr>`).join("");
    if ($("session-list").innerHTML !== html) {
      const focused = document.activeElement?.closest("tr[data-key]")?.dataset.key;
      $("session-list").innerHTML = html;
      if (focused) $("session-list").querySelector(`tr[data-key="${focused}"]`)?.focus({ preventScroll: true });
    }
    $("empty").hidden = rows.length > 0;
    $("empty-title").textContent = sessions.length ? "没有符合条件的对话" : "还没有记录到对话";
    $("empty-text").textContent = scope === "legacy" ? "旧版记录会保留在这里，不参与新计数。" : agent.startsWith("claude") && !sessions.some(s => s.agent === agent && s.version === 2) ? `尚未收到 ${client(agent)} 的匹配请求。请确认它经过 Magpie，并在压缩设置中勾选供应商。` : sessions.length ? "调整筛选条件，或等待升级后的首次请求；旧版记录可在代理筛选中查看。" : scopes.length ? `使用所选供应商的模型发送请求后，对话就会出现在这里。` : "请打开压缩设置，选择需要跟踪的供应商。";
    $("version").textContent = snapshot.version;
    if ($("detail-dialog").open && !$("detail-body").contains(document.activeElement)) renderDetail();
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      snapshot = await api("sessions");
      $("connection-error").hidden = true;
      $("sync-state").textContent = "自动刷新 · 3 秒";
      $("sync-state").classList.remove("stale");
      render();
    } catch (error) {
      $("connection-error").textContent = `未能刷新：${error.message}${snapshot ? `；保留 ${stamp(snapshot.at)} 的数据。` : ""}`;
      $("connection-error").hidden = false;
      $("sync-state").textContent = "等待重新连接";
      $("sync-state").classList.add("stale");
    } finally { busy = false; }
  }
  function openSettings() {
    if (!snapshot) { toast("请等待管理页连接完成"); return; }
    const o = snapshot.options;
    $("opt-enabled").checked = o.enabled; $("opt-interval").value = o.interval;
    $("opt-local").checked = o.triggerOnInterval; $("opt-interval").disabled = !o.triggerOnInterval;
    $("opt-prefixes").value = o.modelPrefixes.join("\n"); $("opt-tokens").value = o.triggerTokens;
    selectedProviders = new Set(o.providers);
    selectedSummary = o.summaryModel || ""; renderSummaryModels();
    $("provider-search").value = ""; renderProviders(); loadProviders();
    $("opt-state").value = o.stateDir; $("opt-port").value = o.pagePort; $("opt-recovery").checked = o.recoverTurnLimit;
    $("opt-state").disabled = Boolean(snapshot.relays?.length);
    $("storage-path").textContent = snapshot.directory; $("settings-error").hidden = true;
    $("relay-badge").textContent = snapshot.relays?.length ? `已接管 ${snapshot.relays.length} 个供应商` : "未启用";
    $("relay-status").textContent = snapshot.relayError || (snapshot.relays?.length ? `生效供应商：${snapshot.relays.map(p => p.id).join("、")}。本地已备份原配置。` : "保存供应商选择后生效，客户端地址无需更改。");
    $("settings-dialog").showModal();
  }
  function renderProviders() {
    const query = $("provider-search").value.trim().toLowerCase();
    const providers = [...providerCatalog, ...[...selectedProviders].filter(id => !providerCatalog.some(p => p.id === id)).map(id => ({ id, unavailable: true }))];
    const matches = providers.filter(p => p.id.toLowerCase().includes(query));
    $("provider-selection-count").textContent = `已选 ${selectedProviders.size} 项`;
    $("provider-list").innerHTML = matches.map(p => `<label class="provider-option"><input type="checkbox" data-provider="${escape(p.id)}" ${selectedProviders.has(p.id) ? "checked" : ""}><span><strong>${escape(p.id)}</strong><small>${p.unavailable ? "当前目录未列出，保留已有选择" : `${p.group ? "路由组" : "供应商"} · ${number(p.models)} 个模型`}</small></span><span class="provider-check" aria-hidden="true">✓</span></label>`).join("") || `<p class="provider-empty">${query ? "没有匹配的供应商" : "目录读取后会在这里列出供应商"}</p>`;
  }
  function renderSummaryModels() {
    const ids = [...new Set([...summaryCatalog, ...(selectedSummary ? [selectedSummary] : [])])];
    const owner = selectedSummary.split("/")[0];
    const select = $("summary-provider");
    select.replaceChildren(new Option("沿用对话供应商", ""));
    for (const provider of new Set(ids.map(id => id.split("/")[0]))) select.add(new Option(provider, provider));
    select.value = owner;
    const models = $("summary-model");
    models.replaceChildren();
    for (const id of ids.filter(id => id.startsWith(owner + "/"))) {
      const label = id.slice(owner.length + 1) + (summaryCatalog.includes(id) ? "" : "（目录未列出）");
      models.add(new Option(label, id));
    }
    models.value = selectedSummary;
    $("summary-model-field").hidden = !owner;
  }
  async function loadProviders() {
    $("provider-catalog-state").textContent = "正在读取 Magpie 模型目录…";
    $("provider-reload").disabled = true;
    try {
      const catalog = await api("providers");
      providerCatalog = catalog.providers; summaryCatalog = catalog.summaryModels; renderSummaryModels();
      $("provider-catalog-state").textContent = `来自本机 Magpie · ${providerCatalog.length} 项`;
      renderProviders();
    } catch (error) { $("provider-catalog-state").textContent = `目录读取失败：${error.message}`; }
    finally { $("provider-reload").disabled = false; }
  }
  async function saveSettings(event) {
    event.preventDefault();
    for (const input of $("settings-form").querySelectorAll("input, textarea")) if (!input.reportValidity()) return;
    const modelPrefixes = $("opt-prefixes").value.split(/[\n,，]/).map(s => s.trim()).filter(Boolean);
    const values = {
      ...rawOptions, enabled: $("opt-enabled").checked, interval: $("opt-local").checked ? Number($("opt-interval").value) : snapshot.options.interval,
      triggerOnInterval: $("opt-local").checked,
      summaryModel: selectedSummary,
      providers: [...selectedProviders],
      modelPrefixes: [...new Set(modelPrefixes)], triggerTokens: Number($("opt-tokens").value),
      stateDir: $("opt-state").value.trim(), pagePort: Number($("opt-port").value), recoverTurnLimit: $("opt-recovery").checked,
    };
    $("save-settings").disabled = true; $("save-settings").textContent = "保存中…";
    try {
      rawOptions = await host.options.set(values);
      $("settings-dialog").close();
      toast("设置已保存，正在重新连接…");
      const theme = await host.ready;
      // The options change restarts Magpie's Bun host. Navigate once to obtain
      // the new service's token, including when its port has changed.
      const destination = theme.service || `http://127.0.0.1:${values.pagePort}/`;
      setTimeout(() => location.replace(destination), 1200);
    } catch (error) {
      $("settings-error").textContent = error.message; $("settings-error").hidden = false;
    } finally { $("save-settings").disabled = false; $("save-settings").textContent = "保存设置"; }
  }
  function renderDetail() {
    const s = snapshot?.sessions.find(item => item.key === selected);
    if (!s) { $("detail-dialog").close(); return; }
    const meta = [
      ["客户端", client(s.agent)], ["代理范围", role(s)], ["会话 ID", s.session], ...(s.subagent ? [["代理 ID", s.subagent]] : []), ["供应商", s.provider], ["当前模型", s.model],
      ...(s.lastSummaryModel ? [["最近请求的摘要模型", s.lastSummaryModel]] : []),
      ...(s.clientModel && s.clientModel !== s.model ? [["客户端模型 ID", s.clientModel]] : []),
      ...(s.cwd ? [["工作目录", s.cwd]] : []), ["累计请求", `${number(s.totalRequests)} 次`],
      ["本地周期", `第 ${number(s.cycle + 1)} 个（含手动重置）`], ["已观察信号", `${number(s.signals)} 次`],
      ["最近回复", ({ pending: "等待完成回执", completed: "已完成", "failed-or-incomplete": "失败或未完整结束", "manually-reset": "已手动重置", "summary-ready": "摘要已返回，待确认", "summary-failed": "摘要请求失败", "recovery-signal": "限次已拦截，已发送压缩信号" })[s.lastResponse] || "未记录"],
      ["未完成回复", `${number(s.failedResponses)} 次（按完成回执统计）`],
      ["最近压缩", stamp(s.lastCompactionAt)], ["首次记录", stamp(s.createdAt)],
    ];
    const eventText = e => ({ request: `记录第 ${number(e.count)} 次调用`, signal: "观察到压缩信号", "threshold-prompt": `累计 ${number(e.count)} 次，已请求${role(s)}执行原生压缩`, compaction: "已确认新摘要与压缩周期", "compaction-start": "客户端开始压缩", "summary-returned": "摘要已返回，本轮暂从 0 开始", "summary-unconfirmed": "未带回新摘要，恢复原有计数", "compaction-failed": e.reason === "turn-limit" ? "上游轮次已满，摘要请求被拒绝" : "摘要请求失败，保留原有计数", "manual-reset": "已手动重置本地计数", failed: "请求失败或未完整结束", "turn-limit": "检测到上游会话限次", "recovery-signal": "已拦截限次错误并发送压缩信号", "recovery-prompt": "限次仍待恢复，已在本地再次请求原生压缩" })[e.type] || e.type;
    const summaryFailed = s.compactionStage === "failed" && s.status === "error";
    $("detail-body").innerHTML = `<div id="alias-form" class="alias-form"><input id="session-alias" maxlength="80" aria-label="对话备注" placeholder="给这个对话添加备注" value="${escape(s.label || "")}"><button id="alias-save" class="button secondary" type="button">保存备注</button></div>
      <div class="detail-count ${s.status}"><p class="label">本轮模型调用</p><strong>${number(s.count)}</strong><span class="ratio">${snapshot.options.triggerOnInterval ? `/ ${number(s.interval)}` : "次"}</span>${progress(s)}<span class="status ${s.status}">${summaryFailed ? "摘要请求失败" : labels[s.status]}</span><p class="detail-status">${summaryFailed ? "客户端已尝试压缩，摘要请求失败，本轮计数保留。" : descriptions[s.status]}</p></div>
      <dl class="detail-meta">${meta.map(([label, value]) => `<div><dt>${label}</dt><dd class="${["会话 ID", "当前模型", "工作目录"].includes(label) ? "mono" : ""}">${escape(value)}</dd></div>`).join("")}</dl>
      <h3 class="activity-title">最近事件</h3><ol class="timeline">${(s.events || []).toReversed().slice(0, 16).map(e => `<li class="${e.type}"><span>${escape(eventText(e))}</span><time title="${stamp(e.at)}">${relative(e.at)}</time></li>`).join("") || '<li><span>升级后产生的事件会记录在这里</span></li>'}</ol>`;
    const saveAlias = async event => {
      event.preventDefault();
      try {
        await api("session", { key: selected, action: "label", value: $("session-alias").value });
        document.activeElement?.blur(); await refresh(); toast("备注已保存");
      } catch (error) { toast(error.message); }
    };
    $("alias-save").addEventListener("click", saveAlias);
    $("session-alias").addEventListener("keydown", event => { if (event.key === "Enter") saveAlias(event); });
  }
  function openDetail(key) { selected = key; renderDetail(); $("detail-dialog").showModal(); }
  for (const button of document.querySelectorAll("[data-filter]")) button.addEventListener("click", () => {
    filter = button.dataset.filter;
    for (const other of document.querySelectorAll("[data-filter]")) other.setAttribute("aria-pressed", String(other === button));
    render();
  });
  for (const id of ["search", "client-filter", "role-filter", "sort"]) $(id).addEventListener(id === "search" ? "input" : "change", render);
  $("provider-search").addEventListener("input", renderProviders);
  $("opt-local").addEventListener("change", () => { $("opt-interval").disabled = !$("opt-local").checked; });
  $("summary-provider").addEventListener("change", () => {
    const provider = $("summary-provider").value;
    selectedSummary = summaryCatalog.find(id => id.startsWith(provider + "/")) || "";
    renderSummaryModels();
  });
  $("summary-model").addEventListener("change", () => { selectedSummary = $("summary-model").value; });
  $("provider-reload").addEventListener("click", loadProviders);
  $("provider-list").addEventListener("change", event => {
    const input = event.target.closest("input[data-provider]");
    if (!input) return;
    if (input.checked) selectedProviders.add(input.dataset.provider); else selectedProviders.delete(input.dataset.provider);
    $("provider-selection-count").textContent = `已选 ${selectedProviders.size} 项`;
  });
  $("session-list").addEventListener("click", event => { const row = event.target.closest("tr[data-key]"); if (row) openDetail(row.dataset.key); });
  $("session-list").addEventListener("keydown", event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); const row = event.target.closest("tr[data-key]"); if (row) openDetail(row.dataset.key); } });
  for (const button of document.querySelectorAll("[data-close]")) button.addEventListener("click", () => $(button.dataset.close).close());
  for (const dialog of document.querySelectorAll("dialog")) dialog.addEventListener("click", event => { if (event.target === dialog && event.offsetX >= dialog.clientWidth) dialog.close(); });
  $("settings-open").addEventListener("click", openSettings);
  $("save-settings").addEventListener("click", saveSettings);
  $("settings-form").addEventListener("keydown", event => { if (event.key === "Enter" && event.target.tagName === "INPUT") saveSettings(event); });
  $("refresh").addEventListener("click", refresh);
  $("reset-open").addEventListener("click", () => { $("reset-error").hidden = true; $("reset-dialog").showModal(); });
  $("reset-confirm").addEventListener("click", async () => {
    $("reset-confirm").disabled = true;
    try { await api("session", { key: selected, action: "reset" }); $("reset-dialog").close(); await refresh(); renderDetail(); toast("本地计数已重置"); }
    catch (error) { $("reset-error").textContent = error.message; $("reset-error").hidden = false; }
    finally { $("reset-confirm").disabled = false; }
  });
  host.ready.then(async () => { rawOptions = await host.options.get(); await refresh(); }).catch(error => { $("connection-error").textContent = error.message; $("connection-error").hidden = false; });
  host.onVisibility(visible => { if (visible) refresh(); });
  setInterval(() => { if (host.visible && !document.hidden) refresh(); }, 3000);
})();
