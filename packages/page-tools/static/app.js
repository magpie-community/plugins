(() => {
  const $ = (id) => document.getElementById(id);
  const pageToken = document.querySelector('meta[name="magpie-page-token"]')?.getAttribute("content") || "";
  let serviceBase = "";
  let state = null;
  let activeTab = "search";
  let refreshTimer = null;
  let agyLoginUrl = null;

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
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
    toast("Saved");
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

  const TIER_META = {
    codex: { title: "Codex Responses", sub: "gpt web_search" },
    agy: { title: "agy acp", sub: "Google search_web" },
    perplexity: { title: "Perplexity", sub: "/search API" },
    magpie: { title: "Magpie", sub: "keyless websearch" },
  };

  function statusPill(tier) {
    const cfg = state.config;
    const agy = state.agy;
    if (tier === "codex") {
      const c = cfg.search.codex;
      if (!c.enabled) return `<span class="pill">off</span>`;
      return c.hasApiKey || c.inheritedFromModelKeys
        ? `<span class="pill ok">ready</span>`
        : `<span class="pill warn">no key</span>`;
    }
    if (tier === "agy") {
      if (!cfg.search.agy.enabled) return `<span class="pill">off</span>`;
      if (agy.circuit?.circuitOpen) return `<span class="pill err">circuit open</span>`;
      if (agy.circuit?.cooldownUntil > Date.now()) return `<span class="pill warn">cooldown</span>`;
      if (!agy.binaryInstalled) return `<span class="pill warn">not installed</span>`;
      if (!agy.loggedIn) return `<span class="pill warn">not logged in</span>`;
      return `<span class="pill ok">ready</span>`;
    }
    if (tier === "perplexity") {
      const c = cfg.search.perplexity;
      if (!c.enabled) return `<span class="pill">off</span>`;
      return c.hasApiKey || c.inheritedFromEnv
        ? `<span class="pill ok">ready</span>`
        : `<span class="pill warn">no key</span>`;
    }
    const m = cfg.search.magpie;
    if (!m.enabled) return `<span class="pill">off</span>`;
    return `<span class="pill ok">keyless</span>`;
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
        ? `<span class="pill accent">inherited</span>`
        : `<span class="pill muted">—</span>`;
    return `
      <div class="key-row">
        <input type="password" class="mono-input" data-key-path="${esc(path)}" placeholder="${hasKey ? "replace key" : "enter key"}" autocomplete="off">
        ${badge}
        <button type="button" class="btn sm" data-key-save="${esc(path)}">Set</button>
        ${hasKey ? `<button type="button" class="btn sm danger" data-key-clear="${esc(path)}">Clear</button>` : ""}
      </div>`;
  }

  function tierCardHtml(tier, orderIdx) {
    const meta = TIER_META[tier];
    const cfg = state.config;
    const sc = cfg.search;
    const enabled = sc[tier].enabled;
    let body = "";

    if (tier === "codex") {
      const c = sc.codex;
      body = `
        <div class="field-grid">
          <div class="field full"><label>Model</label><input class="mono-input" data-cfg="search.codex.model" value="${esc(c.model)}"></div>
          <div class="field full"><label>Gateway URL override</label><input class="mono-input" data-cfg="search.codex.baseUrl" value="${esc(c.baseUrl)}" placeholder="${esc(c.effectiveBaseUrl || "model-keys base")}"></div>
          <div class="field full"><label>Key override</label>${keyInputHtml("search.codex.apiKey", c.hasApiKey, c.preview, c.inheritedFromModelKeys)}</div>
          <div class="field"><label>Idle timeout ms</label><input type="number" data-cfg="search.codex.idleTimeoutMs" value="${c.idleTimeoutMs}"></div>
          <div class="field"><label>Total timeout ms</label><input type="number" data-cfg="search.codex.totalTimeoutMs" value="${c.totalTimeoutMs}"></div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" data-test-tier="codex">Test</button>
        </div>`;
    } else if (tier === "agy") {
      const a = sc.agy;
      const agy = state.agy;
      const circuit = agy.circuit || {};
      const loginBits = agy.loggedIn
        ? `<span class="pill ok">${esc(agy.email || "logged in")}</span>
           <button type="button" class="btn sm danger" id="agy-logout-btn">Logout</button>`
        : `<button type="button" class="btn sm primary" id="agy-login-btn">Login</button>`;
      body = `
        <div class="btn-row">
          <span class="pill mono">${agy.binaryInstalled ? `v${esc(agy.version || "?")}` : "no binary"}</span>
          <button type="button" class="btn sm" id="agy-install-btn">${agy.binaryInstalled ? "Reinstall" : "Install"}</button>
          ${loginBits}
          <button type="button" class="btn sm" data-test-tier="agy">Test</button>
        </div>
        <div id="agy-login-panel" hidden></div>
        ${circuit.circuitOpen ? `
        <div class="btn-row">
          <span class="pill err">circuit: ${esc((circuit.circuitReason || "").slice(0, 80))}</span>
          <button type="button" class="btn sm danger" id="agy-reset-circuit-btn">Reset Circuit Breaker</button>
        </div>` : ""}
        ${circuit.cooldownUntil > Date.now() ? `
        <div class="btn-row"><span class="pill warn">cooldown until ${new Date(circuit.cooldownUntil).toLocaleTimeString()}</span>
        <button type="button" class="btn sm" id="agy-reset-circuit-btn2">Reset</button></div>` : ""}
        <div class="field-grid">
          <div class="field"><label>Min interval sec</label><input type="number" data-cfg="search.agy.minIntervalSec" value="${a.minIntervalSec}"></div>
          <div class="field"><label>Max per hour</label><input type="number" data-cfg="search.agy.maxPerHour" value="${a.maxPerHour}"></div>
        </div>`;
    } else if (tier === "perplexity") {
      const p = sc.perplexity;
      body = `
        <div class="field-grid">
          <div class="field full"><label>API Key</label>${keyInputHtml("search.perplexity.apiKey", p.hasApiKey, p.preview, p.inheritedFromEnv)}</div>
          <div class="field"><label>Context size</label>
            <select data-cfg="search.perplexity.defaultContextSize">
              ${["low", "medium", "high"].map((x) => `<option value="${x}"${p.defaultContextSize === x ? " selected" : ""}>${x}</option>`).join("")}
            </select></div>
          <div class="field"><label>Max results</label><input type="number" min="1" max="20" data-cfg="search.perplexity.defaultMaxResults" value="${p.defaultMaxResults}"></div>
        </div>
        <div class="btn-row"><button type="button" class="btn sm" data-test-tier="perplexity">Test</button></div>`;
    } else {
      const m = sc.magpie;
      body = `
        <div class="btn-row">
          <span class="pill ${m.useLocal ? "ok" : ""}">Local keyless ${m.useLocal ? "on" : "off"}</span>
          <button type="button" class="switch ${m.useLocal ? "on" : ""}" data-toggle-magpie="useLocal" aria-label="Local keyless"></button>
        </div>
        <div class="btn-row">
          <span class="pill ${m.useRemoteFallback ? "accent" : ""}">Remote fallback ${m.useRemoteFallback ? "on" : "off"}</span>
          <button type="button" class="switch ${m.useRemoteFallback ? "on" : ""}" data-toggle-magpie="useRemoteFallback" aria-label="Remote fallback"></button>
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" data-test-tier="magpie">Test Search</button>
        </div>
        <div class="key-row">
          <input type="text" class="mono-input" id="magpie-fetch-url" value="https://example.com" autocomplete="off">
          <button type="button" class="btn sm" id="test-fetch-btn">Test web_fetch</button>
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
              <button type="button" data-move="${tier}|-1" title="Move up">▲</button>
              <button type="button" data-move="${tier}|1" title="Move down">▼</button>
            </span>
            ${statusPill(tier)}
            <button type="button" class="switch ${enabled ? "on" : ""}" data-toggle-tier="${tier}" aria-label="enabled"></button>
          </div>
        </div>
        ${body}
      </div>`;
  }

  function renderAgyLoginPanel() {
    const panel = $("agy-login-panel");
    if (!panel) return;
    panel.hidden = false;
    panel.innerHTML = `
      <div class="login-panel">
        <div class="login-url">${esc(agyLoginUrl)}</div>
        <div class="btn-row">
          <a class="btn sm" href="${esc(agyLoginUrl)}" target="_blank" rel="noreferrer" style="text-decoration:none;display:inline-flex;align-items:center">Open</a>
          <button type="button" class="btn sm" id="agy-copy-url">Copy URL</button>
        </div>
        <div class="key-row">
          <input type="text" id="agy-code-input" class="mono-input" placeholder="Paste code or callback URL" autocomplete="off">
          <button type="button" class="btn sm primary" id="agy-login-submit">Submit</button>
          <button type="button" class="btn sm" id="agy-login-cancel">Cancel</button>
        </div>
      </div>`;
  }

  function renderTiers() {
    const order = state.config.search.order;
    $("tier-grid").innerHTML = order.map((tier, i) => tierCardHtml(tier, i)).join("");
    if (agyLoginUrl) renderAgyLoginPanel();
  }

  function renderImageSettings() {
    const im = state.config.image;
    $("image-settings").innerHTML = `
      <div class="tier-card">
        <div class="tier-head">
          <div class="tier-title"><span>Remote Gateway</span></div>
          ${im.hasApiKey || im.inheritedFromModelKeys ? `<span class="pill ok">ready</span>` : `<span class="pill warn">no key</span>`}
        </div>
        <div class="field-grid">
          <div class="field full"><label>Gateway URL override</label><input class="mono-input" data-cfg="image.baseUrl" value="${esc(im.baseUrl)}" placeholder="${esc(im.effectiveBaseUrl || "model-keys base")}"></div>
          <div class="field full"><label>Key override</label>${keyInputHtml("image.apiKey", im.hasApiKey, im.preview, im.inheritedFromModelKeys)}</div>
          <div class="field full"><label>Default model</label><input class="mono-input" data-cfg="image.defaultModel" value="${esc(im.defaultModel)}"></div>
          <div class="field"><label>Default size</label><input class="mono-input" data-cfg="image.defaultSize" value="${esc(im.defaultSize)}"></div>
          <div class="field"><label>Default quality</label>
            <select data-cfg="image.defaultQuality">
              ${["auto", "low", "medium", "high", "xhigh", "max"].map((x) => `<option value="${x}"${im.defaultQuality === x ? " selected" : ""}>${x}</option>`).join("")}
            </select></div>
        </div>
        <div class="btn-row"><button type="button" class="btn sm primary" id="image-save-btn">Save</button></div>
      </div>`;
  }

  function renderGeminiSettings() {
    const g = state.config.geminiApi;
    const st = state.geminiApi || {};
    const caps = ["generate", "image", "tts", "music", "video", "analyze", "transcribe", "agent", "files", "models", "voices", "manage"];
    const keyRows = (g.keyPreviews || []).map((p, i) => `<span class="pill ok mono">#${i + 1} ${esc(p)}</span>`).join(" ");
    $("gemini-settings").innerHTML = `
      <div class="tier-card">
        <div class="tier-head">
          <div class="tier-title"><span>gemini-api CLI</span></div>
          ${st.binaryInstalled ? `<span class="pill ok mono">v${esc(st.version || "?")}</span>` : `<span class="pill warn">not installed</span>`}
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" id="gemini-install-btn">${st.binaryInstalled ? "Reinstall" : "Install"} v0.6.0</button>
          <button type="button" class="btn sm" id="gemini-test-btn">Test (models list)</button>
        </div>
        <div class="field-grid">
          <div class="field full"><label>API Keys (${g.keyCount || 0}${g.inheritedFromEnv ? " · env fallback" : ""})</label>
            <div class="btn-row" style="margin-bottom:4px">${keyRows || `<span class="pill muted">no keys</span>`}</div>
            <div class="key-row">
              <input type="password" class="mono-input" id="gemini-key-input" placeholder="AIza…" autocomplete="off">
              <button type="button" class="btn sm" id="gemini-key-add">Add</button>
              <button type="button" class="btn sm" id="gemini-key-replace">Replace all</button>
              ${(g.keyCount || 0) > 0 ? `<button type="button" class="btn sm danger" id="gemini-key-clear">Clear</button>` : ""}
            </div>
          </div>
          <div class="field"><label>Default model</label><input class="mono-input" data-cfg="geminiApi.defaultModel" value="${esc(g.defaultModel)}" placeholder="CLI default"></div>
          <div class="field"><label>Timeout ms</label><input type="number" data-cfg="geminiApi.timeoutMs" value="${g.timeoutMs}"></div>
        </div>
        <div class="btn-row"><button type="button" class="btn sm primary" id="gemini-save-btn">Save</button></div>
        <div class="cap-pills">${caps.map((c) => `<span class="pill">${c}</span>`).join("")}</div>
        <div id="gemini-test-result" class="result-drawer" hidden></div>
      </div>`;
  }

  function renderActivity() {
    const rows = (state.activity || []).map((a) => `
      <tr>
        <td class="mono muted">${relTime(a.ts)}</td>
        <td class="mono">${esc(a.server)}</td>
        <td class="mono">${esc(a.tool)}</td>
        <td>${esc(a.backend)}</td>
        <td class="num mono">${a.durationMs}ms</td>
        <td>${a.ok ? `<span class="pill ok">ok</span>` : `<span class="pill err">err</span>`}</td>
        <td class="muted" style="white-space:normal;max-width:420px;overflow:hidden;text-overflow:ellipsis">${esc((a.summary || "").slice(0, 140))}</td>
      </tr>`).join("");
    $("activity-table").innerHTML = rows
      ? `<table><thead><tr><th>Time</th><th>Server</th><th>Tool</th><th>Backend</th><th>Duration</th><th>Status</th><th>Summary</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="empty">No activity yet</div>`;
  }

  function renderAll() {
    if (!state) return;
    renderTiers();
    renderImageSettings();
    renderGeminiSettings();
    renderActivity();
  }

  function showResult(el, html) {
    el.hidden = false;
    el.innerHTML = html;
  }

  async function runSearchTest(query, backend, targetEl) {
    targetEl.hidden = false;
    targetEl.innerHTML = `<span class="muted">Running…</span>`;
    try {
      const r = await api("api/ui/test/search", {
        method: "POST",
        body: JSON.stringify({ query, backend }),
      });
      if (r.error) {
        showResult(targetEl, `<span class="pill err">error</span><pre>${esc(r.error)}</pre>`);
        return;
      }
      const srcs = (r.sources || []).map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noreferrer">${esc(s.title || s.url)}</a>`).join("<br>");
      const trace = (r.trace || []).map((t) => `${t.tier}${t.skipped ? "⊘" : "✓"}${t.reason ? ` (${esc(t.reason.slice(0, 60))})` : ""}`).join(" → ");
      showResult(targetEl, `
        <div class="btn-row"><span class="pill accent">${esc(r.tier)}</span><span class="pill mono">${r.elapsedMs}ms</span><span class="muted" style="font-size:11px">${trace}</span></div>
        <pre>${esc(r.answer || "")}</pre>
        ${srcs ? `<div>${srcs}</div>` : ""}`);
    } catch (err) {
      showResult(targetEl, `<span class="pill err">error</span><pre>${esc(err.message)}</pre>`);
    }
  }

  function bindEvents() {
    $("refresh-btn").addEventListener("click", refresh);

    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        activeTab = tab.dataset.tab;
        document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === tab));
        for (const [panel, name] of [["panel-search", "search"], ["panel-image", "image"], ["panel-gemini", "gemini"], ["panel-activity", "activity"]]) {
          $(panel).hidden = name !== activeTab;
        }
      });
    });

    $("test-search-btn").addEventListener("click", () => {
      const q = $("test-query").value.trim();
      if (!q) return;
      runSearchTest(q, $("test-backend").value, $("search-result"));
    });
    $("test-query").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("test-search-btn").click();
    });

    $("test-image-btn").addEventListener("click", async () => {
      const prompt = $("test-image-prompt").value.trim();
      if (!prompt) return;
      const el = $("image-result");
      el.hidden = false;
      el.innerHTML = `<span class="muted">Generating…</span>`;
      try {
        const r = await api("api/ui/test/image", {
          method: "POST",
          body: JSON.stringify({ prompt }),
        });
        if (r.error) {
          showResult(el, `<span class="pill err">error</span><pre>${esc(r.error)}</pre>`);
          return;
        }
        const imgs = (r.images || []).map((img) => `
          <div><img class="preview" src="${esc(img.url)}" alt=""><br><a href="${esc(img.url)}" target="_blank" rel="noreferrer">${esc(img.url)}</a></div>`).join("");
        showResult(el, `
          <div class="btn-row"><span class="pill accent">${esc(r.model || "")}</span><span class="pill mono">${r.elapsedMs}ms</span></div>
          ${imgs}`);
      } catch (err) {
        showResult(el, `<span class="pill err">error</span><pre>${esc(err.message)}</pre>`);
      }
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
      } else if (el.dataset.testTier) {
        const q = $("test-query").value.trim() || "today's news";
        runSearchTest(q, el.dataset.testTier, $("search-result"));
      } else if (el.dataset.keySave) {
        const path = el.dataset.keySave;
        const input = document.querySelector(`input[data-key-path="${CSS.escape(path)}"]`);
        const value = input?.value || "";
        if (!value) return toast("Empty key", true);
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
      } else if (el.id === "agy-install-btn") {
        el.disabled = true;
        el.textContent = "Installing…";
        try {
          await api("api/ui/agy/install", { method: "POST", body: "{}" });
          toast("agy installed");
          refresh();
        } catch (err) {
          toast(err.message, true);
          el.disabled = false;
          el.textContent = "Install";
        }
      } else if (el.id === "agy-login-btn") {
        const panel = $("agy-login-panel");
        panel.hidden = false;
        panel.innerHTML = `<span class="muted">Starting login…</span>`;
        try {
          const r = await api("api/ui/agy/login/start", { method: "POST", body: "{}" });
          agyLoginUrl = r.url;
          renderAgyLoginPanel();
        } catch (err) {
          panel.innerHTML = `<span class="pill err">${esc(err.message)}</span>`;
        }
      } else if (el.id === "agy-copy-url") {
        if (agyLoginUrl) {
          navigator.clipboard?.writeText(agyLoginUrl).then(() => toast("Copied"));
        }
      } else if (el.id === "agy-login-submit") {
        const code = $("agy-code-input")?.value.trim();
        if (!code) return;
        el.disabled = true;
        try {
          await api("api/ui/agy/login/finish", { method: "POST", body: JSON.stringify({ code }) });
          agyLoginUrl = null;
          toast("Login complete");
          refresh();
        } catch (err) {
          toast(err.message, true);
          el.disabled = false;
        }
      } else if (el.id === "agy-login-cancel") {
        agyLoginUrl = null;
        await api("api/ui/agy/login/cancel", { method: "POST", body: "{}" }).catch(() => {});
        $("agy-login-panel").hidden = true;
      } else if (el.id === "agy-logout-btn") {
        agyLoginUrl = null;
        await api("api/ui/agy/logout", { method: "POST", body: "{}" }).catch((err) => toast(err.message, true));
        refresh();
      } else if (el.id === "agy-reset-circuit-btn" || el.id === "agy-reset-circuit-btn2") {
        await api("api/ui/agy/reset-circuit", { method: "POST", body: "{}" }).catch((err) => toast(err.message, true));
        refresh();
      } else if (el.id === "test-fetch-btn") {
        const url = document.getElementById("magpie-fetch-url")?.value.trim();
        if (!url) return;
        const el2 = $("search-result");
        el2.hidden = false;
        el2.innerHTML = `<span class="muted">Fetching…</span>`;
        try {
          const r = await api("api/ui/test/fetch", { method: "POST", body: JSON.stringify({ url }) });
          if (r.error) {
            showResult(el2, `<span class="pill err">error</span><pre>${esc(r.error)}</pre>`);
          } else {
            showResult(el2, `<div class="btn-row"><span class="pill accent">${esc(r.via)}</span><span class="pill mono">${r.elapsedMs}ms</span></div><pre>${esc(r.text || "")}</pre>`);
          }
        } catch (err) {
          showResult(el2, `<span class="pill err">error</span><pre>${esc(err.message)}</pre>`);
        }
      } else if (el.id === "gemini-install-btn") {
        el.disabled = true;
        el.textContent = "Installing…";
        try {
          await api("api/ui/gemini-api/install", { method: "POST", body: "{}" });
          toast("gemini-api installed");
          refresh();
        } catch (err) {
          toast(err.message, true);
          refresh();
        }
      } else if (el.id === "gemini-test-btn") {
        const out = $("gemini-test-result");
        out.hidden = false;
        out.innerHTML = `<span class="muted">Running…</span>`;
        try {
          const r = await api("api/ui/test/gemini-api", { method: "POST", body: "{}" });
          if (r.error) {
            showResult(out, `<span class="pill err">error</span><pre>${esc(r.error)}</pre>`);
          } else {
            showResult(out, `<div class="btn-row"><span class="pill ok">ok</span><span class="pill mono">${r.elapsedMs}ms</span><span class="pill">~${r.modelCount} models</span></div><pre>${esc(r.preview || "")}</pre>`);
          }
        } catch (err) {
          showResult(out, `<span class="pill err">error</span><pre>${esc(err.message)}</pre>`);
        }
      } else if (el.id === "gemini-key-add" || el.id === "gemini-key-replace") {
        const input = $("gemini-key-input");
        const keys = (input?.value || "").split(/[\s,]+/).map((k) => k.trim()).filter(Boolean);
        if (keys.length === 0) return toast("Empty key", true);
        try {
          if (el.id === "gemini-key-replace") {
            await saveConfig({ geminiApi: { apiKeys: keys } });
          } else {
            await saveConfig({ geminiApi: { apiKeysAdd: keys } });
          }
          if (input) input.value = "";
        } catch (err) {
          toast(err.message, true);
        }
      } else if (el.id === "gemini-key-clear") {
        saveConfig({ geminiApi: { apiKeys: [] } }).catch((err) => toast(err.message, true));
      } else if (el.id === "gemini-save-btn" || el.id === "image-save-btn") {
        flushPendingInputs();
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

  function flushPendingInputs() {
    const panel = { search: "panel-search", image: "panel-image", gemini: "panel-gemini", activity: "panel-activity" }[activeTab];
    const scope = panel ? document.getElementById(panel) : document;
    const patch = {};
    let count = 0;
    (scope || document).querySelectorAll("[data-cfg]").forEach((input) => {
      const pathParts = input.dataset.cfg.split(".");
      let value = input.value;
      if (input.type === "number") {
        value = Number(value);
        if (!Number.isFinite(value)) return;
      }
      let cur = patch;
      for (let i = 0; i < pathParts.length - 1; i++) {
        cur[pathParts[i]] = cur[pathParts[i]] || {};
        cur = cur[pathParts[i]];
      }
      cur[pathParts[pathParts.length - 1]] = value;
      count++;
    });
    if (count === 0) return;
    saveConfig(patch).catch((err) => toast(err.message, true));
  }

  async function boot() {
    const qs = new URLSearchParams(location.search);
    const themeParam = qs.get("theme");
    if (themeParam === "dark" || themeParam === "light") {
      document.documentElement.dataset.theme = themeParam;
      document.documentElement.style.colorScheme = themeParam;
    }
    if (window.magpie?.ready) {
      try {
        await window.magpie.ready;
      } catch {}
    }
    serviceBase = new URL("./", location.href).href;
    bindEvents();
    await refresh();
    refreshTimer = setInterval(() => {
      if (activeTab === "activity") refresh();
    }, 8000);
  }

  boot();
})();
