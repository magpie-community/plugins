(() => {
  const I18N = {
    en: {
      title: "Fleet",
      board: "Devices × Agents",
      reports: "Sync History",
      requests: "Requests",
      refresh: "Refresh",
      devices: "Devices",
      inSync: "In sync",
      drift: "Pending",
      failed: "Error",
      dryRun: "Dry-run",
      apply: "Apply",
      never: "Never",
      allDevices: "All devices",
      allKinds: "All kinds",
      lastPull: "Pull",
      lastSync: "Sync",
      version: "Version",
      models: "Models",
      on: "On",
      off: "Off",
      mcp24h: "MCP 24h",
      model24h: "Model 24h",
      time: "Time",
      device: "Device",
      mode: "Mode",
      result: "Result",
      duration: "Duration",
      targets: "Targets",
      kind: "Kind",
      agent: "Agent",
      upstream: "Server / Provider",
      operation: "Tool / Model",
      tokensMs: "Tokens / Latency",
      status: "Status",
      empty: "No records",
    },
    zh: {
      title: "设备同步",
      board: "设备 × Agent",
      reports: "同步记录",
      requests: "调用明细",
      refresh: "刷新",
      devices: "设备",
      inSync: "已同步",
      drift: "待同步",
      failed: "异常",
      dryRun: "演练",
      apply: "写入",
      never: "无",
      allDevices: "全部设备",
      allKinds: "全部类型",
      lastPull: "拉取",
      lastSync: "同步",
      version: "版本",
      models: "模型",
      on: "已配置",
      off: "未配置",
      mcp24h: "MCP 24h",
      model24h: "模型 24h",
      time: "时间",
      device: "设备",
      mode: "模式",
      result: "结果",
      duration: "耗时",
      targets: "目标状态",
      kind: "类型",
      agent: "Agent",
      upstream: "服务 / 通道",
      operation: "工具 / 模型",
      tokensMs: "Tokens / 耗时",
      status: "状态",
      empty: "暂无数据",
    },
  };

  const pageToken = document.querySelector('meta[name="magpie-page-token"]')?.getAttribute("content") || "";
  let lang = "en";
  let serviceBase = "";
  let activeTab = "reports";
  let lastOverview = null;
  let refreshTimer = null;

  const t = (k) => (I18N[lang] || I18N.en)[k] || I18N.en[k] || k;
  const $ = (id) => document.getElementById(id);

  function setLang(raw) {
    lang = String(raw || "").toLowerCase().startsWith("zh") ? "zh" : "en";
    $("page-title").textContent = t("title");
    $("board-title").textContent = t("board");
    $("tab-reports").textContent = t("reports");
    $("tab-requests").textContent = t("requests");
    $("refresh-btn").textContent = t("refresh");
    for (const el of document.querySelectorAll("[data-i18n]")) {
      el.textContent = t(el.dataset.i18n);
    }
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shortVer(v) {
    return v ? String(v).slice(0, 8) : "—";
  }

  function relTime(iso) {
    if (!iso) return t("never");
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    if (ms < 60_000) return `${Math.max(0, Math.floor(ms / 1000))}s`;
    if (ms < 3600_000) return `${Math.floor(ms / 60_000)}m`;
    if (ms < 86400_000) return `${Math.floor(ms / 3600_000)}h`;
    return `${Math.floor(ms / 86400_000)}d`;
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fmtNum(n) {
    if (!n) return "0";
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
    if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
    return String(n);
  }

  async function apiGet(path) {
    const url = new URL(path, serviceBase);
    const res = await fetch(url, {
      cache: "no-store",
      headers: { "X-Page-Token": pageToken },
    });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return await res.json();
  }

  function renderSummary(ov) {
    const devs = ov.devices || [];
    const synced = devs.filter((d) => d.inSync).length;
    const mcp24 = devs.reduce((a, d) => a + (d.totals?.mcp?.calls24h || 0), 0);
    const model24 = devs.reduce((a, d) => a + (d.totals?.model?.requests24h || 0), 0);
    $("hub-badge").textContent = ov.mcpHubUrl ? ov.mcpHubUrl.replace(/^https?:\/\//, "") : "";
    $("summary-metrics").innerHTML = [
      [t("devices"), `${synced}/${devs.length}`],
      [t("mcp24h"), fmtNum(mcp24)],
      [t("model24h"), fmtNum(model24)],
      [t("models"), ov.modelsConfigured ? t("on") : t("off")],
    ]
      .map(([k, v]) => `<div class="metric"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`)
      .join("");
  }

  function deviceStatusBadge(d) {
    if (d.inSync) return { cls: "ok", dot: "ok", text: t("inSync") };
    if (d.lastReport?.result === "error") return { cls: "err", dot: "err", text: t("failed") };
    if (d.lastReport?.dryRun) return { cls: "accent", dot: "warn", text: `${t("dryRun")} · ${d.lastReport.result}` };
    return { cls: "warn", dot: "warn", text: t("drift") };
  }

  function renderBoard(ov) {
    const devs = ov.devices || [];
    if (!devs.length) {
      $("board").innerHTML = `<div class="empty">${esc(t("empty"))}</div>`;
      return;
    }
    $("board").innerHTML = devs
      .map((d) => {
        const badge = deviceStatusBadge(d);
        const verText = d.appliedVersion
          ? `${shortVer(d.appliedVersion)} / ${shortVer(d.currentVersion)}`
          : `— / ${shortVer(d.currentVersion)}`;
        const lastSyncText = d.lastReport
          ? `${d.lastReport.dryRun ? t("dryRun") : t("apply")} ${relTime(d.lastReport.receivedAt)}`
          : t("never");
        const agents = Object.entries(d.byAgent || {});
        const agentCells = agents
          .map(([name, st]) => {
            const mcpStr = `${fmtNum(st.mcp.calls24h)}/${fmtNum(st.mcp.calls7d)}`;
            const failCnt = (st.mcp.failures24h || 0) + (st.model.failures24h || 0);
            const modStr = st.model.requests7d > 0
              ? `M:${fmtNum(st.model.requests24h)} · ${fmtNum(st.model.tokens24h)}t`
              : "";
            return `<div class="agent-cell">
              <div class="agent-top">
                <span class="agent-name" title="${esc(name)}">${esc(name)}</span>
                ${failCnt > 0 ? `<span class="fail">!${failCnt}</span>` : ""}
              </div>
              <div class="agent-nums">
                <span title="MCP 24h / 7d">MCP ${esc(mcpStr)}</span>
                <span>${esc(modStr || (st.mcp.lastCallAt ? relTime(st.mcp.lastCallAt) : "—"))}</span>
              </div>
            </div>`;
          })
          .join("");

        return `<article class="device-card">
          <div class="device-head">
            <div class="device-name">
              <span class="dot ${badge.dot}"></span>
              <span>${esc(d.name)}</span>
              <span class="muted mono" style="font-size:11px;font-weight:400">${esc(d.tokenFp)}</span>
            </div>
            <span class="pill ${badge.cls}">${esc(badge.text)}</span>
          </div>
          <div class="device-meta">
            <div class="row"><span class="label">${esc(t("lastPull"))}</span><span class="mono">${esc(relTime(d.lastPullAt))}</span></div>
            <div class="row"><span class="label">${esc(t("lastSync"))}</span><span class="mono">${esc(lastSyncText)}</span></div>
            <div class="row"><span class="label">${esc(t("version"))}</span><span class="mono">${esc(verText)}</span></div>
            <div class="row"><span class="label">${esc(t("models"))}</span><span class="mono">${esc(d.modelsAvailable ? t("on") : t("off"))}</span></div>
          </div>
          <div class="agent-grid">${agentCells}</div>
        </article>`;
      })
      .join("");
  }

  function renderReports(data) {
    const rows = data.reports || [];
    if (!rows.length) {
      $("panel-reports").innerHTML = `<div class="empty">${esc(t("empty"))}</div>`;
      return;
    }
    const statusClass = (s) => {
      if (s === "written" || s === "ok") return "ok";
      if (s === "conflict" || s === "partial") return "warn";
      if (s === "error") return "err";
      return "";
    };
    const body = rows
      .map((r) => {
        const pills = (r.targets || [])
          .map((tg) => `<span class="pill ${statusClass(tg.status)}" title="${esc(tg.message || tg.file || "")}">${esc(tg.target)}:${esc(tg.kind)}·${esc(tg.status)}</span>`)
          .join("");
        return `<tr>
          <td class="mono muted">${esc(fmtTime(r.receivedAt))}</td>
          <td class="mono"><b>${esc(r.device)}</b></td>
          <td><span class="pill ${r.dryRun ? "accent" : "ok"}">${esc(r.dryRun ? t("dryRun") : t("apply"))}</span></td>
          <td><span class="pill ${statusClass(r.result)}">${esc(r.result)}</span></td>
          <td class="mono muted">${esc(shortVer(r.version))}</td>
          <td class="num muted">${r.durationMs != null ? `${r.durationMs}ms` : "—"}</td>
          <td class="targets-cell">${pills || `<span class="muted">${esc(r.error || "—")}</span>`}</td>
        </tr>`;
      })
      .join("");
    $("panel-reports").innerHTML = `<table>
      <thead><tr>
        <th>${esc(t("time"))}</th>
        <th>${esc(t("device"))}</th>
        <th>${esc(t("mode"))}</th>
        <th>${esc(t("result"))}</th>
        <th>${esc(t("version"))}</th>
        <th class="num">${esc(t("duration"))}</th>
        <th>${esc(t("targets"))}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  }

  function renderRequests(data) {
    const rows = data.requests || [];
    if (!rows.length) {
      $("panel-requests").innerHTML = `<div class="empty">${esc(t("empty"))}</div>`;
      return;
    }
    const body = rows
      .map((r) => {
        const toks = (r.inputTokens || 0) + (r.outputTokens || 0) + (r.cacheRead || 0) + (r.cacheWrite || 0);
        const metric = r.kind === "model" ? `${fmtNum(toks)} tok / ${r.ms}ms` : `${r.ms}ms`;
        return `<tr>
          <td class="mono muted">${esc(fmtTime(r.ts))}</td>
          <td><span class="pill ${r.kind === "mcp" ? "accent" : ""}">${esc(r.kind.toUpperCase())}</span></td>
          <td class="mono">${esc(r.device || "—")}</td>
          <td class="mono">${esc(r.agent || "—")}</td>
          <td class="mono muted">${esc(r.serverOrProvider || "—")}</td>
          <td class="mono">${esc(r.toolOrModel || "—")}</td>
          <td class="num muted">${esc(metric)}</td>
          <td><span class="pill ${r.failed ? "err" : "ok"}" title="${esc(r.err || "")}">${esc(r.status)}</span></td>
        </tr>`;
      })
      .join("");
    $("panel-requests").innerHTML = `<table>
      <thead><tr>
        <th>${esc(t("time"))}</th>
        <th>${esc(t("kind"))}</th>
        <th>${esc(t("device"))}</th>
        <th>${esc(t("agent"))}</th>
        <th>${esc(t("upstream"))}</th>
        <th>${esc(t("operation"))}</th>
        <th class="num">${esc(t("tokensMs"))}</th>
        <th>${esc(t("status"))}</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  }

  function syncDeviceSelect(ov) {
    const sel = $("filter-device");
    const prev = sel.value;
    const names = (ov.devices || []).map((d) => d.name);
    sel.innerHTML = `<option value="">${esc(t("allDevices"))}</option>` +
      names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    if (names.includes(prev)) sel.value = prev;
  }

  async function refresh() {
    const errBox = $("error-banner");
    try {
      const dev = $("filter-device").value;
      const kind = $("filter-kind").value;
      const [ov, rep, req] = await Promise.all([
        apiGet("api/ui/overview"),
        apiGet(`api/ui/reports?limit=40${dev ? `&device=${encodeURIComponent(dev)}` : ""}`),
        apiGet(`api/ui/requests?limit=80${dev ? `&device=${encodeURIComponent(dev)}` : ""}${kind ? `&kind=${encodeURIComponent(kind)}` : ""}`),
      ]);
      errBox.hidden = true;
      lastOverview = ov;
      syncDeviceSelect(ov);
      renderSummary(ov);
      renderBoard(ov);
      renderReports(rep);
      renderRequests(req);
      $("updated-at").textContent = fmtTime(ov.generatedAt);
    } catch (err) {
      errBox.textContent = err instanceof Error ? err.message : String(err);
      errBox.hidden = false;
    }
  }

  function switchTab(next) {
    activeTab = next;
    for (const btn of document.querySelectorAll(".tab")) {
      btn.classList.toggle("active", btn.dataset.tab === next);
    }
    $("panel-reports").hidden = next !== "reports";
    $("panel-requests").hidden = next !== "requests";
    $("filter-kind").hidden = next !== "requests";
  }

  async function init() {
    const qs = new URLSearchParams(location.search);
    const themeParam = qs.get("theme");
    if (themeParam === "dark" || themeParam === "light") {
      document.documentElement.dataset.theme = themeParam;
      document.documentElement.style.colorScheme = themeParam;
    }
    const theme = window.magpie?.ready ? await window.magpie.ready.catch(() => null) : null;
    serviceBase = new URL("./", location.href).href;
    setLang(qs.get("lang") || theme?.lang || navigator.language);
    window.magpie?.onTheme?.((next) => {
      setLang(next?.lang);
      if (lastOverview) {
        renderSummary(lastOverview);
        renderBoard(lastOverview);
      }
    });
    $("refresh-btn").addEventListener("click", () => void refresh());
    $("filter-device").addEventListener("change", () => void refresh());
    $("filter-kind").addEventListener("change", () => void refresh());
    for (const btn of document.querySelectorAll(".tab")) {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    }
    await refresh();
    refreshTimer = setInterval(() => {
      if (window.magpie?.visible !== false) void refresh();
    }, 30_000);
    window.magpie?.onVisibility?.((vis) => {
      if (vis) void refresh();
    });
  }

  init().catch((err) => {
    const errBox = $("error-banner");
    if (errBox) {
      errBox.textContent = err instanceof Error ? err.message : String(err);
      errBox.hidden = false;
    }
  });
})();
