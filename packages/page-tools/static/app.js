(() => {
  const $ = (id) => document.getElementById(id);
  const pageToken = document.querySelector('meta[name="magpie-page-token"]')?.getAttribute("content") || "";
  let serviceBase = "";
  let state = null;
  let activeTab = "search";
  let selectedBackend = "auto";
  let lang = "en";
  let refreshTimer = null;

  const I18N = {
    en: {
      title: "MCP Tools",
      refresh: "Refresh",
      tabSearch: "Web Search",
      tabSkills: "Skills",
      tabActivity: "Activity",
      queryPlaceholder: "Search query…",
      run: "Run",
      running: "Running…",
      fetching: "Fetching…",
      saved: "Saved",
      emptyKey: "Empty key",
      auto: "Auto",
      off: "off",
      ready: "ready",
      noKey: "no key",
      keyless: "keyless",
      inherited: "inherited",
      set: "Set",
      clear: "Clear",
      replaceKey: "replace key",
      enterKey: "enter key",
      test: "Test",
      testSearch: "Test Search",
      testFetch: "Test web_fetch",
      model: "Model",
      gatewayOverride: "Gateway URL override",
      keyOverride: "Key override",
      idleTimeout: "Idle timeout ms",
      totalTimeout: "Total timeout ms",
      apiKey: "API Key",
      contextSize: "Context size",
      maxResults: "Max results",
      localKeyless: "Local keyless",
      remoteFallback: "Remote fallback",
      on: "on",
      moveUp: "Move up",
      moveDown: "Move down",
      error: "error",
      ok: "ok",
      err: "err",
      noActivity: "No activity yet",
      thTime: "Time",
      thServer: "Server",
      thTool: "Tool",
      thBackend: "Backend",
      thDuration: "Duration",
      thStatus: "Status",
      thSummary: "Summary",
      skillsDir: "Directory",
      skillsCount: "Loaded",
      skillsGen: "Generation",
      skillsErrors: "Errors",
      noSkills: "No skills found",
      thSkill: "Skill",
      thDesc: "Description",
      thFiles: "Files",
      tierCodexSub: "Responses web_search",
      tierPerplexitySub: "/search API",
      tierMagpieSub: "keyless websearch",
      ctxLow: "low",
      ctxMedium: "medium",
      ctxHigh: "high",
      tabImage: "Image",
      tabGemini: "Gemini API",
      imgModels: "Image models in Magpie",
      imgDefault: "Default model",
      imgSize: "Size",
      imgQuality: "Quality",
      imgKey: "Gateway key (optional)",
      imgNone: "No image model enabled in Magpie",
      imgRefresh: "Refresh models",
      gemSource: "Auth & routing",
      gemSrcNative: "Magpie native route",
      gemSrcManual: "Manual keys",
      gemNativeProvider: "Magpie provider ID",
      gemNativeEndpoint: "Native endpoint",
      gemGatewayKey: "Gateway key (optional)",
      gemKeys: "keys",
      gemManualKeys: "Manual API keys (comma or space separated)",
      gemInstall: "Install CLI",
      gemInstalling: "Installing…",
      gemInstalled: "Installed",
      gemNotInstalled: "CLI not installed",
      gemVersion: "Version",
      gemTarget: "pinned",
      gemBinaryPath: "Custom binary path",
      gemDefaultModel: "Default model override",
      gemTools: "Tools",
      gemNativeBadge: "via Magpie",
    },
    zh: {
      title: "MCP 工具箱",
      refresh: "刷新",
      tabSearch: "联网搜索",
      tabSkills: "技能目录",
      tabActivity: "调用记录",
      queryPlaceholder: "输入搜索词…",
      run: "运行",
      running: "运行中…",
      fetching: "抓取中…",
      saved: "已保存",
      emptyKey: "密钥不能为空",
      auto: "自动",
      off: "已关闭",
      ready: "就绪",
      noKey: "未配置",
      keyless: "免密钥",
      inherited: "继承",
      set: "保存",
      clear: "清除",
      replaceKey: "替换密钥",
      enterKey: "输入密钥",
      test: "测试",
      testSearch: "测试搜索",
      testFetch: "测试抓取",
      model: "模型",
      gatewayOverride: "网关地址覆盖",
      keyOverride: "密钥覆盖",
      idleTimeout: "空闲超时 ms",
      totalTimeout: "总超时 ms",
      apiKey: "API 密钥",
      contextSize: "上下文档位",
      maxResults: "结果数",
      localKeyless: "本机免 Key",
      remoteFallback: "远端兜底",
      on: "开",
      moveUp: "上移",
      moveDown: "下移",
      error: "错误",
      ok: "成功",
      err: "失败",
      noActivity: "暂无调用记录",
      thTime: "时间",
      thServer: "服务",
      thTool: "工具",
      thBackend: "通道",
      thDuration: "耗时",
      thStatus: "状态",
      thSummary: "摘要",
      skillsDir: "目录",
      skillsCount: "已加载",
      skillsGen: "版本",
      skillsErrors: "错误",
      noSkills: "未发现技能手册",
      thSkill: "技能",
      thDesc: "说明",
      thFiles: "附带文件",
      tierCodexSub: "Responses 联网搜索",
      tierPerplexitySub: "/search 接口",
      tierMagpieSub: "免 Key 搜索",
      ctxLow: "低",
      ctxMedium: "中",
      ctxHigh: "高",
      tabImage: "图像生成",
      tabGemini: "Gemini API",
      imgModels: "Magpie 中的图像模型",
      imgDefault: "默认模型",
      imgSize: "尺寸",
      imgQuality: "质量",
      imgKey: "网关密钥（可选）",
      imgNone: "Magpie 未启用任何图像模型",
      imgRefresh: "刷新模型列表",
      gemSource: "鉴权与路由",
      gemSrcNative: "Magpie 原生通道",
      gemSrcManual: "手动密钥",
      gemNativeProvider: "Magpie 提供商 ID",
      gemNativeEndpoint: "原生端点",
      gemGatewayKey: "网关密钥（可选）",
      gemKeys: "个密钥",
      gemManualKeys: "手动 API 密钥（逗号或空格分隔）",
      gemInstall: "安装 CLI",
      gemInstalling: "安装中…",
      gemInstalled: "已安装",
      gemNotInstalled: "CLI 未安装",
      gemVersion: "版本",
      gemTarget: "锁定",
      gemBinaryPath: "自定义二进制路径",
      gemDefaultModel: "默认模型覆盖",
      gemTools: "工具开关",
      gemNativeBadge: "经 Magpie 转发",
    },
  };

  const GEMINI_TOOL_I18N = {
    generate: { en: ["generate", "Text generation with optional media inputs"], zh: ["generate", "文本生成，可附带媒体输入"] },
    image: { en: ["image", "Image generation and editing"], zh: ["image", "图像生成与编辑"] },
    tts: { en: ["tts", "Text-to-speech audio generation"], zh: ["tts", "文字转语音"] },
    music: { en: ["music", "Music generation"], zh: ["music", "音乐生成"] },
    video: { en: ["video", "Video generation"], zh: ["video", "视频生成"] },
    analyze: { en: ["analyze", "Analyze media or text with a question"], zh: ["analyze", "分析媒体或文本内容"] },
    decide: { en: ["decide", "Yes/no, pick-one and rating decisions"], zh: ["decide", "是非、选择与评分决策"] },
    transcribe: { en: ["transcribe", "Audio/video transcription"], zh: ["transcribe", "音视频转写"] },
    agent: { en: ["agent", "Managed agent interactions"], zh: ["agent", "托管 Agent 交互"] },
    files: { en: ["files", "Gemini Files API upload/list/delete"], zh: ["files", "Gemini Files 上传/列表/删除"] },
    models: { en: ["models", "List and inspect Gemini models"], zh: ["models", "列出与查看 Gemini 模型"] },
    voices: { en: ["voices", "Manage TTS voices"], zh: ["voices", "管理 TTS 音色"] },
    manage: { en: ["manage", "environments/triggers/usage/whoami (allow-listed)"], zh: ["manage", "environments/triggers/usage/whoami（白名单）"] },
  };

  function detectLang(raw) {
    return String(raw || "").toLowerCase().startsWith("zh") ? "zh" : "en";
  }

  function t(key) {
    return (I18N[lang] || I18N.en)[key] || I18N.en[key] || key;
  }

  function applyStaticI18n() {
    document.documentElement.lang = lang;
    document.title = t("title");
    $("page-title").textContent = t("title");
    $("refresh-btn").textContent = t("refresh");
    $("tab-search").textContent = t("tabSearch");
    $("tab-image").textContent = t("tabImage");
    $("tab-gemini").textContent = t("tabGemini");
    $("tab-skills").textContent = t("tabSkills");
    $("tab-activity").textContent = t("tabActivity");
    $("test-query").placeholder = t("queryPlaceholder");
    $("test-search-btn").textContent = t("run");
    const autoBtn = document.querySelector('#backend-seg [data-backend="auto"]');
    if (autoBtn) autoBtn.textContent = t("auto");
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeHttpUrl(raw) {
    try {
      const u = new URL(String(raw || ""));
      if (u.protocol === "http:" || u.protocol === "https:") return u.href;
    } catch {}
    return null;
  }

  function renderSafeLink(url, label) {
    const safe = safeHttpUrl(url);
    const text = esc(label || url);
    if (!safe) return `<span class="muted">${text}</span>`;
    return `<a href="${esc(safe)}" target="_blank" rel="noreferrer noopener">${text}</a>`;
  }

  function toast(msg, isErr) {
    const el = document.createElement("div");
    el.className = "toast" + (isErr ? " err" : "");
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  async function api(path, opts = {}) {
    const url = new URL(path, serviceBase);
    const method = (opts.method || "GET").toUpperCase();
    const headers = { "X-Page-Token": pageToken };
    const init = { cache: "no-store", method, headers };
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      init.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body ?? {});
    }
    const res = await fetch(url, init);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  async function saveConfig(patch) {
    const body = await api("api/ui/config", { method: "POST", body: JSON.stringify(patch) });
    state = body;
    renderAll();
    toast(t("saved"));
  }

  function relTime(iso) {
    if (!iso) return "—";
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    if (ms < 60_000) return `${Math.max(0, Math.floor(ms / 1000))}s`;
    if (ms < 3600_000) return `${Math.floor(ms / 60_000)}m`;
    if (ms < 86400_000) return `${Math.floor(ms / 3600_000)}h`;
    return `${Math.floor(ms / 86400_000)}d`;
  }

  async function refresh() {
    try {
      state = await api("api/ui/state");
      $("error-banner").hidden = true;
      $("updated-at").textContent = new Date().toLocaleTimeString();
      if (state.port) $("hub-badge").textContent = `:${state.port}`;
      renderAll();
    } catch (err) {
      const banner = $("error-banner");
      banner.hidden = false;
      banner.textContent = err.message;
    }
  }

  function tierMeta(tier) {
    if (tier === "codex") return { title: "Codex Responses", sub: t("tierCodexSub") };
    if (tier === "perplexity") return { title: "Perplexity", sub: t("tierPerplexitySub") };
    return { title: "Magpie", sub: t("tierMagpieSub") };
  }

  function statusPill(tier) {
    const sc = state.config.search;
    if (tier === "codex") {
      const c = sc.codex;
      if (!c.enabled) return `<span class="pill">${esc(t("off"))}</span>`;
      return c.hasApiKey || c.inheritedFromModelKeys
        ? `<span class="pill ok">${esc(t("ready"))}</span>`
        : `<span class="pill warn">${esc(t("noKey"))}</span>`;
    }
    if (tier === "perplexity") {
      const c = sc.perplexity;
      if (!c.enabled) return `<span class="pill">${esc(t("off"))}</span>`;
      return c.hasApiKey || c.inheritedFromEnv
        ? `<span class="pill ok">${esc(t("ready"))}</span>`
        : `<span class="pill warn">${esc(t("noKey"))}</span>`;
    }
    const m = sc.magpie;
    if (!m.enabled) return `<span class="pill">${esc(t("off"))}</span>`;
    return `<span class="pill ok">${esc(t("keyless"))}</span>`;
  }

  function moveTier(tier, dir) {
    const order = [...state.config.search.order];
    const i = order.indexOf(tier);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    saveConfig({ search: { order } }).catch((e) => toast(e.message, true));
  }

  function toggleTier(tier, on) {
    saveConfig({ search: { [tier]: { enabled: on } } }).catch((e) => toast(e.message, true));
  }

  function keyInputHtml(path, hasKey, preview, inherited) {
    const badge = hasKey
      ? `<span class="pill ok mono">${esc(preview)}</span>`
      : inherited
        ? `<span class="pill accent">${esc(t("inherited"))}</span>`
        : `<span class="pill muted">—</span>`;
    return `
      <div class="key-row">
        <input type="password" class="mono-input" data-key-path="${esc(path)}" placeholder="${esc(hasKey ? t("replaceKey") : t("enterKey"))}" autocomplete="off">
        ${badge}
        <button type="button" class="btn sm" data-key-save="${esc(path)}">${esc(t("set"))}</button>
        ${hasKey ? `<button type="button" class="btn sm danger" data-key-clear="${esc(path)}">${esc(t("clear"))}</button>` : ""}
      </div>`;
  }

  function tierCardHtml(tier, orderIdx) {
    const meta = tierMeta(tier);
    const sc = state.config.search;
    const enabled = sc[tier].enabled;
    let body = "";

    if (tier === "codex") {
      const c = sc.codex;
      body = `
        <div class="field-grid">
          <div class="field full"><label>${esc(t("model"))}</label><input class="mono-input" data-cfg="search.codex.model" value="${esc(c.model)}"></div>
          <div class="field full"><label>${esc(t("gatewayOverride"))}</label><input class="mono-input" data-cfg="search.codex.baseUrl" value="${esc(c.baseUrl)}" placeholder="${esc(c.effectiveBaseUrl || "model-keys base")}"></div>
          <div class="field full"><label>${esc(t("keyOverride"))}</label>${keyInputHtml("search.codex.apiKey", c.hasApiKey, c.preview, c.inheritedFromModelKeys)}</div>
          <div class="field"><label>${esc(t("idleTimeout"))}</label><input type="number" data-cfg="search.codex.idleTimeoutMs" value="${c.idleTimeoutMs}"></div>
          <div class="field"><label>${esc(t("totalTimeout"))}</label><input type="number" data-cfg="search.codex.totalTimeoutMs" value="${c.totalTimeoutMs}"></div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" data-test-tier="codex">${esc(t("test"))}</button>
        </div>`;
    } else if (tier === "perplexity") {
      const p = sc.perplexity;
      const ctxOpts = [
        ["low", t("ctxLow")],
        ["medium", t("ctxMedium")],
        ["high", t("ctxHigh")],
      ];
      body = `
        <div class="field-grid">
          <div class="field full"><label>${esc(t("apiKey"))}</label>${keyInputHtml("search.perplexity.apiKey", p.hasApiKey, p.preview, p.inheritedFromEnv)}</div>
          <div class="field"><label>${esc(t("contextSize"))}</label>
            <div class="seg" role="radiogroup" aria-label="${esc(t("contextSize"))}">
              ${ctxOpts.map(([val, lbl]) => `<button type="button" class="seg-btn ${p.defaultContextSize === val ? "active" : ""}" role="radio" aria-checked="${p.defaultContextSize === val}" data-px-ctx="${val}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
          <div class="field"><label>${esc(t("maxResults"))}</label><input type="number" min="1" max="20" data-cfg="search.perplexity.defaultMaxResults" value="${p.defaultMaxResults}"></div>
        </div>
        <div class="btn-row"><button type="button" class="btn sm" data-test-tier="perplexity">${esc(t("test"))}</button></div>`;
    } else {
      const m = sc.magpie;
      body = `
        <div class="btn-row">
          <span class="pill ${m.useLocal ? "ok" : ""}">${esc(t("localKeyless"))} ${esc(m.useLocal ? t("on") : t("off"))}</span>
          <button type="button" class="switch ${m.useLocal ? "on" : ""}" data-toggle-magpie="useLocal" aria-label="${esc(t("localKeyless"))}"></button>
        </div>
        <div class="btn-row">
          <span class="pill ${m.useRemoteFallback ? "accent" : ""}">${esc(t("remoteFallback"))} ${esc(m.useRemoteFallback ? t("on") : t("off"))}</span>
          <button type="button" class="switch ${m.useRemoteFallback ? "on" : ""}" data-toggle-magpie="useRemoteFallback" aria-label="${esc(t("remoteFallback"))}"></button>
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" data-test-tier="magpie">${esc(t("testSearch"))}</button>
        </div>
        <div class="key-row">
          <input type="text" class="mono-input" id="magpie-fetch-url" value="https://example.com" autocomplete="off">
          <button type="button" class="btn sm" id="test-fetch-btn">${esc(t("testFetch"))}</button>
        </div>`;
    }

    return `
      <div class="tier-card ${enabled ? "" : "disabled"}" data-tier="${tier}">
        <div class="tier-head">
          <div class="tier-title">
            <span class="tier-order">${orderIdx + 1}</span>
            <span>${esc(meta.title)}</span>
            <span class="muted" style="font-size:11px;font-weight:400">${esc(meta.sub)}</span>
          </div>
          <div class="btn-row">
            <span class="order-btns">
              <button type="button" data-move="${tier}|-1" title="${esc(t("moveUp"))}">▲</button>
              <button type="button" data-move="${tier}|1" title="${esc(t("moveDown"))}">▼</button>
            </span>
            ${statusPill(tier)}
            <button type="button" class="switch ${enabled ? "on" : ""}" data-toggle-tier="${tier}" aria-label="${esc(tier)}"></button>
          </div>
        </div>
        ${body}
      </div>`;
  }

  function renderTiers() {
    const order = state.config.search.order;
    $("tier-grid").innerHTML = order.map((tier, i) => tierCardHtml(tier, i)).join("");
  }

  function renderSkills() {
    const sk = state.skills || { dir: "", count: 0, generation: null, errors: 0, items: [] };
    const meta = `
      <div class="btn-row" style="margin-bottom:10px">
        <span class="pill ok">${esc(t("skillsCount"))}: ${sk.count}</span>
        ${sk.generation ? `<span class="pill mono">${esc(t("skillsGen"))}: ${esc(sk.generation)}</span>` : ""}
        ${sk.errors ? `<span class="pill err">${esc(t("skillsErrors"))}: ${sk.errors}</span>` : ""}
        <span class="pill mono muted">${esc(t("skillsDir"))}: ${esc(sk.dir)}</span>
      </div>`;
    const rows = (sk.items || []).map((item) => `
      <tr>
        <td class="mono">${esc(item.server)}</td>
        <td class="mono">${esc(item.name)}</td>
        <td class="muted" style="white-space:normal;max-width:440px">${esc(item.description)}</td>
        <td class="num mono">${item.files}</td>
      </tr>`).join("");
    const table = rows
      ? `<div class="table-wrap"><table><thead><tr><th>${esc(t("thServer"))}</th><th>${esc(t("thSkill"))}</th><th>${esc(t("thDesc"))}</th><th>${esc(t("thFiles"))}</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="empty">${esc(t("noSkills"))}</div>`;
    $("skills-panel").innerHTML = meta + table;
  }

  function renderActivity() {
    const rows = (state.activity || []).map((a) => `
      <tr>
        <td class="mono muted">${relTime(a.ts)}</td>
        <td class="mono">${esc(a.server)}</td>
        <td class="mono">${esc(a.tool)}</td>
        <td>${esc(a.backend)}</td>
        <td class="num mono">${a.durationMs}ms</td>
        <td>${a.ok ? `<span class="pill ok">${esc(t("ok"))}</span>` : `<span class="pill err">${esc(t("err"))}</span>`}</td>
        <td class="muted" style="white-space:normal;max-width:420px;overflow:hidden;text-overflow:ellipsis">${esc((a.summary || "").slice(0, 140))}</td>
      </tr>`).join("");
    $("activity-table").innerHTML = rows
      ? `<table><thead><tr><th>${esc(t("thTime"))}</th><th>${esc(t("thServer"))}</th><th>${esc(t("thTool"))}</th><th>${esc(t("thBackend"))}</th><th>${esc(t("thDuration"))}</th><th>${esc(t("thStatus"))}</th><th>${esc(t("thSummary"))}</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="empty">${esc(t("noActivity"))}</div>`;
  }

  let imageModelsCache = null;

  async function loadImageModels(refresh) {
    try {
      const r = await api("api/ui/image/models" + (refresh ? "?refresh=1" : ""));
      imageModelsCache = r.error ? { error: r.error, models: [] } : r;
    } catch (err) {
      imageModelsCache = { error: err.message, models: [] };
    }
    renderImage();
  }

  function renderImage() {
    const panel = $("image-panel");
    if (!panel || !state) return;
    const im = state.config.image;
    const cache = imageModelsCache;
    let modelsHtml = `<span class="muted">…</span>`;
    if (cache) {
      if (cache.error) {
        modelsHtml = `<span class="pill err">${esc(cache.error.slice(0, 120))}</span>`;
      } else if (!cache.models || cache.models.length === 0) {
        modelsHtml = `<span class="muted">${esc(t("imgNone"))}</span>`;
      } else {
        modelsHtml = `<div class="seg" role="radiogroup" aria-label="${esc(t("imgDefault"))}">
          ${cache.models.map((m) => `<button type="button" class="seg-btn ${im.defaultModel === m.id ? "active" : ""}" role="radio" aria-checked="${im.defaultModel === m.id}" data-img-model="${esc(m.id)}" title="${esc(m.id)}">${esc(m.label)}</button>`).join("")}
        </div>`;
      }
    }
    panel.innerHTML = `
      <div class="tier-card">
        <div class="tier-head"><div class="tier-title"><span>${esc(t("imgModels"))}</span></div>
          <div class="btn-row"><button type="button" class="btn sm" id="img-refresh-btn">${esc(t("imgRefresh"))}</button></div>
        </div>
        <div class="field-grid">
          <div class="field full"><label>${esc(t("imgDefault"))}</label>${modelsHtml}</div>
          <div class="field"><label>${esc(t("imgSize"))}</label><input class="mono-input" data-cfg="image.defaultSize" value="${esc(im.defaultSize)}" placeholder="auto"></div>
          <div class="field"><label>${esc(t("imgQuality"))}</label><input class="mono-input" data-cfg="image.defaultQuality" value="${esc(im.defaultQuality)}" placeholder="auto"></div>
          <div class="field full"><label>${esc(t("imgKey"))}</label>${keyInputHtml("image.apiKey", im.hasApiKey, im.preview, false)}</div>
        </div>
      </div>`;
  }

  function renderGemini() {
    const panel = $("gemini-panel");
    if (!panel || !state) return;
    const ga = state.config.geminiApi;
    const st = state.geminiApi || {};
    const isNative = ga.keySource !== "manual";
    const srcSeg = `
      <div class="seg" role="radiogroup" aria-label="${esc(t("gemSource"))}">
        <button type="button" class="seg-btn ${isNative ? "active" : ""}" role="radio" aria-checked="${isNative}" data-gem-src="native">${esc(t("gemSrcNative"))}</button>
        <button type="button" class="seg-btn ${!isNative ? "active" : ""}" role="radio" aria-checked="${!isNative}" data-gem-src="manual">${esc(t("gemSrcManual"))}</button>
      </div>`;
    const modeSummary = isNative
      ? `${esc(t("gemNativeBadge"))} (${esc(ga.nativeProvider || "google")})`
      : `${st.manualKeyCount || 0} ${esc(t("gemKeys"))}`;
    const binPill = st.binaryInstalled
      ? `<span class="pill ok">${esc(t("gemInstalled"))}: ${esc(st.version || "?")} <span class="muted">(${esc(t("gemTarget"))} ${esc(st.targetVersion || "")})</span></span>`
      : `<span class="pill err">${esc(t("gemNotInstalled"))}</span>`;
    const toolRows = Object.keys(GEMINI_TOOL_I18N).map((name) => {
      const pair = GEMINI_TOOL_I18N[name][lang] || GEMINI_TOOL_I18N[name].en;
      const label = pair[0];
      const desc = pair[1];
      const on = ga.tools && ga.tools[name] !== false;
      return `<div class="btn-row" style="justify-content:space-between">
          <span><span class="mono">${esc(label)}</span> <span class="muted" style="font-size:11px">${esc(desc)}</span></span>
          <button type="button" class="switch ${on ? "on" : ""}" data-gem-tool="${esc(name)}" aria-label="${esc(label)}"></button>
        </div>`;
    }).join("");
    panel.innerHTML = `
      <div class="tier-card">
        <div class="tier-head"><div class="tier-title"><span>Gemini API CLI</span>
          <span class="muted" style="font-size:11px;font-weight:400">${modeSummary}</span></div>
          <div class="btn-row">${binPill}<button type="button" class="btn sm" id="gem-install-btn">${esc(t("gemInstall"))}</button></div>
        </div>
        <div class="field-grid">
          <div class="field full"><label>${esc(t("gemSource"))}</label>${srcSeg}</div>
          <div class="field" id="gem-provider-row" ${isNative ? "" : "hidden"}>
            <label>${esc(t("gemNativeProvider"))}</label>
            <input class="mono-input" data-cfg="geminiApi.nativeProvider" value="${esc(ga.nativeProvider || "google")}" placeholder="google">
          </div>
          <div class="field" id="gem-endpoint-row" ${isNative ? "" : "hidden"}>
            <label>${esc(t("gemNativeEndpoint"))}</label>
            <span class="mono muted">${esc(st.nativeServerUrl || "—")}</span>
          </div>
          <div class="field full" id="gem-gwkey-row" ${isNative ? "" : "hidden"}>
            <label>${esc(t("gemGatewayKey"))}</label>
            ${keyInputHtml("geminiApi.gatewayKey", ga.hasGatewayKey, ga.gatewayKeyPreview, false)}
          </div>
          <div class="field full" id="gem-manual-row" ${!isNative ? "" : "hidden"}>
            <label>${esc(t("gemManualKeys"))}</label>
            <div class="key-row">
              <input type="password" class="mono-input" id="gem-manual-keys" autocomplete="off" placeholder="${esc(t("enterKey"))}">
              <button type="button" class="btn sm" id="gem-manual-save">${esc(t("set"))}</button>
              ${ga.manualKeyCount ? `<button type="button" class="btn sm danger" id="gem-manual-clear">${esc(t("clear"))}</button>` : ""}
            </div>
            <span class="muted" style="font-size:11px">${ga.manualKeyCount || 0} ${esc(t("gemKeys"))}</span>
          </div>
          <div class="field full"><label>${esc(t("gemBinaryPath"))}</label><span class="mono muted">${esc(st.binaryPath || "—")}</span></div>
          <div class="field full"><label>${esc(t("gemDefaultModel"))}</label><input class="mono-input" data-cfg="geminiApi.defaultModel" value="${esc(ga.defaultModel || "")}" placeholder="(CLI default)"></div>
        </div>
      </div>
      <div class="tier-card">
        <div class="tier-head"><div class="tier-title"><span>${esc(t("gemTools"))}</span></div></div>
        ${toolRows}
      </div>`;
  }

  function renderAll() {
    if (!state) return;
    renderTiers();
    renderSkills();
    renderActivity();
    renderImage();
    renderGemini();
  }

  function showResult(el, html) {
    el.hidden = false;
    el.innerHTML = html;
  }

  async function runSearchTest(query, backend, targetEl) {
    targetEl.hidden = false;
    targetEl.innerHTML = `<span class="muted">${esc(t("running"))}</span>`;
    try {
      const r = await api("api/ui/test/search", {
        method: "POST",
        body: JSON.stringify({ query, backend }),
      });
      if (r.error) {
        showResult(targetEl, `<span class="pill err">${esc(t("error"))}</span><pre>${esc(r.error)}</pre>`);
        return;
      }
      const srcs = (r.sources || []).map((s) => renderSafeLink(s.url, s.title || s.url)).join("<br>");
      const trace = (r.trace || []).map((x) => `${esc(x.tier)}${x.skipped ? "⊘" : "✓"}${x.reason ? ` (${esc(x.reason.slice(0, 60))})` : ""}`).join(" → ");
      showResult(targetEl, `
        <div class="btn-row"><span class="pill accent">${esc(r.tier)}</span><span class="pill mono">${r.elapsedMs}ms</span><span class="muted" style="font-size:11px">${trace}</span></div>
        <pre>${esc(r.answer || "")}</pre>
        ${srcs ? `<div>${srcs}</div>` : ""}`);
    } catch (err) {
      showResult(targetEl, `<span class="pill err">${esc(t("error"))}</span><pre>${esc(err.message)}</pre>`);
    }
  }

  function bindEvents() {
    $("refresh-btn").addEventListener("click", refresh);

    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        activeTab = tab.dataset.tab;
        document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === tab));
        for (const [panel, name] of [["panel-search", "search"], ["panel-image", "image"], ["panel-gemini", "gemini"], ["panel-skills", "skills"], ["panel-activity", "activity"]]) {
          $(panel).hidden = name !== activeTab;
        }
        if (activeTab === "image" && !imageModelsCache) loadImageModels(false);
      });
    });

    $("backend-seg").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-backend]");
      if (!btn) return;
      selectedBackend = btn.dataset.backend;
      $("backend-seg").querySelectorAll("[data-backend]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-checked", String(on));
      });
    });

    $("test-search-btn").addEventListener("click", () => {
      const q = $("test-query").value.trim();
      if (!q) return;
      runSearchTest(q, selectedBackend, $("search-result"));
    });
    $("test-query").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("test-search-btn").click();
    });

    document.body.addEventListener("click", async (e) => {
      const el = e.target.closest("button");
      if (!el) return;

      if (el.dataset.move) {
        const [tier, dir] = el.dataset.move.split("|");
        moveTier(tier, Number(dir));
      } else if (el.dataset.toggleTier) {
        const tier = el.dataset.toggleTier;
        toggleTier(tier, !state.config.search[tier].enabled);
      } else if (el.dataset.toggleMagpie) {
        const key = el.dataset.toggleMagpie;
        saveConfig({ search: { magpie: { [key]: !state.config.search.magpie[key] } } }).catch((err) => toast(err.message, true));
      } else if (el.dataset.pxCtx) {
        saveConfig({ search: { perplexity: { defaultContextSize: el.dataset.pxCtx } } }).catch((err) => toast(err.message, true));
      } else if (el.dataset.testTier) {
        const q = $("test-query").value.trim() || "today's news";
        runSearchTest(q, el.dataset.testTier, $("search-result"));
      } else if (el.dataset.keySave) {
        const path = el.dataset.keySave;
        const input = document.querySelector(`input[data-key-path="${CSS.escape(path)}"]`);
        const value = input?.value || "";
        if (!value) return toast(t("emptyKey"), true);
        const patch = {};
        const parts = path.split(".");
        let cur = patch;
        for (let i = 0; i < parts.length - 1; i++) {
          cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = value;
        try {
          await saveConfig(patch);
          if (input) input.value = "";
        } catch (err) {
          toast(err.message, true);
        }
      } else if (el.dataset.keyClear) {
        const path = el.dataset.keyClear;
        const parts = path.split(".");
        const patch = {};
        let cur = patch;
        for (let i = 0; i < parts.length - 1; i++) {
          cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = "";
        saveConfig(patch).catch((err) => toast(err.message, true));
      } else if (el.dataset.imgModel) {
        saveConfig({ image: { defaultModel: el.dataset.imgModel } }).catch((err) => toast(err.message, true));
      } else if (el.id === "img-refresh-btn") {
        loadImageModels(true);
      } else if (el.dataset.gemSrc) {
        saveConfig({ geminiApi: { keySource: el.dataset.gemSrc } }).catch((err) => toast(err.message, true));
      } else if (el.dataset.gemTool) {
        const name = el.dataset.gemTool;
        const cur = state.config.geminiApi.tools && state.config.geminiApi.tools[name] !== false;
        saveConfig({ geminiApi: { tools: { [name]: !cur } } }).catch((err) => toast(err.message, true));
      } else if (el.id === "gem-install-btn") {
        el.disabled = true;
        el.textContent = t("gemInstalling");
        try {
          const r = await api("api/ui/gemini-api/install", { method: "POST", body: "{}" });
          if (r.error) toast(r.error, true);
          else toast(`${t("gemInstalled")}: ${r.version}`);
          await refresh();
        } catch (err) {
          toast(err.message, true);
        }
      } else if (el.id === "gem-manual-save") {
        const input = document.getElementById("gem-manual-keys");
        const raw = (input && input.value || "").trim();
        if (!raw) return toast(t("emptyKey"), true);
        const keys = raw.split(/[\s,]+/).filter(Boolean);
        try {
          await saveConfig({ geminiApi: { apiKeys: keys } });
          if (input) input.value = "";
        } catch (err) {
          toast(err.message, true);
        }
      } else if (el.id === "gem-manual-clear") {
        saveConfig({ geminiApi: { apiKeys: [] } }).catch((err) => toast(err.message, true));
      } else if (el.id === "test-fetch-btn") {
        const url = document.getElementById("magpie-fetch-url")?.value.trim();
        if (!url) return;
        const el2 = $("search-result");
        el2.hidden = false;
        el2.innerHTML = `<span class="muted">${esc(t("fetching"))}</span>`;
        try {
          const r = await api("api/ui/test/fetch", { method: "POST", body: JSON.stringify({ url }) });
          if (r.error) {
            showResult(el2, `<span class="pill err">${esc(t("error"))}</span><pre>${esc(r.error)}</pre>`);
          } else {
            showResult(el2, `<div class="btn-row"><span class="pill accent">${esc(r.via)}</span><span class="pill mono">${r.elapsedMs}ms</span></div><pre>${esc(r.text || "")}</pre>`);
          }
        } catch (err) {
          showResult(el2, `<span class="pill err">${esc(t("error"))}</span><pre>${esc(err.message)}</pre>`);
        }
      }
    });

    document.body.addEventListener("change", (e) => {
      const input = e.target.closest("[data-cfg]");
      if (!input) return;
      flushInput(input);
    });
  }

  function flushInput(input) {
    const path = input.dataset.cfg;
    let value = input.value;
    if (input.type === "number") {
      value = Number(value);
      if (!Number.isFinite(value)) return;
    }
    const parts = path.split(".");
    const patch = {};
    let cur = patch;
    for (let i = 0; i < parts.length - 1; i++) {
      cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    saveConfig(patch).catch((err) => toast(err.message, true));
  }

  async function boot() {
    const qs = new URLSearchParams(location.search);
    const themeParam = qs.get("theme");
    if (themeParam === "dark" || themeParam === "light") {
      document.documentElement.dataset.theme = themeParam;
      document.documentElement.style.colorScheme = themeParam;
    }
    lang = detectLang(qs.get("lang") || navigator.language || "en");
    if (window.magpie?.ready) {
      try {
        const theme = await window.magpie.ready;
        if (theme?.lang) lang = detectLang(theme.lang);
      } catch {}
    }
    window.magpie?.onTheme?.((theme) => {
      if (theme?.lang) {
        const next = detectLang(theme.lang);
        if (next !== lang) {
          lang = next;
          applyStaticI18n();
          renderAll();
        }
      }
    });
    applyStaticI18n();
    serviceBase = new URL("./", location.href).href;
    bindEvents();
    await refresh();
    refreshTimer = setInterval(() => {
      if (activeTab === "activity" || activeTab === "skills") refresh();
    }, 8000);
  }

  boot();
})();
