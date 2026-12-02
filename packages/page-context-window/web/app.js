(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const CW_TOKEN =
    document.querySelector('meta[name="cw-token"]')?.getAttribute("content") || "";

  function normLang(raw) {
    const fallback = typeof navigator !== "undefined" ? navigator.language : "";
    const s = String(raw || fallback || "en").trim();
    const low = s.toLowerCase().replace(/_/g, "-");
    if (
      low === "zh-tw" ||
      low === "zh-hk" ||
      low === "zh-mo" ||
      low.startsWith("zh-hant") ||
      low.includes("-tw") ||
      low.includes("-hk") ||
      low.includes("-mo")
    ) {
      return "zh-TW";
    }
    if (low.startsWith("zh")) return "zh";
    if (low.startsWith("ja")) return "ja";
    if (low.startsWith("de")) return "de";
    return "en";
  }

  const qs = new URLSearchParams(location.search);
  let currentLang = normLang(qs.get("lang") || "");

  function t() {
    const dict = typeof window !== "undefined" ? window.CW_I18N : null;
    return (dict && (dict[currentLang] || dict.en)) || {};
  }

  const $ = (id) => document.getElementById(id);

  let currentTab = "all";
  let followActive = true;
  let selectedConvId = "";
  let limitOverride = 0;
  let sortMode = "recent";
  let syncState = "syncing"; // "syncing" | "live" | "offline"
  let syncErrorMsg = "";
  let lastOverviewData = null;

  let stateGen = 0;
  let inFlight = null; // { gen, controller, promise }
  let queuedAfterInFlight = false;
  let pollTimer = null;
  let docVisible = document.visibilityState !== "hidden";
  let hostVisible = true;

  let nextRpcId = 1;
  const pendingRpc = new Map();

  const hudState = {
    supported: null, // boolean | null
    running: null, // boolean | null
    queryFailed: false,
    errorMsg: "",
  };
  let hudTogglePending = false;
  let copyFeedbackState = "idle"; // "idle" | "copied" | "fallback"
  let copyTimer = null;

  function isVisible() {
    return docVisible && hostVisible;
  }

  function decodeBase64Utf8(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function applyMagpieHostState(data) {
    if (!data || typeof data !== "object") return;
    if (typeof data.dark === "boolean") {
      document.documentElement.dataset.theme = data.dark ? "dark" : "light";
    }
    if (typeof data.lang === "string" && data.lang.trim()) {
      setLang(data.lang);
    }
    const tokens = data.tokens;
    if (tokens && typeof tokens === "object") {
      const root = document.documentElement.style;
      const get = (k) => String(tokens[k] ?? tokens[`--${k}`] ?? "").trim();
      const map = {
        "--bg": get("bg"),
        "--panel": get("card") || get("panel"),
        "--panel2": get("card-2") || get("pill") || get("panel2"),
        "--fg": get("fg"),
        "--dim": get("fg-2") || get("muted"),
        "--accent": get("accent"),
        "--line": get("line") || get("border"),
        "--font": get("font"),
      };
      for (const [cssVar, val] of Object.entries(map)) {
        if (val) root.setProperty(cssVar, val);
      }
    }
  }

  const initTheme = qs.get("theme");
  if (initTheme === "light" || initTheme === "dark") {
    document.documentElement.dataset.theme = initTheme;
  }

  const tokensRaw = qs.get("tokens");
  if (tokensRaw) {
    try {
      const json = JSON.parse(decodeBase64Utf8(tokensRaw));
      applyMagpieHostState({ tokens: json });
    } catch {
      /* ignore invalid tokens param */
    }
  }

  function postRpc(method, params, timeoutMs = 800) {
    if (!window.parent || window.parent === window) {
      return Promise.reject(new Error("no_parent"));
    }
    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`rpc_timeout:${method}`));
      }, timeoutMs);
      pendingRpc.set(id, { resolve, reject, timer });
      try {
        const msg = { magpie: 1, id, method };
        if (params !== undefined) msg.params = params;
        window.parent.postMessage(msg, "*");
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  function handleVisibilityChange() {
    if (!isVisible()) {
      queuedAfterInFlight = false;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      return;
    }
    void refresh({ reason: "visibility" });
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window.parent) return;
    const m = ev.data;
    if (!m || m.magpie !== 1) return;

    if (m.event === "theme") {
      applyMagpieHostState(m.data);
      return;
    }
    if (m.event === "lang") {
      const rawLang = typeof m.data === "string" ? m.data : m.data?.lang;
      if (rawLang) setLang(rawLang);
      return;
    }
    if (m.event === "visibility") {
      if (typeof m.data?.visible === "boolean") {
        hostVisible = m.data.visible;
        handleVisibilityChange();
      }
      return;
    }

    if (m.event) return;
    if (m.id == null || !pendingRpc.has(m.id)) return;

    const entry = pendingRpc.get(m.id);
    pendingRpc.delete(m.id);
    clearTimeout(entry.timer);
    if (m.error) {
      entry.reject(new Error(String(m.error?.message || m.error)));
    } else {
      entry.resolve(m.result);
    }
  });

  function parseFiniteNumber(v) {
    if (v === null || v === undefined || typeof v === "boolean" || typeof v === "object") {
      return null;
    }
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function toFiniteNonNeg(v, fallback = 0) {
    const n = parseFiniteNumber(v);
    return n !== null ? Math.max(0, n) : fallback;
  }

  function fmtTok(n) {
    const raw = Number(n);
    const v = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v < 10_000_000 ? 1 : 0)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(v < 100_000 ? 1 : 0)}K`;
    return String(Math.round(v));
  }

  function fmtPct(r) {
    const raw = Number(r);
    const v = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    return `${(v * 100).toFixed(1)}%`;
  }

  function fmtTime(isoOrTs) {
    if (!isoOrTs) return "—";
    const d = new Date(isoOrTs);
    if (Number.isNaN(d.getTime())) return "—";
    const loc = t().locale || "en-US";
    try {
      return d.toLocaleTimeString(loc, { hour12: false });
    } catch {
      return d.toLocaleTimeString("en-US", { hour12: false });
    }
  }

  function setBar($bar, ratio) {
    if (!$bar) return;
    const raw = Number(ratio);
    const r = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    const pct = Math.min(100, Math.max(0, r * 100));
    $bar.style.width = `${pct.toFixed(1)}%`;
    $bar.classList.remove("warn", "bad");
    if (r >= 0.75) $bar.classList.add("bad");
    else if (r >= 0.5) $bar.classList.add("warn");
  }

  function clearChildren(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function updateSyncBadge() {
    const badge = $("sync-status");
    if (!badge) return;
    const dict = t();
    if (syncState === "live") {
      badge.textContent = dict.live || "Live";
      badge.title = "";
    } else if (syncState === "offline") {
      badge.textContent = dict.offline || "Offline";
      badge.title = syncErrorMsg;
    } else {
      badge.textContent = dict.syncing || "Syncing";
      badge.title = "";
    }
  }

  function updateFollowBtn() {
    const btn = $("btn-follow");
    if (!btn) return;
    const dict = t();
    btn.textContent = followActive ? dict.followOn || "Follow: On" : dict.followOff || "Follow: Off";
    btn.title = dict.followTitle || "";
    btn.classList.toggle("active", followActive);
  }

  function updateSortBtn() {
    const btn = $("btn-sort");
    if (!btn) return;
    const dict = t();
    btn.textContent = sortMode === "usage" ? dict.sortUsage || "Sort: Usage" : dict.sortRecent || "Sort: Recent";
  }

  function updateCopyBtn() {
    const btn = $("btn-copy-compact");
    if (!btn) return;
    const dict = t();
    if (copyFeedbackState === "copied") {
      btn.textContent = dict.copiedCompact || "Copied /compact";
    } else if (copyFeedbackState === "fallback") {
      btn.textContent = dict.copyFallback || "Type /compact manually";
    } else {
      btn.textContent = dict.copyCompact || "Copy /compact";
    }
  }

  function renderHudBtn() {
    const btn = $("btn-hud");
    if (!btn) return;
    const dict = t();
    if (hudState.supported === false) {
      btn.classList.add("hidden");
      btn.disabled = true;
      return;
    }
    btn.classList.remove("hidden");
    btn.disabled = hudTogglePending;
    if (hudTogglePending) {
      btn.classList.remove("error");
      btn.textContent = dict.hudSwitching || "📌 HUD: …";
      btn.title = dict.hudTitle || "";
      return;
    }
    if (hudState.queryFailed) {
      btn.classList.add("error");
      btn.classList.remove("active");
      btn.textContent = dict.hudQueryFailed || dict.hudUnknown || "📌 HUD: Error";
      btn.title = hudState.errorMsg || dict.hudQueryFailedTitle || "";
      return;
    }
    btn.classList.remove("error");
    const running = Boolean(hudState.running);
    btn.classList.toggle("active", running);
    btn.textContent = running ? dict.hudOn || "📌 HUD: On" : dict.hudOff || "📌 HUD: Off";
    btn.title = running ? dict.hudTitle || "" : dict.hudStoppedTitle || dict.hudTitle || "";
  }

  function updateHudFromOverview(hud, queryFailed) {
    if (hud && typeof hud === "object" && typeof hud.supported === "boolean") {
      hudState.supported = hud.supported;
    }
    if (hudTogglePending) {
      renderHudBtn();
      return;
    }
    if (hudState.supported === false) {
      hudState.running = false;
      hudState.queryFailed = false;
      hudState.errorMsg = "";
      renderHudBtn();
      return;
    }
    if (queryFailed || !hud || typeof hud !== "object" || typeof hud.running !== "boolean") {
      hudState.queryFailed = true;
      hudState.running = null;
      hudState.errorMsg = typeof hud?.error === "string" ? hud.error : "";
    } else {
      hudState.queryFailed = false;
      hudState.running = hud.running;
      hudState.errorMsg = "";
    }
    renderHudBtn();
  }

  function applyStaticI18n() {
    const dict = t();
    document.documentElement.lang = currentLang;
    if (dict.pageTitle) document.title = dict.pageTitle;

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key && typeof dict[key] === "string") {
        el.textContent = dict[key];
      }
    });
    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.getAttribute("data-i18n-title");
      if (key && typeof dict[key] === "string") {
        el.title = dict[key];
      }
    });

    updateSyncBadge();
    updateFollowBtn();
    updateSortBtn();
    updateCopyBtn();
    renderHudBtn();
  }

  function setLang(rawLang) {
    const next = normLang(rawLang);
    if (next === currentLang && document.documentElement.lang === next) return;
    currentLang = next;
    applyStaticI18n();
    if (lastOverviewData) {
      renderAntigravity(lastOverviewData.antigravity, lastOverviewData.config);
      renderGateway(lastOverviewData.gateway);
    }
  }

  function renderSparkSvg(history, comfortThreshold) {
    const container = $("agy-bars");
    if (!container) return;
    clearChildren(container);
    if (!Array.isArray(history) || !history.length) return;

    const dict = t();
    const width = 300;
    const height = 56;
    const padTop = 6;
    const plotHeight = height - padTop;
    const sanitizeUsed = (h) => {
      const n = Number(h?.usedTokens);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const maxTok = Math.max(
      1,
      ...history.map(sanitizeUsed),
    );

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "spark-svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");

    const count = history.length;
    const slotW = width / Math.max(1, count);
    const barW = Math.max(2, slotW * 0.72);
    const gap = (slotW - barW) / 2;

    history.forEach((h, i) => {
      const used = sanitizeUsed(h);
      const barH = Math.max(3, (used / maxTok) * plotHeight);
      const x = i * slotW + gap;
      const y = height - barH;
      const isCp = h?.type === "CHECKPOINT" || h?.compacted === true;

      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("class", isCp ? "chart-bar checkpoint" : "chart-bar");
      rect.setAttribute("x", x.toFixed(2));
      rect.setAttribute("y", y.toFixed(2));
      rect.setAttribute("width", barW.toFixed(2));
      rect.setAttribute("height", barH.toFixed(2));
      rect.setAttribute("rx", "1");

      const tip = document.createElementNS(SVG_NS, "title");
      const idx = h?.stepIndex ?? i + 1;
      tip.textContent = typeof dict.stepTip === "function"
        ? dict.stepTip(idx, fmtTok(used))
        : `Step ${idx}: ${fmtTok(used)}`;
      rect.appendChild(tip);
      svg.appendChild(rect);

      if (isCp) {
        const mark = document.createElementNS(SVG_NS, "circle");
        mark.setAttribute("class", "compaction-mark");
        mark.setAttribute("cx", (x + barW / 2).toFixed(2));
        mark.setAttribute("cy", "3");
        mark.setAttribute("r", "2.2");
        svg.appendChild(mark);
      }
    });

    const safeComfort = toFiniteNonNeg(comfortThreshold, 0);
    if (safeComfort > 0 && safeComfort <= maxTok * 1.15) {
      const lineY = Math.max(2, Math.min(height - 2, height - (safeComfort / maxTok) * plotHeight));
      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("class", "comfort-line");
      line.setAttribute("x1", "0");
      line.setAttribute("x2", String(width));
      line.setAttribute("y1", lineY.toFixed(2));
      line.setAttribute("y2", lineY.toFixed(2));
      svg.appendChild(line);
    }

    container.appendChild(svg);
  }

  function renderAntigravity(agy, cfg) {
    const dict = t();
    const s = agy?.active;
    const rawHistory =
      Array.isArray(agy?.history) && agy.history.length
        ? agy.history
        : Array.isArray(s?.history)
          ? s.history
          : [];
    const totalSteps =
      parseFiniteNumber(agy?.totalSteps) !== null
        ? toFiniteNonNeg(agy.totalSteps, 0)
        : parseFiniteNumber(s?.stepCount) !== null
          ? toFiniteNonNeg(s.stepCount, 0)
          : rawHistory.length;
    const hasLogs =
      typeof agy?.hasLogs === "boolean"
        ? agy.hasLogs
        : Boolean(s?.exists && (agy?.latest || totalSteps > 0 || rawHistory.length > 0));
    const latest = agy?.latest !== undefined ? agy.latest : hasLogs ? s : null;
    const activeConvId =
      agy?.selectedConversationId ||
      agy?.conversationId ||
      s?.conversationId ||
      (!followActive ? selectedConvId : "") ||
      "";

    const alertEl = $("agy-comfort-alert");
    const chartMetaEl = $("agy-chart-meta");

    if (!hasLogs || !latest) {
      const shortId = activeConvId ? activeConvId.slice(0, 8) : "";
      const isSelectedEmpty =
        agy?.source === "selected_empty" ||
        agy?.source === "active_empty" ||
        Boolean(activeConvId && agy?.hasLogs === false);

      $("agy-title").textContent = s?.title || shortId || dict.agyWaiting || "Waiting for session data…";
      if (isSelectedEmpty) {
        const hasTranscriptNoBill = Boolean(s?.exists && totalSteps === 0);
        $("agy-meta").textContent = hasTranscriptNoBill
          ? dict.agyWaitingFirstBill || dict.agyNoData
          : dict.agyWaitingFirstLog || dict.agyNoData;
      } else {
        $("agy-meta").textContent = dict.agyNoData || "No local transcript.jsonl or model calls yet";
      }

      $("agy-pct").textContent = "—";
      $("agy-ratio").textContent = "—";
      $("agy-uncached").textContent = "—";
      $("agy-cached").textContent = "—";
      $("agy-output").textContent = "—";
      $("agy-hit").textContent = "—";
      setBar($("agy-bar"), 0);
      if (alertEl) {
        alertEl.classList.add("hidden");
        alertEl.textContent = "";
      }
      clearChildren($("agy-bars"));
      if (chartMetaEl) chartMetaEl.textContent = "";
    } else {
      const model = latest.model || s?.model || "auto";
      const usedTokens = toFiniteNonNeg(latest.usedTokens ?? s?.usedTokens, 0);
      const limitTokens = toFiniteNonNeg(latest.limitTokens ?? s?.limitTokens, 0);
      const rawRatio =
        parseFiniteNumber(latest.usageRatio) ?? parseFiniteNumber(s?.usageRatio);
      const usageRatio =
        rawRatio !== null && rawRatio >= 0
          ? rawRatio
          : limitTokens > 0
            ? usedTokens / limitTokens
            : 0;
      const uncached = toFiniteNonNeg(latest.uncachedInputTokens ?? s?.uncachedInputTokens, 0);
      const cached = toFiniteNonNeg(latest.cacheReadTokens ?? s?.cacheReadTokens, 0);
      const output = toFiniteNonNeg(latest.outputTokens ?? s?.outputTokens, 0);
      const cacheHit = toFiniteNonNeg(latest.cacheHitRate ?? s?.cacheHitRate, 0);
      const turnCount = toFiniteNonNeg(s?.turnCount ?? latest.turnCount, 0);
      const updatedAt = s?.updatedAt || latest.createdAt || "";

      $("agy-title").textContent = s?.title || activeConvId.slice(0, 8) || dict.agyWaiting;
      const turnsLine =
        typeof dict.turnsSteps === "function"
          ? dict.turnsSteps(turnCount, totalSteps, fmtTime(updatedAt))
          : `${turnCount} turns · ${totalSteps} steps · ${fmtTime(updatedAt)}`;
      $("agy-meta").textContent = `${model} · ${turnsLine}`;
      $("agy-pct").textContent = fmtPct(usageRatio);
      $("agy-ratio").textContent = `${fmtTok(usedTokens)} / ${fmtTok(limitTokens)}`;
      $("agy-uncached").textContent = fmtTok(uncached);
      $("agy-cached").textContent = fmtTok(cached);
      $("agy-output").textContent = fmtTok(output);
      $("agy-hit").textContent = fmtPct(cacheHit);
      setBar($("agy-bar"), usageRatio);

      const agyComfort = parseFiniteNumber(agy?.comfortThreshold);
      const cfgComfort = parseFiniteNumber(cfg?.comfort_tokens);
      const comfortThreshold =
        agyComfort !== null && agyComfort >= 0
          ? agyComfort
          : cfgComfort !== null && cfgComfort >= 0
            ? cfgComfort
            : 300000;
      const comfortExceeded =
        typeof agy?.comfortExceeded === "boolean"
          ? agy.comfortExceeded
          : comfortThreshold > 0 && usedTokens >= comfortThreshold;
      if (alertEl) {
        if (comfortExceeded && comfortThreshold > 0) {
          alertEl.textContent =
            typeof dict.comfortAlert === "function"
              ? dict.comfortAlert(fmtTok(comfortThreshold))
              : `Above ${fmtTok(comfortThreshold)} comfort line`;
          alertEl.classList.remove("hidden");
        } else {
          alertEl.classList.add("hidden");
          alertEl.textContent = "";
        }
      }

      renderSparkSvg(rawHistory, comfortThreshold);

      if (chartMetaEl) {
        const compCount = Array.isArray(agy?.compactions)
          ? agy.compactions.length
          : toFiniteNonNeg(s?.checkpointCount, 0);
        const parts = [];
        if (typeof dict.stepsBadge === "function") parts.push(dict.stepsBadge(totalSteps));
        if (compCount > 0 && typeof dict.compactionsBadge === "function") {
          parts.push(dict.compactionsBadge(compCount));
        }
        chartMetaEl.textContent = parts.join(" · ");
      }
    }

    const list = Array.isArray(agy?.conversations) ? agy.conversations : [];
    const countEl = $("agy-count");
    if (countEl) {
      countEl.textContent =
        typeof dict.agyCount === "function" ? dict.agyCount(list.length) : `${list.length}`;
    }

    const listEl = $("agy-conv-list");
    if (!listEl) return;
    clearChildren(listEl);

    if (!list.length) {
      const emptyDiv = document.createElement("div");
      emptyDiv.className = "empty";
      emptyDiv.textContent = dict.agyEmptyList || "No local Antigravity transcripts found";
      listEl.appendChild(emptyDiv);
      return;
    }

    for (const c of list) {
      const item = document.createElement("div");
      const isSelected = Boolean(activeConvId && activeConvId === c.conversationId);
      item.className = isSelected ? "conv-item selected" : "conv-item";
      item.dataset.id = String(c.conversationId || "");

      const top = document.createElement("div");
      top.className = "conv-top";
      const titleSpan = document.createElement("span");
      titleSpan.textContent = String(c.title || String(c.conversationId || "").slice(0, 8));
      const pctSpan = document.createElement("span");
      pctSpan.textContent = c.hasLogs === false ? "—" : fmtPct(c.usageRatio);
      top.appendChild(titleSpan);
      top.appendChild(pctSpan);

      const sub = document.createElement("div");
      sub.className = "conv-sub";
      const modelSpan = document.createElement("span");
      modelSpan.textContent = c.hasLogs === false ? "—" : String(c.model || "auto");
      const tokSpan = document.createElement("span");
      tokSpan.textContent =
        c.hasLogs === false
          ? dict.agyWaitingFirstLog || "—"
          : `${fmtTok(c.usedTokens)} / ${fmtTok(c.limitTokens)}`;
      sub.appendChild(modelSpan);
      sub.appendChild(tokSpan);

      item.appendChild(top);
      item.appendChild(sub);

      item.addEventListener("click", () => {
        selectedConvId = String(c.conversationId || "");
        followActive = false;
        stateGen += 1;
        queuedAfterInFlight = false;
        updateFollowBtn();
        void refresh({ reason: "param" });
      });

      listEl.appendChild(item);
    }
  }

  function renderGateway(gw) {
    const dict = t();
    const latest = gw?.latest || null;
    const summary = gw?.summary || null;

    if (!latest) {
      $("gw-title").textContent = dict.gwEmptyTitle || "No gateway requests yet";
      $("gw-meta").textContent =
        dict.gwEmptyMeta ||
        "Reads ~/.config/magpie/usage.jsonl directly — send a request via Magpie gateway to see live metrics";
      $("gw-pct").textContent = "—";
      $("gw-ratio").textContent = "—";
      $("gw-uncached").textContent = "—";
      $("gw-cached").textContent = "—";
      $("gw-output").textContent = "—";
      $("gw-hit").textContent = "—";
      setBar($("gw-bar"), 0);
    } else {
      $("gw-title").textContent = `${latest.model} (${latest.agent})`;
      $("gw-meta").textContent =
        typeof dict.gwMetaLine === "function"
          ? dict.gwMetaLine(latest.protocol, latest.durationMs, fmtTime(latest.createdAt))
          : `${latest.protocol} · ${latest.durationMs}ms · ${fmtTime(latest.createdAt)}`;
      $("gw-pct").textContent = fmtPct(latest.usageRatio);
      $("gw-ratio").textContent = `${fmtTok(latest.usedTokens)} / ${fmtTok(latest.limitTokens)}`;
      $("gw-uncached").textContent = fmtTok(latest.uncachedInputTokens);
      $("gw-cached").textContent = fmtTok(latest.cacheReadTokens);
      $("gw-output").textContent = fmtTok(latest.outputTokens);
      $("gw-hit").textContent = fmtPct(summary?.avgCacheHitRate ?? latest.cacheHitRate);
      setBar($("gw-bar"), latest.usageRatio);
    }

    const agents = Array.isArray(summary?.byAgent) ? summary.byAgent : [];
    const chipsEl = $("gw-agents");
    if (chipsEl) {
      clearChildren(chipsEl);
      for (const a of agents.slice(0, 6)) {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent =
          typeof dict.gwAgentChip === "function"
            ? dict.gwAgentChip(a.agent, a.requests, fmtTok(a.usedTokens))
            : `${a.agent} · ${a.requests} · ${fmtTok(a.usedTokens)}`;
        chipsEl.appendChild(chip);
      }
    }

    const rows = Array.isArray(gw?.recent)
      ? gw.recent
      : Array.isArray(gw?.history)
        ? gw.history
        : [];
    const totalRequests = gw?.totalRequests ?? summary?.requests ?? rows.length;
    const gwCountEl = $("gw-count");
    if (gwCountEl) {
      const countText =
        typeof dict.gwCount === "function" ? dict.gwCount(totalRequests) : `${totalRequests}`;
      const avgHit = summary?.avgCacheHitRate;
      if (
        typeof avgHit === "number" &&
        Number.isFinite(avgHit) &&
        typeof dict.gwAvgHit === "function" &&
        rows.length > 0
      ) {
        gwCountEl.textContent = `${countText} · ${dict.gwAvgHit(fmtPct(avgHit))}`;
      } else {
        gwCountEl.textContent = countText;
      }
    }

    const tbody = $("gw-tbody");
    if (!tbody) return;
    clearChildren(tbody);

    if (!rows.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 7;
      td.className = "empty";
      td.textContent = dict.gwEmptyRow || "No gateway billing rows found in usage.jsonl yet.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const r of rows) {
      const tr = document.createElement("tr");

      const tdTime = document.createElement("td");
      tdTime.textContent = fmtTime(r.createdAt || r.ts);
      tr.appendChild(tdTime);

      const tdAgent = document.createElement("td");
      tdAgent.textContent = String(r.agent || "");
      tr.appendChild(tdAgent);

      const tdProto = document.createElement("td");
      tdProto.textContent = String(r.protocol || "");
      tr.appendChild(tdProto);

      const tdModel = document.createElement("td");
      tdModel.textContent = String(r.model || "");
      tr.appendChild(tdModel);

      const tdInCache = document.createElement("td");
      const inSpan = document.createTextNode(`${fmtTok(r.uncachedInputTokens)} / `);
      const cacheSpan = document.createElement("span");
      cacheSpan.className = "cyan";
      cacheSpan.textContent = fmtTok(r.cacheReadTokens);
      tdInCache.appendChild(inSpan);
      tdInCache.appendChild(cacheSpan);
      tr.appendChild(tdInCache);

      const tdOut = document.createElement("td");
      tdOut.className = "purple";
      tdOut.textContent = fmtTok(r.outputTokens);
      tr.appendChild(tdOut);

      // 每行独立使用自身 limitTokens / usageRatio 计算占比（绝不复用 latest.limitTokens）
      const limitCand = parseFiniteNumber(r.limitTokens);
      const rowLimit = limitCand !== null && limitCand > 0 ? limitCand : 200000;
      const used = toFiniteNonNeg(r.usedTokens, 0);
      const ratioCand = parseFiniteNumber(r.usageRatio);
      const ratio =
        ratioCand !== null && ratioCand >= 0 ? ratioCand : used / Math.max(1, rowLimit);

      const tdRatio = document.createElement("td");
      if (ratio >= 0.75) tdRatio.className = "bad-text";
      else if (ratio >= 0.5) tdRatio.className = "warn-text";
      tdRatio.textContent = `${fmtTok(used)} (${fmtPct(ratio)})`;
      tr.appendChild(tdRatio);

      tbody.appendChild(tr);
    }
  }

  function applyTab() {
    const showAgy = currentTab === "all" || currentTab === "antigravity";
    const showGw = currentTab === "all" || currentTab === "gateway";
    $("agy-hero-card")?.classList.toggle("hidden", !showAgy);
    $("section-antigravity")?.classList.toggle("hidden", !showAgy);
    $("gw-hero-card")?.classList.toggle("hidden", !showGw);
    $("section-gateway")?.classList.toggle("hidden", !showGw);
  }

  async function apiFetch(path, opts = {}) {
    const relPath = String(path || "").replace(/^\/+/, "");
    const headers = { ...(opts.headers || {}) };
    if (CW_TOKEN) {
      headers["X-CW-Token"] = CW_TOKEN;
    }
    const resp = await fetch(relPath, {
      ...opts,
      headers,
      cache: "no-store",
    });
    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return resp;
  }

  function schedulePoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (!isVisible()) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (isVisible()) void refresh({ reason: "poll" });
    }, 2000);
  }

  function buildOverviewUrl() {
    const params = new URLSearchParams();
    if (followActive) {
      params.set("followActive", "1");
    } else if (selectedConvId) {
      params.set("conversationId", selectedConvId);
      params.set("conv", selectedConvId);
    }
    if (limitOverride > 0) {
      params.set("limitOverride", String(limitOverride));
      params.set("limit", String(limitOverride));
    }
    params.set("sort", sortMode);
    return `api/overview?${params.toString()}`;
  }

  function refresh({ reason = "poll" } = {}) {
    // 慢轮询合并：同一参数代次下正在请求时，定时轮询直接复用进行中的 Promise，绝不饿死慢响应
    if (reason === "poll" && inFlight && inFlight.gen === stateGen) {
      return inFlight.promise;
    }
    if ((reason === "manual" || reason === "visibility") && inFlight && inFlight.gen === stateGen) {
      queuedAfterInFlight = true;
      return inFlight.promise;
    }
    if (inFlight && inFlight.gen !== stateGen) {
      try {
        inFlight.controller?.abort();
      } catch {
        /* ignore */
      }
      inFlight = null;
    }

    if (reason === "visibility" || reason === "param") {
      queuedAfterInFlight = false;
    }

    const myGen = stateGen;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const url = buildOverviewUrl();
    const entry = { gen: myGen, controller, promise: null };

    const promise = (async () => {
      try {
        const fetchOpts = controller ? { signal: controller.signal } : {};
        const resp = await apiFetch(url, fetchOpts);
        const data = await resp.json();
        if (myGen !== stateGen) return;

        lastOverviewData = data;
        syncState = "live";
        syncErrorMsg = "";
        updateSyncBadge();
        renderAntigravity(data.antigravity, data.config);
        renderGateway(data.gateway);
        updateHudFromOverview(data.hud, false);
      } catch (err) {
        if (err?.name === "AbortError" || controller?.signal?.aborted || myGen !== stateGen) return;
        syncState = "offline";
        syncErrorMsg = String(err?.message || err || "fetch failed");
        updateSyncBadge();
        updateHudFromOverview(null, true);
      } finally {
        if (inFlight && inFlight.controller === controller && inFlight === entry) {
          inFlight = null;
        }
        if (myGen !== stateGen || inFlight) return;
        if (queuedAfterInFlight && isVisible()) {
          queuedAfterInFlight = false;
          void refresh({ reason: "poll" });
        } else {
          schedulePoll();
        }
      }
    })();

    entry.promise = promise;
    inFlight = entry;
    return promise;
  }

  function copyWithExecCommand(text) {
    if (typeof document.execCommand !== "function") return false;
    const ta = document.createElement("textarea");
    ta.className = "sr-copy-buf";
    ta.setAttribute("readonly", "");
    ta.value = text;
    document.body.appendChild(ta);
    try {
      ta.focus();
      ta.select();
      if (typeof ta.setSelectionRange === "function") {
        ta.setSelectionRange(0, text.length);
      }
      return document.execCommand("copy") === true;
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }

  async function handleCopyCompact() {
    const text = "/compact";
    let copied = false;

    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      copied = copyWithExecCommand(text);
    }

    const fallbackBox = $("copy-fallback-box");
    const fallbackInput = $("copy-fallback-input");

    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }

    if (copied) {
      if (fallbackBox) fallbackBox.classList.add("hidden");
      copyFeedbackState = "copied";
      updateCopyBtn();
      copyTimer = setTimeout(() => {
        copyFeedbackState = "idle";
        updateCopyBtn();
      }, 1500);
      return;
    }

    if (fallbackBox) fallbackBox.classList.remove("hidden");
    if (fallbackInput) {
      fallbackInput.value = text;
      fallbackInput.focus();
      fallbackInput.select();
    }
    copyFeedbackState = "fallback";
    updateCopyBtn();
    copyTimer = setTimeout(() => {
      copyFeedbackState = "idle";
      updateCopyBtn();
    }, 3000);
  }

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentTab = btn.dataset.tab || "all";
      applyTab();
    });
  });

  $("btn-follow")?.addEventListener("click", () => {
    followActive = !followActive;
    stateGen += 1;
    queuedAfterInFlight = false;
    updateFollowBtn();
    void refresh({ reason: "param" });
  });

  $("limit-select")?.addEventListener("change", (e) => {
    limitOverride = Number(e.target.value || 0);
    stateGen += 1;
    queuedAfterInFlight = false;
    void refresh({ reason: "param" });
  });

  $("btn-sort")?.addEventListener("click", () => {
    sortMode = sortMode === "recent" ? "usage" : "recent";
    stateGen += 1;
    queuedAfterInFlight = false;
    updateSortBtn();
    void refresh({ reason: "param" });
  });

  $("btn-hud")?.addEventListener("click", async () => {
    if (hudTogglePending || hudState.supported === false) return;
    hudTogglePending = true;
    renderHudBtn();
    try {
      const resp = await apiFetch("api/hud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle" }),
      });
      const data = await resp.json();
      if (!data || typeof data !== "object" || data.error || typeof data.running !== "boolean") {
        hudState.queryFailed = true;
        hudState.running = null;
        hudState.errorMsg = typeof data?.error === "string" ? data.error : "";
      } else {
        if (typeof data.supported === "boolean") hudState.supported = data.supported;
        hudState.queryFailed = false;
        hudState.running = data.running;
        hudState.errorMsg = "";
      }
    } catch (err) {
      hudState.queryFailed = true;
      hudState.running = null;
      hudState.errorMsg = String(err?.message || err || "hud_toggle_failed");
    } finally {
      hudTogglePending = false;
      renderHudBtn();
    }
  });

  $("btn-refresh")?.addEventListener("click", () => {
    void refresh({ reason: "manual" });
  });

  $("btn-copy-compact")?.addEventListener("click", () => {
    void handleCopyCompact();
  });

  document.addEventListener("visibilitychange", () => {
    docVisible = document.visibilityState !== "hidden";
    handleVisibilityChange();
  });

  applyStaticI18n();
  applyTab();
  postRpc("theme").then(applyMagpieHostState).catch(() => {});
  postRpc("hello").then(applyMagpieHostState).catch(() => {});
  void refresh({ reason: "manual" });
})();
