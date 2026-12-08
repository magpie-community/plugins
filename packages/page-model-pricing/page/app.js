(() => {
  "use strict";

  const VALID_RATES = new Set(["all", "free", "priced", "unpriced"]);
  const VALID_SORTS = new Set(["recommended", "rate-asc", "rate-desc", "models", "name"]);
  const SEARCH_DEBOUNCE_MS = 160;
  const CHANGE_PREVIEW_ROWS = 5;
  const CHANGE_SEARCH_ROWS = 20;
  const MAX_RETRIES = 5;

  const state = {
    data: null,
    channel: "*",
    query: "",
    rate: "all",
    sort: "recommended",
    showHidden: false,
    hiddenOnly: false,
    compact: false,
    capabilities: { images: "any", reasoning: "any", tools: "any" },
    channelQuery: "",
    loading: false,
    offline: typeof navigator === "undefined" ? false : navigator.onLine === false,
    refreshError: "",
    lastSyncAt: "",
    lastAttemptAt: "",
    pending: new Set(),
    hiddenOps: new Map(),
    dismissedChanges: new Set(),
    expandedChanges: new Set(),
    closedChangeChannels: new Set(),
    changeViewClosures: { added: new Set(), removed: new Set() },
    changeViewKeys: { added: "", removed: "" },
    expandedChangeModels: new Set(),
    changeQueries: { added: "", removed: "" },
    poolReturnFocus: null,
    poolReturnFocusRef: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const closest = (target, selector) => target instanceof Element ? target.closest(selector) : null;

  let renderFrame = 0;
  let renderParts = new Set();
  let searchTimer = 0;
  let pendingSearchAnnouncement = false;
  let pendingChannelAnnouncement = false;
  let persistTimer = 0;
  let retryTimer = null;
  let retryCount = 0;
  let hiddenQueue = Promise.resolve();
  const searchTextCache = new WeakMap();
  const channelSearchTextCache = new WeakMap();
  const channelStatsCache = new WeakMap();

  function applyTheme(theme) {
    const requested = theme && typeof theme === "object"
      ? (theme.dark ? "dark" : "light")
      : (theme || new URLSearchParams(location.search).get("theme"));
    const dark = requested === "dark" || (requested !== "light" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }

  function announce(message) {
    const node = $("liveStatus");
    if (!node) return;
    node.textContent = "";
    clearTimeout(announce.timer);
    announce.timer = setTimeout(() => { node.textContent = message; }, 20);
  }

  function toast(message, tone = "ok", action = null) {
    const node = $("toast");
    node.replaceChildren(document.createTextNode(message));
    node.dataset.tone = tone;
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toast-action";
      button.textContent = action.label;
      button.addEventListener("click", () => {
        node.hidden = true;
        clearTimeout(toast.timer);
        action.onClick();
      });
      node.appendChild(button);
    }
    node.hidden = false;
    clearTimeout(toast.timer);
    const hide = () => {
      // Never remove a focused undo action before its user can activate it.
      if (node.contains(document.activeElement)) {
        clearTimeout(toast.timer);
        toast.timer = setTimeout(hide, 1000);
        return;
      }
      node.hidden = true;
    };
    toast.hide = hide;
    toast.timer = setTimeout(hide, action ? 6500 : 2800);
  }

  function formatRate(model) {
    if (model.free) return "免费";
    if (model.rate == null) return model.rateKnown === false ? "未标价" : "待定价";
    return `${model.rate}×`;
  }

  function formatCount(value) {
    if (!value) return "—";
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
    if (value >= 1000) return `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)}K`;
    return String(value);
  }

  function formatSyncTime(value, detailed = false) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("zh-CN", {
      ...(detailed ? { year: "numeric" } : {}),
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      ...(detailed ? { second: "2-digit" } : {}),
      hour12: false,
    });
  }

  function avatarHue(name) {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.codePointAt(0)) % 360;
    return hash;
  }

  function compareChannelNames(a, b, aId = "", bId = "") {
    const aLatin = /^[\x00-\x7F]/.test(a);
    const bLatin = /^[\x00-\x7F]/.test(b);
    if (aLatin !== bLatin) return aLatin ? -1 : 1;
    return (aLatin ? a.localeCompare(b, "en", { sensitivity: "base" }) : a.localeCompare(b, "zh-CN"))
      || String(aId).localeCompare(String(bId), "en", { sensitivity: "base" });
  }

  function channelAvatar(channel, size = "normal") {
    const title = channel.id === "*" ? "ALL" : (channel.label || channel.name || channel.id);
    const label = channel.id === "*" ? "ALL" : title.slice(0, 2).toUpperCase();
    const logo = channel.id === "*" ? null : channel.icon || globalThis.CHANNEL_LOGOS?.[String(channel.id).toLowerCase()];
    if (typeof logo === "string" ? /^data:image\//i.test(logo) : logo?.src) {
      const src = typeof logo === "string" ? logo : logo.src;
      return `<span class="channel-avatar has-logo plate-${logo.plate === "dark" ? "dark" : "light"} ${size}" style="--avatar-h:${avatarHue(title)}"><span class="channel-avatar-fallback" aria-hidden="true">${esc(label)}</span><img src="${esc(src)}" alt="" width="96" height="96" decoding="async" data-channel-logo="${esc(channel.id)}"></span>`;
    }
    return `<span class="channel-avatar ${size}" style="--avatar-h:${avatarHue(title)}">${esc(label)}</span>`;
  }

  function capabilityIcons(model) {
    const items = [
      [model.supportsImages, "图", "图像"],
      [model.supportsReasoning, "思", "推理"],
      [model.supportsTools, "具", "工具"],
    ].filter(([enabled]) => enabled);
    if (!items.length) return '<span class="muted">—</span>';
    return `<span class="capability-icons">${items.map(([, icon, label]) => `<span class="capability capability-${icon === "图" ? "image" : icon === "思" ? "reasoning" : "tools"}" title="${label}"><svg aria-hidden="true"><use href="#i-${icon === "图" ? "image" : icon === "思" ? "brain" : "tool"}"/></svg></span>`).join("")}</span>`;
  }

  function channelStats(channel) {
    let stats = channelStatsCache.get(channel);
    if (stats) return stats;
    let totalFree = 0;
    let totalHidden = 0;
    for (const model of channel.models) {
      if (model.free) totalFree += 1;
      if (model.hidden) totalHidden += 1;
    }
    stats = { totalModels: channel.models.length, totalFree, totalHidden };
    channelStatsCache.set(channel, stats);
    return stats;
  }

  function modelSearchText(model) {
    let text = searchTextCache.get(model);
    if (text != null) return text;
    const poolText = (model.routePools || []).map((pool) => pool.name).join(" ");
    text = [model.model, model.displayName, model.note, model.badge, poolText]
      .map((value) => String(value || "").toLowerCase())
      .join("\n");
    searchTextCache.set(model, text);
    return text;
  }

  function modelMatches(model, channel, query) {
    if (!query) return true;
    let channelText = channelSearchTextCache.get(channel);
    if (channelText == null) {
      channelText = [channel.id, channel.name, channel.label]
        .map((value) => String(value || "").toLowerCase())
        .join("\n");
      channelSearchTextCache.set(channel, channelText);
    }
    return `${channelText} ${modelSearchText(model)}`.includes(query);
  }

  function capabilityMatches(model) {
    const checks = [
      ["images", model.supportsImages],
      ["reasoning", model.supportsReasoning],
      ["tools", model.supportsTools],
    ];
    return checks.every(([key, declared]) => {
      const filter = state.capabilities[key];
      return filter === "any" || (filter === "yes" ? declared === true : declared !== true);
    });
  }

  function compareRates(a, b, direction) {
    const aKnown = Number.isFinite(a);
    const bKnown = Number.isFinite(b);
    if (!aKnown && !bKnown) return 0;
    if (!aKnown) return 1;
    if (!bKnown) return -1;
    return (a - b) * direction;
  }

  function lowestRateOf(models) {
    let lowest = Number.POSITIVE_INFINITY;
    for (const model of models) {
      if (Number.isFinite(model.rate) && model.rate < lowest) lowest = model.rate;
    }
    return Number.isFinite(lowest) ? lowest : null;
  }

  function filteredChannels() {
    if (!state.data) return [];
    const query = state.query.trim().toLowerCase();
    const hasActiveFilters = Boolean(query)
      || state.hiddenOnly
      || state.rate !== "all"
      || Object.values(state.capabilities).some((value) => value !== "any");
    const channels = state.data.channels
      .filter((channel) => state.channel === "*" || channel.id === state.channel)
      .map((channel) => {
        const stats = channelStats(channel);
        const models = channel.models.filter((model) => {
          if (state.hiddenOnly) {
            if (!model.hidden) return false;
          } else if (model.hidden && !state.showHidden) return false;
          if (state.rate === "free" && !model.free) return false;
          if (state.rate === "priced" && (model.rate == null || model.free)) return false;
          if (state.rate === "unpriced" && model.rate != null) return false;
          if (!capabilityMatches(model)) return false;
          return modelMatches(model, channel, query);
        });
        if (state.sort === "rate-asc" || state.sort === "rate-desc") {
          const direction = state.sort === "rate-asc" ? 1 : -1;
          models.sort((a, b) => compareRates(a.rate, b.rate, direction));
        }
        return { ...channel, models, ...stats };
      })
      .filter((channel) => channel.models.length > 0 || (!hasActiveFilters && (channel.catalogMissing || channel.empty === true)));

    const labelOf = (channel) => channel.label || channel.name;
    const byName = (a, b) => compareChannelNames(labelOf(a), labelOf(b), a.id, b.id);
    channels.sort(byName);
    if (state.sort === "name") channels.reverse();
    else if (state.sort === "models") channels.sort((a, b) => b.models.length - a.models.length || byName(a, b));
    else if (state.sort === "rate-asc" || state.sort === "rate-desc") {
      const direction = state.sort === "rate-asc" ? 1 : -1;
      channels.sort((a, b) => compareRates(lowestRateOf(a.models), lowestRateOf(b.models), direction)
        || byName(a, b));
    }
    return channels;
  }

  function readCapability(value) {
    return value === "yes" || value === "no" ? value : "any";
  }

  function readPersistentState() {
    const params = new URLSearchParams(location.hash.replace(/^#/, ""));
    const channel = (params.get("channel") || "*").trim().slice(0, 160) || "*";
    const rate = params.get("rate") || "all";
    const sort = params.get("sort") || "recommended";
    const hidden = params.get("hidden");
    return {
      channel,
      query: (params.get("q") || "").slice(0, 200),
      rate: VALID_RATES.has(rate) ? rate : "all",
      sort: VALID_SORTS.has(sort) ? sort : "recommended",
      showHidden: hidden === "1" || hidden === "true" || hidden === "only",
      hiddenOnly: hidden === "only",
      compact: params.get("density") === "compact",
      capabilities: {
        images: readCapability(params.get("img")),
        reasoning: readCapability(params.get("reason")),
        tools: readCapability(params.get("tools")),
      },
    };
  }

  function persistState() {
    const params = new URLSearchParams();
    if (state.channel !== "*") params.set("channel", state.channel);
    if (state.query) params.set("q", state.query);
    if (state.rate !== "all") params.set("rate", state.rate);
    if (state.sort !== "recommended") params.set("sort", state.sort);
    if (state.hiddenOnly) params.set("hidden", "only");
    else if (state.showHidden) params.set("hidden", "1");
    if (state.compact) params.set("density", "compact");
    if (state.capabilities.images !== "any") params.set("img", state.capabilities.images);
    if (state.capabilities.reasoning !== "any") params.set("reason", state.capabilities.reasoning);
    if (state.capabilities.tools !== "any") params.set("tools", state.capabilities.tools);
    const hash = params.toString();
    if (location.hash.replace(/^#/, "") === hash) return;
    try {
      const url = new URL(location.href);
      url.hash = hash;
      history.replaceState(null, "", url.href);
    } catch {
      location.hash = hash;
    }
  }

  function schedulePersist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistState, 180);
  }

  function applyPersistentState() {
    Object.assign(state, readPersistentState());
    applyDensity();
    syncControls();
  }

  function validateChannel() {
    if (state.channel === "*") return;
    if (!state.data?.channels?.some((channel) => channel.id === state.channel)) {
      state.channel = "*";
      persistState();
    }
  }

  function applyDensity() {
    document.documentElement.dataset.density = state.compact ? "compact" : "comfortable";
    const button = $("densityToggle");
    button.setAttribute("aria-pressed", String(state.compact));
    button.textContent = state.compact ? "舒适密度" : "紧凑密度";
    button.title = state.compact ? "切换到舒适密度" : "切换到紧凑密度";
  }

  function syncCapabilityControls() {
    $("capImages").value = state.capabilities.images;
    $("capReasoning").value = state.capabilities.reasoning;
    $("capTools").value = state.capabilities.tools;
    const labels = { images: "图像", reasoning: "推理", tools: "工具" };
    const active = Object.entries(state.capabilities)
      .filter(([, value]) => value !== "any")
      .map(([key, value]) => `${labels[key]}${value === "yes" ? "支持" : "未声明"}`);
    $("capabilitySummary").textContent = active.length ? (active.length > 2 ? `${active.length} 项` : active.join(" · ")) : "全部";
    $("capabilityFilter").classList.toggle("active", active.length > 0);
  }

  function syncHiddenControls() {
    const active = state.hiddenOnly || state.showHidden;
    const label = state.hiddenOnly
      ? "退出隐藏视图"
      : state.showHidden ? "隐藏已隐藏项" : "显示已隐藏";
    const icon = $("hiddenToggle").querySelector("svg");
    const text = $("hiddenToggle").querySelector("span");
    if (text) text.textContent = label;
    else $("hiddenToggle").textContent = label;
    if (icon && state.hiddenOnly) icon.style.display = "none";
    else if (icon) icon.style.display = "";
    $("hiddenToggle").classList.toggle("active", active);
    $("hiddenToggle").setAttribute("aria-pressed", String(active));
    $("hiddenShortcut").classList.toggle("active", state.hiddenOnly);
    $("hiddenShortcut").setAttribute("aria-pressed", String(state.hiddenOnly));
  }

  function syncControls() {
    $("searchInput").value = state.query;
    $("rateFilter").value = state.rate;
    $("sortBy").value = state.sort;
    $("channelSearch").value = state.channelQuery;
    syncHiddenControls();
    syncCapabilityControls();
    applyDensity();
  }

  function scheduleRender(...parts) {
    parts.forEach((part) => renderParts.add(part));
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      const pending = [...renderParts];
      renderParts.clear();
      if (pending.includes("all")) {
        renderAll();
        return;
      }
      if (pending.includes("changes")) renderChanges();
      if (pending.includes("metrics")) renderMetrics();
      if (pending.includes("channels")) renderChannels();
      if (pending.includes("header")) renderHeader();
      if (pending.includes("notice")) renderNotice();
      if (pending.includes("results")) renderResults();
    });
  }

  function scheduleSearchRender() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = 0;
      pendingSearchAnnouncement = true;
      scheduleRender("results");
    }, SEARCH_DEBOUNCE_MS);
  }

  function renderMetrics() {
    const meta = state.data?.meta || {};
    $("metricChannels").textContent = meta.channelCount || 0;
    $("metricModels").textContent = meta.modelCount || 0;
    $("metricFree").textContent = meta.freeCount || 0;
    $("metricPools").textContent = meta.poolCount || 0;
    $("channelCount").textContent = meta.channelCount || 0;
    $("hiddenSidebarMeta").textContent = `${meta.hiddenCount || 0} 个`;
  }

  function renderChannels() {
    const channels = state.data?.channels || [];
    const totalModels = channels.reduce((sum, channel) => sum + channelStats(channel).totalModels, 0);
    const totalFree = channels.reduce((sum, channel) => sum + channelStats(channel).totalFree, 0);
    const query = state.channelQuery.trim().toLowerCase();
    const byName = (a, b) => compareChannelNames(a.label || a.name, b.label || b.name, a.id, b.id);
    const ordered = [...channels].sort(byName);
    const visible = ordered.filter((channel) => !query || [channel.id, channel.name, channel.label]
      .some((value) => String(value || "").toLowerCase().includes(query)));
    $("allChannelMeta").textContent = `${totalModels} 模型 · ${totalFree} 免费`;
    $("allChannelTotal").textContent = channels.length;
    $("channelCount").textContent = query ? `${visible.length}/${channels.length}` : channels.length;
    $("channelNav").querySelector('[data-channel="*"]').classList.toggle("active", state.channel === "*");
    $("channelNav").querySelector('[data-channel="*"]').setAttribute("aria-pressed", String(state.channel === "*"));
    const focusedChannel = document.activeElement?.closest?.("#channelList [data-channel]");
    const focusedChannelId = focusedChannel?.dataset.channel || "";
    $("channelList").innerHTML = visible.length ? visible.map((channel) => {
      const { totalFree: free, totalHidden: hidden } = channelStats(channel);
      return `<button class="channel-item${state.channel === channel.id ? " active" : ""}${channel.added === false ? " is-idle" : ""}" type="button" data-channel="${esc(channel.id)}" aria-pressed="${state.channel === channel.id}" title="${esc(channel.label || channel.name)}${channel.added === false ? "（尚未添加到 Magpie）" : ""}">
        ${channelAvatar(channel)}
        <span class="channel-meta"><strong>${esc(channel.label || channel.name)}</strong><small>${channel.models.length} 模型${free ? ` · ${free} 免费` : ""}${hidden ? ` · ${hidden} 隐藏` : ""}${channel.added === false ? " · 未添加" : ""}</small></span>
        <span class="channel-total">${channel.models.length}</span>
      </button>`;
    }).join("") : '<div class="channel-filter-empty" id="channelFilterEmpty" role="status">没有匹配的渠道</div>';
    if (focusedChannelId) focusChannelButton(focusedChannelId);
    if (pendingChannelAnnouncement) {
      pendingChannelAnnouncement = false;
      announce(visible.length ? `找到 ${visible.length} 个渠道。` : "没有匹配的渠道。");
    }
  }

  function renderHeader() {
    const selected = state.data?.channels.find((channel) => channel.id === state.channel);
    const hiddenCount = state.data?.meta?.hiddenCount || 0;
    $("viewTitle").textContent = state.hiddenOnly ? "已隐藏模型" : selected ? (selected.label || selected.name) : "全部渠道";
    $("viewSubtitle").textContent = state.hiddenOnly
      ? hiddenCount ? `${hiddenCount} 个隐藏模型，可在此查看或恢复` : "当前没有隐藏模型"
      : selected
        ? `${selected.models.length} 个模型 · ${selected.accountCount || 0} 个账号${selected.credit ? ` · ${selected.credit}` : ""}`
        : "Magpie 各渠道支持的模型列表、费率与路由组归属";
    syncHiddenControls();
    applyDensity();
  }

  function renderRefreshState() {
    $("sidebarRefresh").disabled = state.loading;
    $("refreshBtn").setAttribute("aria-busy", String(state.loading));
    $("sidebarRefresh").setAttribute("aria-busy", String(state.loading));
    $("refreshBtn").innerHTML = state.loading
      ? '<svg class="is-spinning" aria-hidden="true"><use href="#i-refresh"/></svg><span>刷新中…</span>'
      : '<svg aria-hidden="true"><use href="#i-refresh"/></svg><span>刷新数据</span>';
  }

  function renderNotice() {
    const meta = state.data?.meta || {};
    const messages = [];
    if (state.offline) messages.push("当前处于离线状态；已有数据仍可查看，恢复网络后可刷新。");
    if (state.refreshError) messages.push(`刷新失败，继续显示上次数据：${state.refreshError}`);
    if (state.data?.error) messages.push(`Magpie 数据源暂不可用：${meta.staleReason || "未知错误"}`);
    else if (meta.stale) messages.push(`当前为缓存数据：${meta.staleReason || "Magpie 配置读取失败"}`);
    if (meta.partial) messages.push(`部分渠道的模型清单未缓存：${meta.partialReason || "请稍后刷新"}`);
    if (meta.modelsPending && !meta.partial) messages.push("Magpie 正在预热模型目录，列表可能尚未完整。");
    if (meta.note && !meta.partial) messages.push(meta.note);
    if (meta.checkinOnlyNote) messages.push(meta.checkinOnlyNote);
    const canRetry = state.offline || Boolean(state.refreshError) || Boolean(state.data?.error) || Boolean(meta.stale);
    const notice = $("notice");
    notice.hidden = messages.length === 0;
    notice.innerHTML = messages.map((message) => `<span>${esc(message)}</span>`).join("")
      + (canRetry ? '<button class="button ghost notice-retry" type="button" data-action="reload">重试</button>' : "");
    const healthy = !state.offline && !state.refreshError && !state.data?.error && !meta.stale;
    const gatewayOffline = meta.gateway === "config";
    $("sourcePill").dataset.state = healthy && !gatewayOffline ? (meta.partial ? "warn" : "ok") : "warn";
    $("sourceText").textContent = state.offline
      ? "离线 · 显示已有数据"
      : state.loading && !state.data
        ? "正在连接 Magpie"
        : state.data?.error
          ? "Magpie 未连接"
        : meta.stale
          ? "Magpie 缓存数据"
          : state.refreshError
            ? "刷新失败 · 显示已有数据"
            : gatewayOffline
              ? "Magpie 网关未读取 · 使用本地配置"
              : meta.partial
                ? "Magpie 已连接 · 部分渠道未缓存"
                : "Magpie 已连接";
    const syncAt = state.lastSyncAt || (!meta.stale && !state.data?.error ? meta.checkedAt : "");
    $("syncText").textContent = state.loading && state.data
      ? "正在同步，继续显示已有数据…"
      : syncAt
        ? `上次同步 ${formatSyncTime(syncAt)}`
        : state.lastAttemptAt
          ? `最近检查 ${formatSyncTime(state.lastAttemptAt)}`
          : "等待首次同步";
    $("syncText").title = syncAt ? `上次成功同步：${formatSyncTime(syncAt, true)}` : "尚无成功同步记录";
  }

  function renderPoolChips(model, channel) {
    const pools = model.routePools || [];
    if (!pools.length) return '<span class="direct-route">直连</span>';
    return `<span class="pool-chips">${pools.map((pool) => `<button class="pool-chip" type="button" data-pool="${esc(pool.name)}" data-channel="${esc(channel.id)}" data-model="${esc(model.model)}" aria-haspopup="dialog" title="查看路由组 ${esc(pool.name)}">${esc(pool.name)}</button>`).join("")}</span>`;
  }

  function exposureHint(model) {
    if (model.note === "渠道未添加") return "该渠道尚未添加到 Magpie，目录与费率仅作参考。";
    if (model.note === "网关未提供") return "Magpie 网关当前未把此模型提供给 Agent：可能未勾选、账号未登录、模型被隐藏，或该模型不支持对话调用。";
    return model.noteTip || model.note || "Magpie 网关当前未暴露此模型。";
  }

  function renderModel(model, channel) {
    const key = `${channel.id}/${model.model}`;
    const pending = state.pending.has(key);
    const hiddenAvailable = state.data?.meta?.hiddenAvailable !== false;
    return `<tr class="${model.hidden ? "is-hidden" : ""}">
      <td class="model-cell">
        <div class="model-name"><span>${esc(model.displayName || model.model)}</span>${model.badge ? `<em title="${esc(model.badge === "未暴露" ? exposureHint(model) : model.note || model.badge)}">${esc(model.badge)}</em>` : ""}</div>
        <div class="model-id-line"><small class="model-id" title="Magpie 模型 ID">${esc(model.model)}</small><button class="copy-id" type="button" data-action="copy" data-copy="${esc(model.model)}" aria-label="复制模型 ID ${esc(model.model)}">复制</button></div>
        ${model.note ? `<small class="model-note" title="${esc(model.noteTip || model.note)}">${esc(model.note)}</small>` : ""}
      </td>
      <td><span class="rate-pill ${model.free ? "free" : model.rate == null ? "unknown" : ""}">${formatRate(model)}</span></td>
      <td class="route-cell">${renderPoolChips(model, channel)}</td>
      <td class="context-cell">${model.hasContext ? `<span>${formatCount(model.contextWindow)}</span><small>输出 ${formatCount(model.maxTokens)}</small>` : '<span class="muted">—</span>'}</td>
      <td>${capabilityIcons(model)}</td>
      <td class="action-cell"><button class="row-action ${model.hidden ? "restore" : ""}" type="button" data-action="hide" data-channel="${esc(channel.id)}" data-model="${esc(model.model)}" data-hidden="${model.hidden ? "true" : "false"}" ${pending || !hiddenAvailable ? "disabled" : ""} title="${hiddenAvailable ? (model.hidden ? "恢复此模型的显示" : "在本页隐藏此模型") : "隐藏功能不可用"}">${pending ? "…" : `<svg aria-hidden="true"><use href="#i-${model.hidden ? "refresh" : "hide"}"/></svg>${model.hidden ? "恢复" : "隐藏"}`}</button></td>
    </tr>`;
  }

  function renderChannel(channel) {
    const total = channel.totalModels ?? channel.models.length;
    const free = channel.models.filter((model) => model.free).length;
    const hidden = channel.totalHidden ?? channel.models.filter((model) => model.hidden).length;
    const countLabel = channel.models.length === total ? `${total} 模型` : `${channel.models.length} / ${total} 模型`;
    const label = esc(channel.label || channel.name);
    if (channel.catalogMissing && !channel.models.length) {
      return `<article class="channel-card">
      <header class="channel-card-head">
        <div class="channel-title">${channelAvatar(channel)}<div><h2>${label}</h2><p>目录未缓存${channel.signedIn ? " · 已登录" : ""}</p></div></div>
        <div class="channel-tags"><span class="warn">无模型清单</span></div>
      </header>
      <div class="table-wrap" role="region" aria-label="${label}模型表格，可横向滚动" tabindex="0"><table><caption class="sr-only">${label}模型目录</caption><tbody><tr><td colspan="6" class="catalog-empty">${esc(channel.catalogNote || "该渠道的模型清单未在本地 Magpie 配置中缓存。")}</td></tr></tbody></table></div>
    </article>`;
    }
    if (channel.empty === true && !channel.models.length) {
      return `<article class="channel-card">
      <header class="channel-card-head">
        <div class="channel-title">${channelAvatar(channel)}<div><h2>${label}</h2><p>0 模型${channel.accountCount ? ` · ${channel.accountCount} 账号` : ""}</p></div></div>
        <div class="channel-tags"><span>目录为空</span></div>
      </header>
      <div class="table-wrap" role="region" aria-label="${label}模型表格，可横向滚动" tabindex="0"><table><caption class="sr-only">${label}模型目录</caption><tbody><tr><td colspan="6" class="catalog-empty">${esc(channel.emptyNote || "该渠道已添加，但 Magpie 当前没有返回可显示的模型。")}</td></tr></tbody></table></div>
    </article>`;
    }
    const rows = channel.models;
    return `<article class="channel-card">
      <header class="channel-card-head">
        <div class="channel-title">${channelAvatar(channel)}<div><h2>${label}</h2><p>${countLabel} · ${free} 免费${hidden ? ` · ${hidden} 隐藏` : ""}${channel.accountCount ? ` · ${channel.accountCount} 账号` : ""}</p></div></div>
        <div class="channel-tags">${channel.added === false ? `<span class="warn" title="此渠道尚未添加到 Magpie，模型暂不可用">未添加</span>` : channel.signedIn === false ? `<span class="warn" title="此渠道在 Magpie 中未登录，模型暂不可用">未登录</span>` : ""}${channel.credit ? `<span>${esc(channel.credit)}</span>` : ""}${channel.unit ? `<span>${esc(channel.unit)}</span>` : ""}${channel.stale ? `<span class="warn">缓存</span>` : ""}</div>
      </header>
      <p class="table-scroll-hint" aria-hidden="true">← 左右滑动查看完整表格 →</p>
      <div class="table-wrap" role="region" aria-label="${label}模型表格，可横向滚动" tabindex="0">
        <table>
          <caption class="sr-only">${label}模型费率与能力</caption>
          <thead><tr><th scope="col">模型</th><th scope="col">费率</th><th scope="col">路由组</th><th scope="col">上下文 / 输出</th><th scope="col">能力</th><th scope="col" class="action-cell">操作</th></tr></thead>
          <tbody>${rows.map((model) => renderModel(model, channel)).join("")}</tbody>
        </table>
      </div>
    </article>`;
  }

  function renderSkeleton() {
    $("results").setAttribute("aria-busy", "true");
    $("results").innerHTML = Array.from({ length: 3 }, (_, index) => `<article class="skeleton-card" aria-hidden="true">
      <div class="skeleton-head"><span class="skeleton-avatar"></span><span class="skeleton-line short"></span></div>
      ${Array.from({ length: index === 0 ? 5 : 3 }, () => '<div class="skeleton-row"><span class="skeleton-line"></span><span class="skeleton-line tiny"></span><span class="skeleton-line tiny"></span></div>').join("")}
    </article>`).join("");
    $("footerStats").textContent = "正在加载模型目录…";
  }

  function renderErrorState(message) {
    $("results").setAttribute("aria-busy", "false");
    $("results").innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>${state.offline ? "当前处于离线状态" : "费率数据加载失败"}</h2><p>${esc(message || "请检查本地费率服务后重试。")}</p><button class="button primary" type="button" data-action="reload">重试</button></div>`;
    $("footerStats").textContent = "数据尚未加载";
  }

  function renderResults() {
    const results = $("results");
    results.setAttribute("aria-busy", String(state.loading));
    if (!state.data) {
      if (state.loading) renderSkeleton();
      else renderErrorState(state.refreshError);
      return;
    }
    if (state.data.error && !state.data.channels?.length) {
      renderErrorState(state.data.meta?.staleReason || state.refreshError || "Magpie 数据源暂不可用。");
      return;
    }
    const channels = filteredChannels();
    const visibleModels = channels.reduce((sum, channel) => sum + channel.models.length, 0);
    const hiddenCount = state.data.meta?.hiddenCount || 0;
    const totalModels = state.hiddenOnly ? hiddenCount : state.data.meta?.modelCount || 0;
    if (state.hiddenOnly && !hiddenCount) {
      results.innerHTML = '<div class="empty-state"><div class="empty-mark">◌</div><h2>暂无隐藏模型</h2><p>所有模型当前均可见，可返回全部模型继续查看。</p><button class="button ghost" type="button" data-action="reset">返回全部模型</button></div>';
    } else if (!state.data.channels?.length) {
      const emptyNote = state.data.meta?.emptyNote || state.data.meta?.note || "Magpie 配置中还没有渠道，请先添加渠道并完成登录。";
      results.innerHTML = `<div class="empty-state"><div class="empty-mark">▦</div><h2>暂无可用渠道</h2><p>${esc(emptyNote)}</p><button class="button ghost" type="button" data-action="reload">刷新数据</button></div>`;
    } else if (!channels.length) {
      results.innerHTML = '<div class="empty-state"><div class="empty-mark">⌕</div><h2>没有匹配的模型</h2><p>试试其他关键词，或切换费率 / 能力 / 隐藏筛选。</p><button class="button ghost" type="button" data-action="reset">清除筛选</button></div>';
    } else {
      results.innerHTML = channels.map(renderChannel).join("");
    }
    $("footerStats").textContent = state.hiddenOnly
      ? `显示 ${visibleModels} / ${totalModels} 隐藏模型 · ${channels.length} 个渠道`
      : `显示 ${visibleModels} / ${totalModels} 模型 · ${channels.length} 个渠道`;
    if (pendingSearchAnnouncement) {
      pendingSearchAnnouncement = false;
      announce(visibleModels ? `找到 ${visibleModels} 个模型。` : "没有匹配的模型。");
    }
  }

  function changeKey(kind, rows) {
    return `${kind}:${JSON.stringify(rows || [])}`;
  }

  function renderChangePanel(kind, changes) {
    const rows = changes?.[kind] || [];
    const count = kind === "added" ? changes?.addedCount : changes?.removedCount;
    const channelCount = kind === "added" ? changes?.addedChannels : changes?.removedChannels;
    const ready = changes?.baselineReady === true;
    const panel = $(`${kind}Panel`);
    panel.classList.toggle("is-empty", rows.length === 0);
    const summary = $(`${kind}Summary`);
    const list = $(`${kind}List`);
    const search = $(`${kind}Search`);
    const dismiss = panel.querySelector("[data-action='dismiss-changes']");
    const dismissed = rows.length > 0 && state.dismissedChanges.has(changeKey(kind, rows));
    const expanded = state.expandedChanges.has(kind);
    const query = state.changeQueries[kind].trim().toLowerCase();
    const viewClosures = state.changeViewClosures[kind];
    const viewKey = query ? `search:${query}` : expanded ? "all" : "";
    if (state.changeViewKeys[kind] !== viewKey) {
      viewClosures.clear();
      state.changeViewKeys[kind] = viewKey;
    }
    const filtered = query
      ? rows.map((row) => ({
          ...row,
          models: row.models.filter((model) => [model.id, row.channelId, row.channelName]
            .some((value) => String(value || "").toLowerCase().includes(query))),
        })).filter((row) => row.models.length)
      : rows;
    const previewRows = expanded || query ? filtered : filtered.slice(0, 3);
    panel.hidden = dismissed;
    dismiss.hidden = rows.length === 0;
    search.hidden = rows.length === 0;
    search.value = state.changeQueries[kind];
    if (!rows.length) {
      const waiting = state.data?.meta?.gateway && state.data.meta.gateway !== "magpie";
      summary.textContent = ready ? (kind === "added" ? "暂无新增模型" : "暂无下架模型") : "正在建立模型目录基线…";
      list.innerHTML = `<div class="change-empty">${waiting ? "等待 Magpie 网关恢复后开始检测。" : ready ? (kind === "added" ? "模型目录与上次检测一致。" : "当前没有检测到渠道下架模型。") : "首次检测完成后会在这里显示变化。"}</div>`;
      return;
    }
    summary.textContent = query
      ? `匹配 ${filtered.reduce((sum, row) => sum + row.models.length, 0)} 个模型 · ${filtered.length} 个渠道`
      : `共 ${count ?? rows.reduce((sum, row) => sum + row.models.length, 0)} 个模型 · ${channelCount ?? rows.length} 个渠道`;
    list.innerHTML = filtered.length ? `<div class="change-channel-list">${previewRows.map((row, index) => {
      const modelKey = `${kind}:${row.channelId}:all`;
      const expandedModels = state.expandedChangeModels.has(modelKey);
      const visibleModels = expandedModels ? row.models : row.models.slice(0, query ? CHANGE_SEARCH_ROWS : CHANGE_PREVIEW_ROWS);
      const remaining = row.models.length - visibleModels.length;
      const open = Boolean(query) || expanded
        ? !viewClosures.has(row.channelId)
        : !state.closedChangeChannels.has(`${kind}:${row.channelId}`);
      return `<details class="change-channel" data-change-channel="${esc(row.channelId)}" ${open ? "open" : ""}>
        <summary>
          <span class="change-channel-name">${channelAvatar({ id: row.channelId, label: row.channelName }, "small")}<span>${esc(row.channelName || row.channelId)}</span></span>
          <span class="change-count">${row.models.length} 个模型</span>
        </summary>
        <div class="change-models">${visibleModels.map((model) => `<code class="model-pill" title="${esc(model.id)}">${esc(model.id)}</code>`).join("")}</div>
        ${expandedModels || remaining > 0 ? `<button class="change-more" type="button" data-action="toggle-change-models" data-kind="${kind}" data-channel="${esc(row.channelId)}">${expandedModels ? "收起模型" : `展开其余 ${remaining} 个`}</button>` : ""}
      </details>`;
    }).join("")}</div>${!expanded && !query && filtered.length > previewRows.length ? `<button class="change-more" type="button" data-action="toggle-changes" data-kind="${kind}">展开全部 ${filtered.length - previewRows.length} 个渠道</button>` : ""}${expanded && !query ? `<button class="change-more" type="button" data-action="toggle-changes" data-kind="${kind}">收起渠道列表</button>` : ""}` : '<div class="change-empty">没有匹配的模型或渠道。</div>';
  }

  function renderChanges() {
    if (!state.data) {
      $("changeFeed").hidden = true;
      return;
    }
    const changes = state.data.changes || {};
    renderChangePanel("added", changes);
    renderChangePanel("removed", changes);
    $("changeFeed").hidden = $("addedPanel").hidden && $("removedPanel").hidden;
  }

  function renderAll() {
    if (renderFrame) cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    renderParts.clear();
    renderChanges();
    renderMetrics();
    renderChannels();
    renderHeader();
    renderNotice();
    renderResults();
    renderRefreshState();
    refreshPoolReturnFocus();
  }

  function renderModelState() {
    renderMetrics();
    renderChannels();
    renderHeader();
    renderResults();
  }

  function modelActionFocusIndex(trigger) {
    if (!(trigger instanceof Element) || !$("results").contains(trigger)) return -1;
    return [...$("results").querySelectorAll('[data-action="hide"]')].indexOf(trigger);
  }

  function restoreModelActionFocus(channelId, modelId, preferredIndex) {
    if (preferredIndex < 0 || document.activeElement !== document.body) return;
    const actions = [...$("results").querySelectorAll('[data-action="hide"]:not([disabled])')];
    const exact = actions.find((button) => button.dataset.channel === channelId && button.dataset.model === modelId);
    const fallback = actions[Math.min(Math.max(preferredIndex, 0), actions.length - 1)];
    (exact || fallback || $("searchInput")).focus({ preventScroll: true });
  }

  function scheduleRetry() {
    if (retryTimer) return;
    const delay = Math.min(1000 * (2 ** retryCount), 8000);
    retryCount += 1;
    $("results").innerHTML = `<div class="empty-state"><div class="empty-mark">⟳</div><h2>正在连接费率服务</h2><p>本地服务正在启动，${Math.ceil(delay / 1000)} 秒后进行第 ${retryCount} 次重试…</p><button class="button ghost" type="button" data-action="reload">立即重试</button></div>`;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void loadData(true);
    }, delay);
  }

  async function loadData(silent = false) {
    if (state.loading) return;
    state.loading = true;
    state.lastAttemptAt = new Date().toISOString();
    renderRefreshState();
    renderNotice();
    if (!state.data) renderSkeleton();
    try {
      const payload = await api("api/data");
      state.lastAttemptAt = new Date().toISOString();
      state.refreshError = "";
      state.data = reapplyOptimisticHidden(payload);
      if (!payload?.error && !payload?.meta?.stale) {
        state.lastSyncAt = payload?.meta?.checkedAt || state.lastAttemptAt;
      }
      retryCount = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      validateChannel();
      renderAll();
      const stale = Boolean(payload?.error || payload?.meta?.stale);
      if (!silent) toast(stale ? "已获取缓存数据，请稍后重试" : "数据已刷新", stale ? "warn" : "ok");
      announce(stale ? "费率服务暂未返回新数据，当前继续显示可用数据。" : "费率数据已更新。");
    } catch (error) {
      state.refreshError = error.message;
      if (!state.data) {
        if (retryCount < MAX_RETRIES) scheduleRetry();
        else renderErrorState(error.message);
      } else {
        renderNotice();
      }
      if (!silent) toast(`刷新失败：${error.message}`, "error");
      announce(`刷新失败：${error.message}`);
    } finally {
      state.loading = false;
      renderRefreshState();
      renderNotice();
      $("results").setAttribute("aria-busy", "false");
    }
  }

  function findModel(channelId, modelId) {
    const channel = state.data?.channels?.find((item) => item.id === channelId);
    const model = channel?.models?.find((item) => item.model === modelId);
    return channel && model ? { channel, model } : null;
  }

  function sameHiddenEntry(entry, fullId) {
    if (typeof entry !== "string" || typeof fullId !== "string") return false;
    const entryCut = entry.indexOf("/");
    const fullCut = fullId.indexOf("/");
    if (entryCut < 0 || fullCut < 0) return false;
    return entry.slice(0, entryCut).toLowerCase() === fullId.slice(0, fullCut).toLowerCase()
      && entry.slice(entryCut + 1) === fullId.slice(fullCut + 1);
  }

  function providerCaseVariant(provider) {
    if (/[a-z]/.test(provider)) return provider.replace(/[a-z]/, (char) => char.toUpperCase());
    if (/[A-Z]/.test(provider)) return provider.replace(/[A-Z]/, (char) => char.toLowerCase());
    return "";
  }

  function safeFullId(data, channel, model, excluded = "", bareModelIds = null) {
    const ids = bareModelIds || new Set((data.channels || []).flatMap((entry) => entry.models.map((item) => item.model)));
    const providers = [channel.id, channel.id.toLowerCase(), channel.id.toUpperCase(), providerCaseVariant(channel.id)];
    for (const provider of providers) {
      if (!provider) continue;
      const candidate = `${provider}/${model.model}`;
      if (candidate === excluded || ids.has(candidate)) continue;
      return candidate;
    }
    return "";
  }

  function preservedFullId(data, channel, model, bareEntry, bareModelIds = null) {
    return safeFullId(data, channel, model, bareEntry, bareModelIds);
  }

  function withHidden(data, channelId, modelId, hidden) {
    if (!data) return data;
    const channelKey = String(channelId).toLowerCase();
    const targetChannel = (data.channels || []).find((channel) => String(channel.id).toLowerCase() === channelKey);
    const targetModel = targetChannel?.models?.find((model) => model.model === modelId);
    if (!targetChannel || !targetModel) return data;

    const canonicalFullId = `${targetChannel.id}/${targetModel.model}`;
    const models = new Set(data.hiddenModels || []);
    const removedFullEntries = [...models].filter((entry) => sameHiddenEntry(entry, canonicalFullId));
    const legacyBareEntries = [...models].filter((entry) => entry === targetModel.model);
    const bareModelIds = new Set((data.channels || []).flatMap((channel) => channel.models.map((model) => model.model)));

    if (hidden) {
      const fullId = safeFullId(data, targetChannel, targetModel, "", bareModelIds);
      if (!fullId) return data;
      for (const entry of removedFullEntries) {
        if (!bareModelIds.has(entry)) models.delete(entry);
      }
      models.add(fullId);
    } else {
      for (const entry of removedFullEntries) {
        for (const channel of data.channels || []) {
          for (const model of channel.models || []) {
            if (model.model !== entry) continue;
            if (String(channel.id).toLowerCase() === channelKey && model.model === entry) continue;
            const migrated = safeFullId(data, channel, model, "", bareModelIds);
            if (!migrated) return data;
            models.add(migrated);
          }
        }
      }
      if (legacyBareEntries.length) {
        for (const channel of data.channels || []) {
          if (String(channel.id).toLowerCase() === channelKey) continue;
          for (const model of channel.models || []) {
            if (model.model === targetModel.model) {
              const migrated = safeFullId(data, channel, model, "", bareModelIds);
              if (!migrated) return data;
              models.add(migrated);
            }
          }
        }
        for (const entry of legacyBareEntries) {
          const cut = entry.indexOf("/");
          if (cut < 0) {
            models.delete(entry);
            continue;
          }
          const provider = entry.slice(0, cut);
          const bareModelId = entry.slice(cut + 1);
          const channel = (data.channels || []).find((item) => String(item.id).toLowerCase() === provider.toLowerCase());
          const model = channel?.models?.find((item) => item.model === bareModelId);
          if (!channel || !model) {
            models.delete(entry);
            continue;
          }
          if (String(channel.id).toLowerCase() === channelKey && model.model === targetModel.model) {
            models.delete(entry);
            continue;
          }
          const preserved = preservedFullId(data, channel, model, entry, bareModelIds);
          if (!preserved) return data;
          models.add(preserved);
          models.delete(entry);
        }
      }
      for (const entry of removedFullEntries) models.delete(entry);
    }

    const hiddenModels = [...models].sort((a, b) => a.localeCompare(b));
    const channels = (data.channels || []).map((channel) => String(channel.id).toLowerCase() !== channelKey ? channel : {
      ...channel,
      models: channel.models.map((model) => model.model === modelId ? { ...model, hidden } : model),
    });
    const hiddenCount = channels.reduce((sum, channel) => sum + channel.models.filter((model) => model.hidden).length, 0);
    return { ...data, channels, hiddenModels, meta: { ...(data.meta || {}), hiddenCount } };
  }

  function applyHiddenLocally(channelId, modelId, hidden) {
    state.data = withHidden(state.data, channelId, modelId, hidden);
  }

  function reapplyOptimisticHidden(data) {
    return [...state.hiddenOps.values()].reduce((current, operation) => (
      withHidden(current, operation.channel, operation.model, operation.hidden)
    ), data);
  }

  function setModelHidden(channel, model, hidden, trigger = null) {
    const key = `${channel}/${model}`;
    if (state.pending.has(key)) return;
    const current = findModel(channel, model);
    const previousHidden = Boolean(current?.model.hidden);
    if (current && previousHidden === hidden) return;
    const focusIndex = modelActionFocusIndex(trigger);
    state.pending.add(key);
    state.hiddenOps.set(key, { channel, model, hidden });
    applyHiddenLocally(channel, model, hidden);
    renderModelState();
    restoreModelActionFocus(channel, model, focusIndex);
    toast(hidden ? `正在隐藏 ${model}…` : `正在恢复 ${model}…`);
    announce(hidden ? `已隐藏 ${model}，正在保存。` : `已恢复 ${model}，正在保存。`);

    const run = async () => {
      try {
        const payload = await api("api/models/hide", {
          method: "POST",
          body: JSON.stringify({ channel, model, hidden }),
        });
        state.hiddenOps.delete(key);
        state.pending.delete(key);
        state.data = reapplyOptimisticHidden(payload);
        state.refreshError = "";
        if (payload?.meta?.checkedAt && !payload?.meta?.stale) state.lastSyncAt = payload.meta.checkedAt;
        renderModelState();
        renderNotice();
        restoreModelActionFocus(channel, model, focusIndex);
        toast(hidden ? `已隐藏 ${model}` : `已恢复 ${model}`, "ok", {
          label: "撤销",
          onClick: () => setModelHidden(channel, model, !hidden),
        });
        announce(hidden ? `已隐藏 ${model}。` : `已恢复 ${model}。`);
      } catch (error) {
        state.hiddenOps.delete(key);
        state.pending.delete(key);
        applyHiddenLocally(channel, model, previousHidden);
        renderModelState();
        restoreModelActionFocus(channel, model, focusIndex);
        toast(`操作失败，已回滚：${error.message}`, "error");
        announce(`操作失败，已回滚：${error.message}`);
      }
    };
    hiddenQueue = hiddenQueue.then(run, run);
  }

  async function copyText(value) {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.setAttribute("aria-hidden", "true");
      area.tabIndex = -1;
      area.style.position = "fixed";
      area.style.top = "-9999px";
      area.style.opacity = "0";
      document.body.appendChild(area);
      try {
        area.select();
        area.setSelectionRange(0, value.length);
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      } finally {
        area.remove();
      }
    }
    if (copied) {
      toast("已复制到剪贴板");
      announce("内容已复制到剪贴板。");
    } else {
      toast("复制失败，请手动选择内容", "error");
      announce("复制失败，请手动选择内容。");
    }
  }

  function poolReturnFocusRef(trigger) {
    if (!trigger?.classList?.contains("pool-chip")) return null;
    return {
      pool: trigger.dataset?.pool || "",
      channel: trigger.dataset?.channel || "",
      model: trigger.dataset?.model || "",
    };
  }

  function resolvePoolTrigger(candidates, ref) {
    if (!ref) return null;
    return candidates.find((button) => button.dataset.pool === ref.pool
      && button.dataset.channel === ref.channel
      && button.dataset.model === ref.model)
      || candidates.find((button) => button.dataset.pool === ref.pool)
      || null;
  }

  function refreshPoolReturnFocus() {
    if ($("poolModal").hidden || !state.poolReturnFocus || state.poolReturnFocus.isConnected) return;
    const candidates = [...$("results").querySelectorAll(".pool-chip")];
    state.poolReturnFocus = resolvePoolTrigger(candidates, state.poolReturnFocusRef) || state.poolReturnFocus;
  }

  function focusableInModal() {
    const modal = $("poolModal");
    return [...modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((element) => !element.hidden && element.getClientRects().length > 0);
  }

  function trapFocus(event) {
    if ($("poolModal").hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closePool();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = focusableInModal();
    if (!focusable.length) {
      event.preventDefault();
      $("poolModal").querySelector(".modal").focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !$("poolModal").contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !$("poolModal").contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  function openPool(name, trigger = document.activeElement) {
    const pool = state.data?.pools?.[name];
    if (!pool) return;
    const label = state.data?.groupLabels?.[name] || name;
    state.poolReturnFocus = trigger || document.activeElement;
    state.poolReturnFocusRef = poolReturnFocusRef(trigger);
    $("poolModalTitle").textContent = label === name ? name : `${label} · ${name}`;
    $("poolModalBody").innerHTML = `<p id="poolModalDesc" class="modal-summary">该路由组包含 ${pool.length} 个配置成员。<code>#</code> 后缀用于区分同模型的不同账号；实际选择顺序以 Magpie 运行时为准。</p>${pool.length ? `<ol class="pool-targets">${pool.map((target) => `<li><code>${esc(target)}</code><button class="copy-target" type="button" data-action="copy" data-copy="${esc(target)}" aria-label="复制路由成员 ${esc(target)}">复制</button></li>`).join("")}</ol>` : '<p class="muted">该路由组暂无配置成员。</p>'}`;
    $("poolModal").hidden = false;
    document.body.classList.add("modal-open");
    const shell = document.querySelector(".app-shell");
    if (shell) shell.inert = true;
    requestAnimationFrame(() => $("closePoolModal").focus());
  }

  function closePool() {
    if ($("poolModal").hidden) return;
    $("poolModal").hidden = true;
    document.body.classList.remove("modal-open");
    const shell = document.querySelector(".app-shell");
    if (shell) shell.inert = false;
    const returnFocus = state.poolReturnFocus;
    const returnFocusRef = state.poolReturnFocusRef;
    state.poolReturnFocus = null;
    state.poolReturnFocusRef = null;
    const candidates = [...$("results").querySelectorAll(".pool-chip")];
    const focusTarget = returnFocus?.isConnected
      ? returnFocus
      : resolvePoolTrigger(candidates, returnFocusRef) || $("searchInput");
    requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
  }

  function handleSkipLinkClick(event) {
    const hash = event.currentTarget?.getAttribute("href");
    const target = hash === "#results" ? $("results") : null;
    if (!target) return;
    event.preventDefault();
    target.focus();
    target.scrollIntoView({ block: "start" });
  }

  function focusChannelButton(channelId) {
    const button = [...$("channelNav").querySelectorAll("[data-channel]")]
      .find((item) => item.dataset.channel === channelId);
    button?.focus();
  }

  function resetFilters() {
    clearTimeout(searchTimer);
    searchTimer = 0;
    pendingSearchAnnouncement = false;
    state.channel = "*";
    state.query = "";
    state.rate = "all";
    state.sort = "recommended";
    state.showHidden = false;
    state.hiddenOnly = false;
    state.capabilities = { images: "any", reasoning: "any", tools: "any" };
    state.channelQuery = "";
    pendingChannelAnnouncement = false;
    syncControls();
    persistState();
    renderAll();
    $("searchInput").focus({ preventScroll: true });
    announce("已清除全部筛选。");
  }

  function clearChannelSearch() {
    state.channelQuery = "";
    $("channelSearch").value = "";
    pendingChannelAnnouncement = true;
    renderChannels();
    $("channelSearch").focus({ preventScroll: true });
  }

  function closeCapabilityFilter() {
    const details = $("capabilityFilter");
    if (!details.open) return;
    details.open = false;
    details.querySelector("summary")?.focus({ preventScroll: true });
  }

  function isEditableTarget(target) {
    return target instanceof Element && (target.matches("input, textarea, select") || target.isContentEditable);
  }

  async function api(pathname, options = {}) {
    const response = await fetch(pathname, {
      ...options,
      headers: {
        accept: "application/json",
        ...(options.body ? { "content-type": "application/json" } : {}),
        "x-magpie-key": window.__PAGE_KEY__ || "",
        ...(options.headers || {}),
      },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    return payload;
  }

  function handleLogoError(event) {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.matches("[data-channel-logo]")) return;
    image.closest(".channel-avatar")?.classList.remove("has-logo");
    image.remove();
  }

  document.addEventListener("error", handleLogoError, true);

  document.querySelector(".skip-link")?.addEventListener("click", handleSkipLinkClick);
  $("channelNav").addEventListener("click", (event) => {
    const button = closest(event.target, "[data-channel]");
    if (!button) return;
    state.channel = button.dataset.channel;
    renderChannels();
    renderHeader();
    renderResults();
    focusChannelButton(state.channel);
    persistState();
    announce(`已切换到${button.querySelector("strong")?.textContent || "全部渠道"}。`);
  });

  $("channelSearch").addEventListener("input", (event) => {
    state.channelQuery = event.target.value;
    pendingChannelAnnouncement = true;
    scheduleRender("channels");
  });

  $("searchInput").addEventListener("input", (event) => {
    state.query = event.target.value;
    scheduleSearchRender();
    schedulePersist();
  });

  $("rateFilter").addEventListener("change", (event) => {
    state.rate = VALID_RATES.has(event.target.value) ? event.target.value : "all";
    scheduleRender("results");
    schedulePersist();
  });

  $("sortBy").addEventListener("change", (event) => {
    state.sort = VALID_SORTS.has(event.target.value) ? event.target.value : "recommended";
    scheduleRender("results");
    schedulePersist();
  });

  for (const [id, key] of [["capImages", "images"], ["capReasoning", "reasoning"], ["capTools", "tools"]]) {
    $(id).addEventListener("change", (event) => {
      state.capabilities[key] = readCapability(event.target.value);
      syncCapabilityControls();
      scheduleRender("results");
      schedulePersist();
    });
  }

  $("capabilityReset").addEventListener("click", () => {
    state.capabilities = { images: "any", reasoning: "any", tools: "any" };
    syncCapabilityControls();
    scheduleRender("results");
    schedulePersist();
    announce("已清除能力筛选。");
  });

  $("hiddenToggle").addEventListener("click", () => {
    const exitingHiddenOnly = state.hiddenOnly;
    if (exitingHiddenOnly) {
      state.hiddenOnly = false;
      state.showHidden = false;
    } else {
      state.showHidden = !state.showHidden;
    }
    renderHeader();
    scheduleRender("results");
    schedulePersist();
    announce(exitingHiddenOnly ? "已退出隐藏模型视图。" : state.showHidden ? "已显示隐藏模型。" : "已隐藏隐藏模型条目。");
  });

  $("densityToggle").addEventListener("click", () => {
    state.compact = !state.compact;
    applyDensity();
    schedulePersist();
    announce(state.compact ? "已切换到紧凑密度。" : "已切换到舒适密度。");
  });

  $("hiddenShortcut").addEventListener("click", () => {
    clearTimeout(searchTimer);
    searchTimer = 0;
    pendingSearchAnnouncement = false;
    state.showHidden = true;
    state.hiddenOnly = true;
    state.channel = "*";
    state.query = "";
    state.rate = "all";
    state.sort = "recommended";
    state.capabilities = { images: "any", reasoning: "any", tools: "any" };
    state.channelQuery = "";
    syncControls();
    persistState();
    renderAll();
    announce("已进入已隐藏模型视图。");
  });

  $("refreshBtn").addEventListener("click", () => loadData());
  $("sidebarRefresh").addEventListener("click", () => loadData());
  $("closePoolModal").addEventListener("click", closePool);
  $("poolModal").addEventListener("click", (event) => {
    if (event.target === $("poolModal")) closePool();
  });

  for (const kind of ["added", "removed"]) {
    $(`${kind}Search`).addEventListener("input", (event) => {
      state.changeQueries[kind] = event.target.value;
      renderChanges();
    });
  }

  document.addEventListener("click", (event) => {
    if (!$("capabilityFilter").contains(event.target)) closeCapabilityFilter();
    const pool = closest(event.target, "[data-pool]");
    if (pool) {
      openPool(pool.dataset.pool, pool);
      return;
    }
    const actionButton = closest(event.target, "[data-action]");
    const changeSummary = closest(event.target, "[data-change-channel] > summary");
    if (changeSummary && !actionButton) {
      const details = changeSummary.parentElement;
      setTimeout(() => {
        if (!details.isConnected) return;
        const kind = details.closest(".change-panel")?.id.replace("Panel", "");
        if (!kind) return;
        const key = `${kind}:${details.dataset.changeChannel}`;
        if (state.changeQueries[kind].trim() || state.expandedChanges.has(kind)) {
          if (details.open) state.changeViewClosures[kind].delete(details.dataset.changeChannel);
          else state.changeViewClosures[kind].add(details.dataset.changeChannel);
        } else if (details.open) state.closedChangeChannels.delete(key);
        else state.closedChangeChannels.add(key);
      }, 0);
      return;
    }
    const action = actionButton?.dataset.action;
    if (action === "copy") {
      void copyText(actionButton.dataset.copy || "");
      return;
    }
    if (action === "hide") {
      setModelHidden(actionButton.dataset.channel, actionButton.dataset.model, actionButton.dataset.hidden !== "true", actionButton);
      return;
    }
    if (action === "toggle-changes") {
      const kind = actionButton.dataset.kind;
      if (state.expandedChanges.has(kind)) state.expandedChanges.delete(kind);
      else state.expandedChanges.add(kind);
      renderChanges();
      $(`${kind}Panel`).querySelector('[data-action="toggle-changes"]')?.focus();
      return;
    }
    if (action === "toggle-change-models") {
      const kind = actionButton.dataset.kind;
      const key = `${kind}:${actionButton.dataset.channel}:all`;
      if (state.expandedChangeModels.has(key)) state.expandedChangeModels.delete(key);
      else state.expandedChangeModels.add(key);
      renderChanges();
      $(`${kind}List`).querySelector(`[data-action="toggle-change-models"][data-channel="${CSS.escape(actionButton.dataset.channel || "")}"]`)?.focus();
      return;
    }
    if (action === "reset") resetFilters();
    if (action === "reload") loadData();
    if (action === "dismiss-changes") {
      const kind = actionButton.dataset.kind;
      const rows = state.data?.changes?.[kind] || [];
      state.dismissedChanges.add(changeKey(kind, rows));
      renderChanges();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (!$("poolModal").hidden) {
      trapFocus(event);
      return;
    }
    if (event.key === "Escape") {
      if (event.target === $("channelSearch") && state.channelQuery) {
        event.preventDefault();
        clearChannelSearch();
        return;
      }
      if ($("capabilityFilter").contains(event.target)) {
        event.preventDefault();
        closeCapabilityFilter();
        return;
      }
    }
    if (event.key === "Escape" && event.target === $("searchInput") && state.query) {
      event.preventDefault();
      state.query = "";
      $("searchInput").value = "";
      scheduleSearchRender();
      schedulePersist();
      return;
    }
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !isEditableTarget(event.target)) {
      event.preventDefault();
      $("searchInput").focus();
    }
  });

  window.addEventListener("hashchange", () => {
    applyPersistentState();
    validateChannel();
    renderAll();
  });

  window.addEventListener("offline", () => {
    state.offline = true;
    renderNotice();
    announce("当前处于离线状态，已有数据仍可查看。");
  });

  window.addEventListener("online", () => {
    state.offline = false;
    renderNotice();
    announce("网络已恢复，正在刷新费率数据。");
    void loadData(true);
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && navigator.onLine !== false) void loadData(true);
  });

  applyTheme();
  if (window.magpie && typeof window.magpie.onTheme === "function") {
    window.magpie.onTheme((theme) => applyTheme(theme));
  }
  applyPersistentState();
  renderChannels();
  renderHeader();
  renderNotice();
  renderSkeleton();
  announce("正在加载模型目录。");
  void loadData(true);
  setInterval(() => {
    if (!document.hidden && navigator.onLine !== false) void loadData(true);
  }, 60000);
})();
