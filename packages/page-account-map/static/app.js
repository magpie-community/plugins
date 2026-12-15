(() => {
  const API_KEY = window.__KEY__ || "";
  const I18N = window.__BILLING_I18N__;
  const t = (key, vars) => (I18N ? I18N.t(key, vars) : key);

  const CURRENCIES = ["USD", "CNY", "EUR", "GBP", "JPY", "HKD", "TRY"];
  const CURRENCY_SYMBOLS = {
    USD: "$",
    CNY: "¥",
    EUR: "€",
    GBP: "£",
    JPY: "¥",
    HKD: "HK$",
    TRY: "₺",
  };
  const DEFAULT_RATES_TO_CNY = {
    CNY: 1,
    USD: 7.2,
    EUR: 7.8,
    GBP: 9.1,
    JPY: 0.048,
    HKD: 0.92,
    TRY: 0.135,
  };

  const state = {
    data: null,
    view: "cards",
    channel: "all",
    product: "all",
    activeOnly: true,
    search: "",
    privacy: false,
    userLangOverride: false,
    pinnedNodeId: null,
    hoveredNodeId: null,
    drawerTarget: null,
    editor: null, // { kind, id, preset, deleteArmed }
    alertsCollapsed: false,
    alertsExpanded: false,
    tlRange: "auto", // "auto" | "3m" | "6m" | "1y" | "3y" | "all"
    tlEffectiveRange: "3m",
    tlOffsetMonths: 0,
    tlColorBy: "payment", // "payment" | "region"
    tlStatus: "all", // "all" | "paid" | "trial" | "stopped"
    tlHighlightKey: null,
    tlSegMeta: [],
  };

  const ICONS = {
    card: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.8"><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="2"/><path d="M1.75 6.5h12.5M4.5 10h2.5"/></svg>`,
    wallet: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.8"><path d="M2.25 4.5A1.75 1.75 0 0 1 4 2.75h8.25A1.5 1.5 0 0 1 13.75 4.25v7.5a1.5 1.5 0 0 1-1.5 1.5H4a1.75 1.75 0 0 1-1.75-1.75v-7Z"/><path d="M10.25 8h3.5"/></svg>`,
    phone: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.8"><rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.75"/><path d="M7 11.75h2"/></svg>`,
    calendar: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.8"><rect x="2.25" y="3.25" width="11.5" height="10.5" rx="2"/><path d="M5.25 1.75v2.5M10.75 1.75v2.5M2.25 6.75h11.5"/></svg>`,
    mail: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.75"><rect x="2" y="3.5" width="12" height="9" rx="1.75"/><path d="m2.5 4.5 5.5 4 5.5-4"/></svg>`,
    receipt: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.8"><path d="M3.5 2.25h9v11.5l-1.8-1.2-1.8 1.2-1.8-1.2-1.8 1.2-1.8-1.2V2.25Z"/><path d="M5.75 6h4.5M5.75 8.75h3"/></svg>`,
    timeline: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.8"><path d="M2.5 4.5h6M5.5 8h8M3.5 11.5h7"/></svg>`,
    warn: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="flex:none"><path d="M8 2.25 14 13H2L8 2.25Z"/><path d="M8 6.5v3M8 11.25h.01"/></svg>`,
  };

  const PRODUCT_MARKS = {
    claude: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 2.2v11.6M2.2 8h11.6M3.9 3.9l8.2 8.2M12.1 3.9l-8.2 8.2"/></svg>`,
    agy: `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1.6 9.8 6.2 14.4 8 9.8 9.8 8 14.4 6.2 9.8 1.6 8 6.2 6.2Z"/></svg>`,
    gemini: `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1.6 9.8 6.2 14.4 8 9.8 9.8 8 14.4 6.2 9.8 1.6 8 6.2 6.2Z"/></svg>`,
    openai: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><polygon points="8,1.8 13.4,4.9 13.4,11.1 8,14.2 2.6,11.1 2.6,4.9"/><circle cx="8" cy="8" r="2.2"/></svg>`,
    copilot: "CP",
    cursor: "Cu",
    grok: "Gk",
    kiro: "Ki",
    deepseek: "DS",
    openrouter: "OR",
    zed: "Zd",
    devin: "Dv",
    factory: "Fa",
    zcode: "ZC",
    qoder: "Qd",
    other: "AI",
  };

  const CHANNEL_ORDER = [
    "apple",
    "apple-us",
    "apple-tr",
    "apple-other",
    "google-play",
    "direct",
    "paypal",
    "other",
  ];

  const CHANNEL_BADGE_CLS = {
    apple: "badge-apple",
    "apple-us": "badge-apple-us",
    "apple-tr": "badge-apple-tr",
    "apple-other": "badge-apple-other",
    "google-play": "badge-google-play",
    direct: "badge-direct",
    paypal: "badge-paypal",
    other: "badge-subtle",
  };

  const KNOWN_PRODUCTS = {
    claude: { label: "Claude", short: "Claude", cls: "badge-claude" },
    openai: { label: "OpenAI", short: "OpenAI", cls: "badge-openai" },
    gemini: { label: "Gemini", short: "Gemini", cls: "badge-agy" },
    agy: { label: "Antigravity (AGY)", short: "AGY", cls: "badge-agy" },
    cursor: { label: "Cursor", short: "Cursor", cls: "badge-direct" },
    copilot: { label: "GitHub Copilot", short: "Copilot", cls: "badge-apple-us" },
    grok: { label: "Grok", short: "Grok", cls: "badge-subtle" },
    kiro: { label: "Kiro", short: "Kiro", cls: "badge-subtle" },
    deepseek: { label: "DeepSeek", short: "DeepSeek", cls: "badge-apple-us" },
    openrouter: { label: "OpenRouter", short: "OpenRouter", cls: "badge-direct" },
    zed: { label: "Zed", short: "Zed", cls: "badge-subtle" },
    devin: { label: "Devin", short: "Devin", cls: "badge-subtle" },
    factory: { label: "Factory", short: "Factory", cls: "badge-subtle" },
    zcode: { label: "ZCode", short: "ZCode", cls: "badge-subtle" },
    qoder: { label: "Qoder", short: "Qoder", cls: "badge-subtle" },
    other: { label: null, short: null, cls: "badge-subtle" },
  };

  const MAINTAINER_STATUS_KEYS = ["active", "warning", "locked", "idle", "archived"];
  const SERVICE_STATUS_KEYS = ["active", "cancelled", "free", "paused", "banned", "deleted"];
  const CYCLE_KEYS = ["monthly", "quarterly", "yearly", "weekly", "payg", "trial", "one-time"];
  const TX_STATUS_KEYS = ["paid", "trial", "refunding", "refunded", "cancelled"];
  const DEVICE_TYPE_KEYS = ["phone", "cloud-phone", "desktop", "browser", "other"];
  const DEVICE_STATUS_KEYS = ["active", "idle", "offline", "retired"];

  const $ = (sel) => document.querySelector(sel);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getChannelMeta(ch) {
    const key = CHANNEL_BADGE_CLS[ch] ? ch : "other";
    return {
      key,
      label: t(`ch.${key}`),
      short: t(`ch.${key}.short`),
      cls: CHANNEL_BADGE_CLS[key] || "badge-subtle",
    };
  }

  function getProductMeta(slug) {
    const raw = String(slug || "").trim().toLowerCase() || "other";
    const known = KNOWN_PRODUCTS[raw];
    if (known) {
      const label = known.label || t("ch.other.short");
      const short = known.short || label;
      return { slug: raw, label, short, cls: known.cls };
    }
    const pretty = raw
      .split("-")
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
    return { slug: raw, label: pretty || raw, short: pretty || raw, cls: "badge-subtle" };
  }

  function getProductMark(slug) {
    const raw = String(slug || "").trim().toLowerCase() || "other";
    if (PRODUCT_MARKS[raw]) return PRODUCT_MARKS[raw];
    return esc(raw.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "AI");
  }

  function normalizeProductSlug(raw, fallback = "other") {
    const s = String(raw ?? "")
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32);
    return s || fallback;
  }

  function inferProductFromProvider(provider) {
    const p = String(provider || "").trim().toLowerCase();
    if (!p) return "other";
    if (p.includes("claude") || p.includes("anthropic")) return "claude";
    if (p.includes("agy") || p.includes("antigravity")) return "agy";
    if (p.includes("codex") || p.includes("openai") || p.includes("chatgpt")) return "openai";
    if (p.includes("gemini")) return "gemini";
    if (p.includes("copilot")) return "copilot";
    if (p.includes("cursor")) return "cursor";
    if (p.includes("grok") || p === "xai") return "grok";
    if (p.includes("kiro")) return "kiro";
    if (p.includes("deepseek")) return "deepseek";
    if (p.includes("openrouter")) return "openrouter";
    if (p.includes("zed")) return "zed";
    if (p.includes("devin")) return "devin";
    if (p.includes("factory")) return "factory";
    if (p.includes("zcode") || p.includes("bigmodel")) return "zcode";
    if (p.includes("qoder")) return "qoder";
    return normalizeProductSlug(p, "other");
  }

  function getDisplayCurrency() {
    const cur = String(
      state.data?.summary?.displayCurrency || state.data?.settings?.displayCurrency || "CNY",
    ).toUpperCase();
    return CURRENCIES.includes(cur) ? cur : "CNY";
  }

  function getRates() {
    return { ...DEFAULT_RATES_TO_CNY, ...(state.data?.settings?.ratesToCny || {}) };
  }

  function convertCurrency(amount, fromCur, toCur, rates = getRates()) {
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return null;
    const from = String(fromCur || "USD").toUpperCase();
    const to = String(toCur || "CNY").toUpperCase();
    const n = Number(amount);
    if (from === to) return n;
    const fromRate = from === "CNY" ? 1 : rates?.[from] ?? DEFAULT_RATES_TO_CNY[from];
    const toRate = to === "CNY" ? 1 : rates?.[to] ?? DEFAULT_RATES_TO_CNY[to];
    if (!fromRate || !toRate) return null;
    return (n * fromRate) / toRate;
  }

  function formatDisplayMoney(amount, currency = getDisplayCurrency()) {
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "";
    const cur = String(currency || "CNY").toUpperCase();
    const sym = CURRENCY_SYMBOLS[cur] || `${cur} `;
    const n = Number(amount);
    if (["CNY", "JPY", "TRY"].includes(cur)) {
      return `${sym}${Math.round(n).toLocaleString("en-US")}`;
    }
    const formatted = Number.isInteger(n)
      ? n.toLocaleString("en-US")
      : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${sym}${formatted}`;
  }

  function formatServicePrice(svc) {
    if (!svc) return "";
    if (svc.priceKind === "payg") {
      return svc.price !== null && svc.price > 0 ? svc.priceText : t("price.payg");
    }
    if (svc.priceKind === "trial") return t("price.trial");
    if (svc.priceKind === "free") return t("price.free");
    return svc.priceText || "";
  }

  function formatAlertText(alert) {
    if (!alert) return "";
    if (alert.code) {
      const translated = t(`alert.${alert.code}`, alert.params || {});
      if (translated && translated !== `alert.${alert.code}`) return translated;
    }
    return alert.title || "";
  }

  function fmtWhen(daysUntil) {
    if (daysUntil === null || daysUntil === undefined) return "";
    return daysUntil === 0 ? t("cards.today") : t("cards.inDays", { n: daysUntil });
  }

  // 续费日：月付显示「每月 N 日」，季付、年付、周付等显示服务端推算的下一次续费日期
  function renewDateLabel(x) {
    if (x?.renewsMonthly) return t("ops.dayLabel", { day: x.renewDay });
    return x?.renewsOn || "";
  }

  function renewWhenText(s) {
    if (s.daysUntilRenew === null || s.daysUntilRenew === undefined) return "";
    const when = fmtWhen(s.daysUntilRenew);
    return s.renewsMonthly
      ? t("cards.renewMonthly", { day: s.renewDay, when })
      : t("cards.renewOnDate", { date: s.renewsOn, when });
  }

  // 额度窗口：只有百分比读数才显示「剩 N%」。重置后未读取、只有文字、不限量和余额类窗口另行显示，
  // 不能当成剩 100%（这些窗口的 used / remaining 已由服务端置为 null）。
  function quotaWindowView(w) {
    if (!w) return { pct: null, label: "" };
    if (w.notReadSince) return { pct: null, label: t("cards.quotaUnread") };
    if (w.unlimited) return { pct: null, label: t("cards.quotaUnlimited") };
    if (w.text || (w.balance !== null && w.balance !== undefined)) {
      const fallback = w.balance !== null && w.balance !== undefined ? `${w.balance}${w.unit ? ` ${w.unit}` : ""}` : "";
      return { pct: null, label: w.display || fallback };
    }
    let rem = null;
    if (typeof w.remaining === "number") rem = w.remaining;
    else if (typeof w.used === "number") rem = 100 - w.used;
    if (rem === null) return { pct: null, label: "" };
    rem = Math.max(0, Math.min(100, Math.round(rem)));
    return { pct: rem, label: t("cards.quotaLeft", { rem }) };
  }

  // =========================================================================
  // Magpie host bridge (theme + language synchronization)
  // =========================================================================
  function syncLangButton() {
    const btn = $("#btnLang");
    if (btn && I18N) {
      btn.textContent = I18N.getLang() === "zh" ? "EN" : "中文";
    }
    const privLbl = $("#btnPrivacyLabel");
    if (privLbl) {
      privLbl.textContent = state.privacy ? t("action.privacyOn") : t("action.privacy");
    }
  }

  function applyLanguage(nextLang, fromUser = false) {
    if (!I18N) return;
    if (fromUser) state.userLangOverride = true;
    I18N.setLang(nextLang);
    syncLangButton();
    if (state.data) {
      renderMain();
      if (state.drawerTarget) openDrawer(state.drawerTarget.type, state.drawerTarget.id);
      if (state.editor && !$("#editorModal").hidden) {
        openEditor(state.editor.kind, state.editor.id, state.editor.preset);
      }
    }
  }

  function applyMagpieTheme(data) {
    if (!data || typeof data !== "object") return;
    const root = document.documentElement;
    if (typeof data.dark === "boolean") {
      root.dataset.theme = data.dark ? "dark" : "light";
    }
    if (data.wall) root.dataset.wall = "1";
    else delete root.dataset.wall;
    const tokens = data.tokens && typeof data.tokens === "object" ? data.tokens : null;
    if (tokens) {
      const allowed = [
        "bg", "card", "pane", "fg", "fg-2", "muted", "faint", "line",
        "accent", "accent-soft", "accent-fg", "green", "red", "amber", "font", "code",
      ];
      for (const k of allowed) {
        if (typeof tokens[k] === "string" && tokens[k].trim()) {
          root.style.setProperty(`--${k}`, tokens[k].trim());
        }
      }
    }
    if (typeof data.lang === "string" && data.lang && !state.userLangOverride && I18N) {
      const normalized = I18N.normalizeLang(data.lang);
      if (normalized && normalized !== I18N.getLang()) {
        applyLanguage(normalized, false);
      }
    }
  }

  function initMagpieThemeBridge() {
    if (window.parent === window) return;
    window.addEventListener("message", (ev) => {
      const msg = ev.data;
      if (!msg || msg.magpie !== 1) return;
      if (msg.event === "theme" && msg.data) {
        applyMagpieTheme(msg.data);
      } else if (msg.id === "billing_theme_init" && msg.result) {
        applyMagpieTheme(msg.result);
      }
    });
    try {
      window.parent.postMessage({ magpie: 1, id: "billing_theme_init", method: "hello" }, "*");
    } catch {
      // ignore cross-origin restriction when embedded outside Magpie
    }
  }

  if (I18N) {
    I18N.setLang(I18N.getLang());
    syncLangButton();
  }
  initMagpieThemeBridge();

  function maskText(str) {
    const s = String(str || "");
    if (!state.privacy || !s) return s;
    if (s.includes("@")) {
      const [local, domain] = s.split("@");
      const keep = local.length <= 3 ? local.slice(0, 1) : local.slice(0, 3);
      return `${keep}***@${domain}`;
    }
    const keep = s.length <= 3 ? s.slice(0, 1) : s.slice(0, 3);
    return `${keep}***`;
  }

  function maskInlineEmails(str) {
    const s = String(str || "");
    if (!state.privacy || !s) return s;
    return s.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+/g, (m) => maskText(m));
  }

  function fmtTime(iso) {
    if (!iso) return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtCountdown(iso) {
    if (!iso) return "";
    const diffMs = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(diffMs)) return "";
    if (diffMs <= 0) return t("cards.expired");
    const mins = Math.round(diffMs / 60000);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    if (hrs < 48) return remM ? `${hrs}h${remM}m` : `${hrs}h`;
    return `${Math.floor(hrs / 24)}d${hrs % 24}h`;
  }

  function statusCls(status) {
    if (status === "active" || status === "paid") return "badge-ok";
    if (status === "locked" || status === "banned" || status === "deleted") return "badge-bad";
    if (status === "warning" || status === "cancelled" || status === "refunding" || status === "trial") {
      return "badge-warn";
    }
    return "badge-subtle";
  }

  let toastTimer = null;
  function showToast(msg, kind = "ok", durationMs = 3000) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = `toast ${kind}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, durationMs);
  }

  function renderSessionExpiredBanner() {
    const main = $("#mainView");
    if (!main) return;
    main.innerHTML = `
      <div class="empty-box" style="display:flex;flex-direction:column;align-items:center;gap:10px;padding:34px 20px">
        <span style="color:var(--red);font-weight:550">${esc(t("app.sessionExpired"))}</span>
        <button class="btn btn-primary" id="btnReloadPage" type="button">${esc(t("app.reload"))}</button>
      </div>
    `;
  }

  async function apiFetch(path, opts = {}) {
    const headers = { ...(opts.headers || {}), "X-Plugin-Key": API_KEY };
    if (opts.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = data.code || "";
      if (res.status === 401) {
        showToast(t("app.sessionExpired"), "bad", 6000);
      }
      throw err;
    }
    return data;
  }

  function effectiveActiveOnly() {
    return !state.data?.scope?.active && state.activeOnly;
  }

  function hasExplicitFilter() {
    return state.channel !== "all" || state.product !== "all" || state.search.trim() !== "";
  }

  // =========================================================================
  // Dynamic channel & product filters (data-driven for universal plugins)
  // =========================================================================
  function getDynamicProductBuckets(d) {
    const counts = new Map();
    for (const s of d?.services || []) {
      const p = s.product || "other";
      counts.set(p, (counts.get(p) || 0) + 1);
    }
    for (const tx of d?.transactions || []) {
      const p = tx.product || "other";
      if (!counts.has(p)) counts.set(p, 0);
    }
    const knownKeys = Object.keys(KNOWN_PRODUCTS);
    const ordered = [...counts.keys()].sort((a, b) => {
      const diff = (counts.get(b) || 0) - (counts.get(a) || 0);
      if (diff !== 0) return diff;
      const ai = knownKeys.indexOf(a);
      const bi = knownKeys.indexOf(b);
      if (ai >= 0 || bi >= 0) return (ai >= 0 ? ai : 99) - (bi >= 0 ? bi : 99);
      return a.localeCompare(b);
    });
    const maxDirect = 6;
    const visible = ordered.slice(0, maxDirect);
    const overflow = new Set(ordered.slice(maxDirect));
    return { visible, overflow };
  }

  function renderDynamicFilters() {
    const d = state.data;
    if (!d) return;

    // 1. Dynamic Channel pills
    const chSet = new Set();
    for (const m of d.maintainers || []) {
      if (m.channel) chSet.add(m.channel);
    }
    const hasDirectCards = (d.unmatchedServices || []).some((s) => (s.cards || []).length > 0);
    if (hasDirectCards) chSet.add("direct");

    const channels = CHANNEL_ORDER.filter((ch) => chSet.has(ch));
    const hasAlerts = (d.alerts || []).length > 0 || state.channel === "alert";

    const validChannels = new Set(["all", ...channels, ...(hasAlerts ? ["alert"] : [])]);
    if (!validChannels.has(state.channel)) state.channel = "all";

    const chPills = [
      `<button class="pill opt ${state.channel === "all" ? "active" : ""}" data-channel="all" type="button">${esc(t("filter.allChannels"))}</button>`,
      ...channels.map((ch) => {
        const meta = getChannelMeta(ch);
        return `<button class="pill opt ${state.channel === ch ? "active" : ""}" data-channel="${esc(ch)}" type="button">${esc(meta.short)}</button>`;
      }),
      ...(hasAlerts
        ? [`<button class="pill opt ${state.channel === "alert" ? "active" : ""}" data-channel="alert" type="button">${esc(t("filter.alertsOnly"))}</button>`]
        : []),
    ];
    const chEl = $("#channelFilter");
    if (chEl) chEl.innerHTML = chPills.join("");

    // 2. Dynamic Product pills
    const { visible, overflow } = getDynamicProductBuckets(d);
    const validProducts = new Set(["all", ...visible, ...(overflow.size > 0 ? ["__other__"] : [])]);
    if (!validProducts.has(state.product)) state.product = "all";

    const prodPills = [
      `<button class="pill opt ${state.product === "all" ? "active" : ""}" data-product="all" type="button">${esc(t("filter.allProducts"))}</button>`,
      ...visible.map((p) => {
        const meta = getProductMeta(p);
        return `<button class="pill opt ${state.product === p ? "active" : ""}" data-product="${esc(p)}" type="button">${esc(meta.short)}</button>`;
      }),
      ...(overflow.size > 0
        ? [`<button class="pill opt ${state.product === "__other__" ? "active" : ""}" data-product="__other__" type="button">${esc(t("ch.other.short"))}</button>`]
        : []),
    ];
    const prodEl = $("#productFilter");
    if (prodEl) prodEl.innerHTML = prodPills.join("");
  }

  function syncControlStates() {
    document.querySelectorAll("#viewTabs .tab").forEach((el) => {
      const on = el.dataset.view === state.view;
      el.classList.toggle("active", on);
      el.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll("#channelFilter .pill").forEach((el) => {
      el.classList.toggle("active", el.dataset.channel === state.channel);
    });
    document.querySelectorAll("#productFilter .pill").forEach((el) => {
      el.classList.toggle("active", el.dataset.product === state.product);
    });
    const searchEl = $("#searchInput");
    if (searchEl && searchEl.value !== state.search) {
      searchEl.value = state.search;
    }
    const chkActive = $("#chkActiveOnly");
    if (chkActive) chkActive.checked = state.activeOnly;
    syncLangButton();
  }

  function resetFilters() {
    state.channel = "all";
    state.product = "all";
    state.search = "";
    state.tlStatus = "all";
    state.tlHighlightKey = null;
    syncControlStates();
    renderMain();
  }

  function matchesSearch(text) {
    const q = state.search.trim().toLowerCase();
    if (!q) return true;
    return String(text || "").toLowerCase().includes(q);
  }

  function matchProductFilter(product) {
    if (state.product === "all") return true;
    if (state.product === "__other__") {
      const { visible } = getDynamicProductBuckets(state.data);
      return !visible.includes(product);
    }
    return product === state.product;
  }

  function getMaintainerSelfBlob(m) {
    return [
      m.email,
      m.label,
      m.region,
      m.alertText,
      m.deviceLabel,
      ...(m.cards || []).map((c) => `${c.name} ${c.brand || ""} ${c.last4}`),
      ...(m.devices || []).map((d) => `${d.name} ${d.serial}`),
      ...(m.notes || []).map((n) => n.text),
    ].join(" ");
  }

  function getServiceSelfBlob(s) {
    return [
      s.email,
      s.product,
      getProductMeta(s.product).label,
      s.plan,
      s.maintainerEmail,
      s.magpie?.alias || "",
      s.magpie?.user || "",
      s.primaryEmail,
      s.loginLocation,
      s.usageTag,
      s.alertText,
      s.note,
      ...(s.cards || []).map((c) => `${c.name} ${c.brand || ""} ${c.last4}`),
      ...(s.devices || []).map((d) => `${d.name} ${d.serial}`),
    ].join(" ");
  }

  function getServiceEffectiveChannel(s, m) {
    if (m?.channel) return m.channel;
    if (s.maintainerChannel) return s.maintainerChannel;
    if ((s.cards || []).length > 0) return "direct";
    return "";
  }

  function getVisibleServicesForMaintainer(m) {
    const activeOnly = effectiveActiveOnly();
    const q = state.search.trim();
    const mSelfMatched = !q || matchesSearch(getMaintainerSelfBlob(m));
    return (m.services || []).filter((s) => {
      if (!matchProductFilter(s.product)) return false;
      if (activeOnly && s.status !== "active" && s.status !== "cancelled" && !s.magpie && m.services.length > 1) {
        return false;
      }
      if (!mSelfMatched && !matchesSearch(getServiceSelfBlob(s))) {
        return false;
      }
      return true;
    });
  }

  function filterMaintainers() {
    const all = state.data?.maintainers || [];
    const activeOnly = effectiveActiveOnly();
    return all.filter((m) => {
      if (state.channel === "alert") {
        const hasRisk =
          m.alerts.some((a) => a.level === "critical" || a.level === "warn") ||
          m.services.some((s) => s.alerts.length > 0);
        if (!hasRisk) return false;
      } else if (state.channel !== "all" && m.channel !== state.channel) {
        return false;
      }
      if (state.product !== "all") {
        if (!m.services.some((s) => matchProductFilter(s.product))) return false;
      }
      if (activeOnly && !m.isActiveMaintainer) return false;
      const blob = [getMaintainerSelfBlob(m), ...m.services.map((s) => getServiceSelfBlob(s))].join(" ");
      return matchesSearch(blob);
    });
  }

  function filterServices(maintainersById) {
    const all = state.data?.services || [];
    const activeOnly = effectiveActiveOnly();
    return all.filter((s) => {
      if (!matchProductFilter(s.product)) return false;
      const m = s.maintainerId ? maintainersById.get(s.maintainerId) : null;
      const effCh = getServiceEffectiveChannel(s, m);
      if (state.channel === "alert") {
        const hasRisk =
          s.alerts.length > 0 || (m && m.alerts.some((a) => a.level === "critical" || a.level === "warn"));
        if (!hasRisk) return false;
      } else if (state.channel !== "all" && effCh !== state.channel) {
        return false;
      }
      if (activeOnly) {
        const alive = s.status === "active" || s.status === "cancelled" || s.status === "free" || Boolean(s.magpie);
        if (!alive) return false;
      }
      const blob = [getServiceSelfBlob(s), m ? getMaintainerSelfBlob(m) : ""].join(" ");
      return matchesSearch(blob);
    });
  }

  function matchPaymentMethodChannel(paymentMethod, channel) {
    const pm = String(paymentMethod || "");
    if (channel === "apple") return /(apple|app\s*store)/i.test(pm);
    if (channel === "apple-us") return /美区|apple[- ]?us/i.test(pm);
    if (channel === "apple-tr") return /土区|apple[- ]?tr/i.test(pm);
    if (channel === "apple-other") return /(apple|app\s*store)/i.test(pm) && !/美区|土区|apple[- ]?(us|tr)/i.test(pm);
    if (channel === "google-play") return /google/i.test(pm);
    if (channel === "paypal") return /paypal/i.test(pm);
    if (channel === "direct") return /官网|直付|direct|stripe/i.test(pm);
    return false;
  }

  function computeFilteredContext() {
    const d = state.data;
    const filtered = hasExplicitFilter();
    const activeOnly = effectiveActiveOnly();
    const allMaintainers = d?.maintainers || [];
    const allServices = d?.services || [];
    const maintainersById = new Map(allMaintainers.map((m) => [m.id, m]));
    const servicesById = new Map(allServices.map((s) => [s.id, s]));

    const maintainers = filterMaintainers();
    const services = filterServices(maintainersById);
    const filteredMMap = new Map(maintainers.map((m) => [m.id, m]));
    const filteredSMap = new Map(services.map((s) => [s.id, s]));

    // Split unmatchedServices into direct-billed (has direct cards) vs unassigned (neither maintainer nor card)
    const directServices = [];
    const orphanServices = [];
    for (const s of d?.unmatchedServices || []) {
      const isDirect = (s.cards || []).length > 0;
      if (state.channel === "alert") {
        if (!s.alerts.length) continue;
      } else if (state.channel === "direct") {
        if (!isDirect) continue;
      } else if (state.channel !== "all") {
        continue;
      }
      if (!matchProductFilter(s.product)) continue;
      if (activeOnly && s.status !== "active" && s.status !== "cancelled" && s.status !== "free" && !s.magpie) {
        continue;
      }
      if (!matchesSearch(getServiceSelfBlob(s))) continue;
      if (isDirect) directServices.push(s);
      else orphanServices.push(s);
    }

    const dispCur = getDisplayCurrency();
    const rates = getRates();

    const paymentCards = (d?.paymentCards || [])
      .map((c) => {
        if (!filtered) {
          return {
            ...c,
            displayMaintainers: c.maintainers || [],
            displayDirectServices: c.directServices || [],
            displayMonthlyDisplay: c.monthlyDisplay ?? convertCurrency(c.monthlyCny || 0, "CNY", dispCur, rates) ?? 0,
            isFiltered: false,
          };
        }
        const matchedMaintainers = (c.maintainers || []).filter((cm) => filteredMMap.has(cm.id));
        const matchedDirectServices = (c.directServices || []).filter((ds) => filteredSMap.has(ds.id));
        let matchedMonthlyCny = 0;
        for (const cm of matchedMaintainers) {
          const fullM = filteredMMap.get(cm.id);
          if (!fullM) continue;
          matchedMonthlyCny += getVisibleServicesForMaintainer(fullM).reduce(
            (sum, svc) => sum + (svc.monthlyCny || 0),
            0,
          );
        }
        for (const ds of matchedDirectServices) {
          const fullS = filteredSMap.get(ds.id);
          if (fullS) matchedMonthlyCny += fullS.monthlyCny || 0;
        }
        const cardSelfMatch =
          state.channel === "all" &&
          state.product === "all" &&
          Boolean(state.search.trim()) &&
          matchesSearch(`${c.name} ${c.brand || ""} ${c.last4} ${c.note}`);
        if (!matchedMaintainers.length && !matchedDirectServices.length && !cardSelfMatch) return null;
        const matchedDisplay = convertCurrency(matchedMonthlyCny, "CNY", dispCur, rates) ?? 0;
        return {
          ...c,
          displayMaintainers: matchedMaintainers,
          displayDirectServices: matchedDirectServices,
          displayMonthlyDisplay: Number(matchedDisplay.toFixed(2)),
          isFiltered: true,
        };
      })
      .filter(Boolean);

    const renewals = (d?.renewals || []).filter((r) => filteredSMap.has(r.serviceId));

    const devices = (d?.devices || [])
      .map((dev) => {
        if (!filtered) return dev;
        const visM = dev.maintainers.filter((m) => filteredMMap.has(m.id));
        const visS = dev.services.filter((s) => filteredSMap.has(s.id));
        const selfMatch =
          state.channel === "all" &&
          state.product === "all" &&
          Boolean(state.search.trim()) &&
          matchesSearch(`${dev.name} ${dev.serial} ${dev.region} ${dev.note}`);
        if (!visM.length && !visS.length && !selfMatch) return null;
        return { ...dev, maintainers: visM, services: visS };
      })
      .filter(Boolean);

    const transactions = (d?.transactions || []).filter((tItem) => {
      if (!matchProductFilter(tItem.product)) return false;
      const svc = tItem.serviceId
        ? servicesById.get(tItem.serviceId)
        : allServices.find((s) => s.email && s.email === tItem.accountEmail && s.product === tItem.product);
      const mnt = tItem.maintainerId
        ? maintainersById.get(tItem.maintainerId)
        : svc?.maintainerId
          ? maintainersById.get(svc.maintainerId)
          : null;
      if (state.channel === "alert") {
        const hasRisk =
          tItem.status === "refunding" ||
          Boolean(svc?.alerts?.length) ||
          Boolean(mnt?.alerts?.some((a) => a.level === "critical" || a.level === "warn"));
        if (!hasRisk) return false;
      } else if (state.channel !== "all") {
        if (mnt) {
          if (mnt.channel !== state.channel) return false;
        } else if (svc && (svc.cards || []).length > 0) {
          if (state.channel !== "direct") return false;
        } else if (!matchPaymentMethodChannel(tItem.paymentMethod, state.channel)) {
          return false;
        }
      }
      const blob = [
        tItem.date,
        tItem.product,
        getProductMeta(tItem.product).label,
        tItem.accountEmail,
        tItem.plan,
        tItem.paymentMethod,
        tItem.receiptNo,
        tItem.note,
        svc?.magpie?.alias || "",
        mnt ? getMaintainerSelfBlob(mnt) : "",
      ].join(" ");
      return matchesSearch(blob);
    });

    const alerts = !filtered
      ? d?.alerts || []
      : (d?.alerts || []).filter((a) =>
          a.targetType === "maintainer" ? filteredMMap.has(a.targetId) : filteredSMap.has(a.targetId),
        );

    return {
      filtered,
      maintainers,
      services,
      directServices,
      orphanServices,
      paymentCards,
      renewals,
      devices,
      transactions,
      alerts,
    };
  }

  // =========================================================================
  // Header, Onboarding, Discovery, Filter Status, KPIs, Alerts
  // =========================================================================
  function renderHeader() {
    const d = state.data;
    if (!d) return;
    const scope = d.scope || { onlyRouted: true, active: false };
    const savedTxt = d.meta?.ledgerUpdatedAt
      ? t("status.localAt", { time: fmtTime(d.meta.ledgerUpdatedAt) })
      : t("status.localReady");
    const magpieHtml = d.meta?.magpieConnected
      ? `<span><i class="dot ok"></i>${esc(t("status.magpieOnline", { matched: d.summary.magpieMatched, total: d.summary.magpieTotal }))}</span>`
      : `<span><i class="dot warn"></i>${esc(t("status.magpieOffline"))}</span>`;
    const scopeHtml = scope.active
      ? `<span>· ${esc(t("status.scopeActive"))}${scope.hiddenServicesCount > 0 ? esc(t("status.scopeHidden", { n: scope.hiddenServicesCount })) : ""}</span>`
      : "";
    $("#statusLine").innerHTML = `<span>${esc(savedTxt)}</span>${magpieHtml}${scopeHtml}`;

    const chkRouted = $("#chkOnlyRouted");
    const routedWrap = $("#onlyRoutedWrap");
    const routedLabel = $("#onlyRoutedLabel");
    const activeWrap = $("#activeOnlyWrap");
    if (chkRouted && routedWrap) {
      chkRouted.checked = Boolean(scope.onlyRouted);
      routedWrap.hidden = !(d.meta?.magpieConnected && d.summary.magpieTotal > 0);
      if (routedLabel) {
        routedLabel.textContent = scope.active
          ? t("filter.onlyRoutedCount", { n: d.summary.magpieTotal })
          : t("filter.onlyRouted");
      }
    }
    if (activeWrap) {
      activeWrap.hidden = Boolean(scope.active);
    }

    const onb = $("#onboardingBanner");
    if (d.summary.isEmpty) {
      onb.hidden = false;
      onb.innerHTML = `
        <div>
          <strong>${esc(t("onb.title"))}</strong>
          <p>${esc(t("onb.desc"))}</p>
        </div>
        <div class="btn-row">
          ${d.summary.magpieTotal > 0 ? `<button class="btn btn-primary" id="btnOnbImportMagpie" type="button">${esc(t("onb.importMagpie", { n: d.summary.magpieTotal }))}</button>` : ""}
          <button class="btn" data-create="service" type="button">${esc(t("onb.addService"))}</button>
          <button class="btn" id="btnOnbDemo" type="button">${esc(t("onb.loadDemo"))}</button>
        </div>
      `;
    } else {
      onb.hidden = true;
    }

    const disc = $("#discoverBanner");
    if (!d.summary.isEmpty && (d.unmatchedMagpie || []).length > 0) {
      disc.hidden = false;
      const chips = d.unmatchedMagpie
        .slice(0, 6)
        .map(
          (a, idx) =>
            `<button class="badge badge-card" data-bind-magpie-idx="${idx}" type="button" title="${esc(t("disc.bindTitle"))}">+ ${esc(a.provider)}: ${esc(maskText(a.alias || a.user))}</button>`,
        )
        .join(" ");
      const extra =
        d.unmatchedMagpie.length > 6
          ? `<span style="font-size:11px;color:var(--dim)">${esc(t("disc.more", { n: d.unmatchedMagpie.length - 6 }))}</span>`
          : "";
      disc.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:6px">
          <div><strong>${esc(t("disc.title", { n: d.unmatchedMagpie.length }))}</strong></div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">${chips}${extra}</div>
        </div>
        <button class="btn btn-primary btn-sm" id="btnImportUnmatched" type="button">${esc(t("disc.importAll"))}</button>
      `;
    } else {
      disc.hidden = true;
    }
  }

  function renderFilterStatus(ctx) {
    const el = $("#filterStatus");
    if (!el) return;
    if (!ctx.filtered) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    const tags = [];
    if (state.channel !== "all") {
      tags.push(state.channel === "alert" ? t("filter.alertsOnly") : getChannelMeta(state.channel).short);
    }
    if (state.product !== "all") {
      tags.push(state.product === "__other__" ? t("ch.other.short") : getProductMeta(state.product).short);
    }
    if (state.search.trim()) {
      tags.push(`"${state.search.trim()}"`);
    }
    const totalServices = (state.data?.services || []).length;
    el.hidden = false;
    el.innerHTML = `
      <span>${esc(tags.join(" · "))} · ${ctx.services.length}/${totalServices}</span>
      <button class="filter-reset-btn" id="btnResetFilters" data-reset-filters type="button">${esc(t("filter.reset"))}</button>
    `;
  }

  function renderKpis(ctx) {
    const d = state.data;
    const s = d?.summary;
    if (!s) return;

    const dispCur = getDisplayCurrency();
    const rates = getRates();

    let monthlyTotalCny = s.monthlyTotalCny;
    let monthlyTotalDisplay = s.monthlyTotalDisplay ?? convertCurrency(monthlyTotalCny, "CNY", dispCur, rates) ?? 0;
    let servicesActive = s.servicesActive;
    let servicesTotal = s.servicesTotal;
    let maintainersTotal = s.maintainersTotal;
    let cardsCount = s.cardsCount;
    let devicesCount = s.devicesCount;
    let magpieMatched = s.magpieMatched;
    let renewIn7DaysCount = s.renewIn7DaysCount;
    let criticalAlertsCount = s.criticalAlertsCount;
    let warnAlertsCount = s.warnAlertsCount;
    let nextRenew = (d.renewals || [])[0];

    if (ctx.filtered) {
      monthlyTotalCny = Number(
        ctx.services.reduce((sum, svc) => sum + (svc.monthlyCny || 0), 0).toFixed(2),
      );
      monthlyTotalDisplay = Number(
        (convertCurrency(monthlyTotalCny, "CNY", dispCur, rates) ?? 0).toFixed(2),
      );
      servicesTotal = ctx.services.length;
      servicesActive = ctx.services.filter((svc) => svc.status === "active").length;
      maintainersTotal = ctx.maintainers.length;
      cardsCount = ctx.paymentCards.length;
      devicesCount = ctx.devices.length;
      magpieMatched = ctx.services.filter((svc) => Boolean(svc.magpie)).length;
      renewIn7DaysCount = ctx.renewals.filter((r) => r.daysUntil !== null && r.daysUntil <= 7).length;
      criticalAlertsCount = ctx.alerts.filter((a) => a.level === "critical").length;
      warnAlertsCount = ctx.alerts.filter((a) => a.level === "warn").length;
      nextRenew = ctx.renewals[0];
    }

    const secondaryCur = dispCur === "USD" ? "CNY" : "USD";
    const secondaryAmt = convertCurrency(monthlyTotalCny, "CNY", secondaryCur, rates);
    const secondaryTxt =
      secondaryAmt !== null ? t("kpi.monthlyEquiv", { val: formatDisplayMoney(secondaryAmt, secondaryCur) }) : "";

    const renewSub = nextRenew
      ? t("kpi.renewNext", {
          label: renewDateLabel(nextRenew),
          when: fmtWhen(nextRenew.daysUntil),
          who: maskText(nextRenew.alias || nextRenew.email),
        })
      : t("kpi.renewNone");
    const filterTag = ctx.filtered ? `<span class="kpi-filter-tag">${esc(t("kpi.filteredTag"))}</span>` : "";

    $("#kpiGrid").innerHTML = `
      <div class="kpi" data-kpi-action="transactions">
        <div class="kpi-label"><span>${esc(t("kpi.monthlyEst"))}</span>${filterTag}</div>
        <div class="kpi-val">${esc(formatDisplayMoney(monthlyTotalDisplay, dispCur))}${secondaryTxt ? `<small>${esc(secondaryTxt)}</small>` : ""}</div>
        <div class="kpi-sub">${esc(ctx.filtered ? t("kpi.monthlySubFiltered") : t("kpi.monthlySubAll"))}</div>
      </div>
      <div class="kpi" data-kpi-action="cards">
        <div class="kpi-label"><span>${esc(t("kpi.accounts"))}</span></div>
        <div class="kpi-val">${servicesActive}<small>/ ${servicesTotal}</small></div>
        <div class="kpi-sub">${esc(t("kpi.accountsSub", { cards: cardsCount, maintainers: maintainersTotal, devices: devicesCount }))}</div>
      </div>
      <div class="kpi kpi-ok" data-kpi-action="services">
        <div class="kpi-label"><span>${esc(t("kpi.magpie"))}</span></div>
        <div class="kpi-val">${magpieMatched}<small>${esc(t("kpi.magpieValSuffix", { total: s.magpieTotal, active: servicesActive }))}</small></div>
        <div class="kpi-sub">${esc(t("kpi.magpieSub"))}</div>
      </div>
      <div class="kpi ${renewIn7DaysCount > 0 ? "kpi-warn" : ""}" data-kpi-action="ops">
        <div class="kpi-label"><span>${esc(t("kpi.renew7d"))}</span></div>
        <div class="kpi-val">${renewIn7DaysCount}<small>${esc(t("kpi.renewUnit"))}</small></div>
        <div class="kpi-sub">${esc(renewSub)}</div>
      </div>
      <div class="kpi ${criticalAlertsCount > 0 ? "kpi-danger" : warnAlertsCount > 0 ? "kpi-warn" : ""}" data-kpi-action="alert">
        <div class="kpi-label"><span>${esc(t("kpi.alerts"))}</span></div>
        <div class="kpi-val">${criticalAlertsCount}<small>${esc(t("kpi.alertsVal", { crit: criticalAlertsCount, warn: warnAlertsCount }))}</small></div>
        <div class="kpi-sub">${esc(criticalAlertsCount > 0 ? t("kpi.alertsSubCrit") : t("kpi.alertsSubOk"))}</div>
      </div>
    `;
  }

  function renderAlertStrip(ctx) {
    const alerts = ctx ? ctx.alerts : state.data?.alerts || [];
    const strip = $("#alertStrip");
    if (!alerts.length) {
      strip.hidden = true;
      strip.classList.remove("has-critical");
      return;
    }
    const criticalCount = alerts.filter((a) => a.level === "critical").length;
    const warnCount = alerts.length - criticalCount;
    strip.hidden = false;
    strip.classList.toggle("has-critical", criticalCount > 0);

    const defaultLimit = Math.max(3, criticalCount);
    const showAll = state.alertsExpanded || alerts.length <= defaultLimit;
    const visible = showAll ? alerts : alerts.slice(0, defaultLimit);
    const remaining = alerts.length - visible.length;

    const chevDown = `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>`;
    const chevRight = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.75 7.75 6 4.5 9.25"/></svg>`;

    const countBadges = [
      criticalCount > 0 ? `<span class="badge badge-bad">${esc(t("alerts.critBadge", { n: criticalCount }))}</span>` : "",
      warnCount > 0 ? `<span class="badge badge-warn">${esc(t("alerts.warnBadge", { n: warnCount }))}</span>` : "",
    ].join("");

    const rowsHtml = state.alertsCollapsed
      ? ""
      : `
        <div class="alert-rows">
          ${visible
            .map((a) => {
              const isCrit = a.level === "critical";
              const msg = maskInlineEmails(formatAlertText(a));
              return `
                <button class="alert-row ${esc(a.level)}" type="button" data-open-type="${esc(a.targetType)}" data-open-id="${esc(a.targetId)}" title="${esc(maskText(a.targetLabel))} · ${esc(msg)}">
                  <span class="alert-row-level ${esc(a.level)}"><i class="dot ${isCrit ? "bad" : "warn"}" style="margin-right:0"></i>${esc(isCrit ? t("alerts.critLabel") : t("alerts.warnLabel"))}</span>
                  <span class="alert-row-who">${esc(maskText(a.targetLabel))}</span>
                  <span class="alert-row-msg">${esc(msg)}</span>
                  <span class="alert-row-chev">${chevRight}</span>
                </button>
              `;
            })
            .join("")}
        </div>
        ${
          alerts.length > defaultLimit
            ? `<button class="alert-foot" id="btnAlertExpandMore" type="button">
                <span>${esc(state.alertsExpanded ? t("alerts.showLess") : t("alerts.showMore", { n: remaining }))}</span>
                <span style="display:inline-flex;transform:${state.alertsExpanded ? "rotate(180deg)" : "none"}">${chevDown}</span>
              </button>`
            : ""
        }
      `;

    strip.innerHTML = `
      <div class="alert-hd">
        <div class="alert-hd-left">
          <span class="alert-hd-title">${ICONS.warn} ${esc(t("alerts.title"))}</span>
          ${countBadges}
        </div>
        <div class="alert-hd-actions">
          <button class="alert-toggle-btn" id="btnAlertCollapse" type="button" aria-expanded="${String(!state.alertsCollapsed)}">
            <span>${esc(state.alertsCollapsed ? t("alerts.expand", { n: alerts.length }) : t("alerts.collapse"))}</span>
            ${chevDown}
          </button>
        </div>
      </div>
      ${rowsHtml}
    `;
  }

  function renderQuotaBars(magpie) {
    if (!magpie || !Array.isArray(magpie.windows) || !magpie.windows.length) return "";
    return `
      <div class="quota-box">
        ${magpie.windows
          .slice(0, 3)
          .map((w) => {
            const view = quotaWindowView(w);
            const rem = view.pct;
            const bar =
              rem === null
                ? ""
                : `<i class="${rem <= 10 ? "bad" : rem <= 30 ? "warn" : "ok"}" style="width:${Math.max(3, rem)}%"></i>`;
            const reset = w.resetsAt ? fmtCountdown(w.resetsAt) : "";
            const valStyle = rem === null ? ` style="color:var(--dim)"` : "";
            return `
              <div class="q-row">
                <span class="q-name" title="${esc(w.name)}">${esc(w.name)}</span>
                <div class="q-bar">${bar}</div>
                <span class="q-val"${valStyle}>${esc(view.label)}${reset ? ` · ${esc(reset)}` : ""}</span>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  // =========================================================================
  // View 1: Cards & Links (Cards + Direct Subscriptions + Billing Accounts)
  // =========================================================================
  function renderCardsView(ctx) {
    const maintainers = ctx.maintainers;
    const directServices = ctx.directServices || [];
    const orphanServices = ctx.orphanServices || [];
    const visibleServicesCount = maintainers.reduce(
      (sum, m) => sum + getVisibleServicesForMaintainer(m).length,
      0,
    );
    const cards = ctx.paymentCards;
    const totalCards = (state.data?.paymentCards || []).length;
    const dispCur = getDisplayCurrency();

    const cardsHtml =
      ctx.filtered && cards.length === 0
        ? ""
        : `
      <div class="section-hd">
        <h2>${esc(t("cards.secPaymentCards"))} <span class="badge badge-subtle">${esc(ctx.filtered ? t("cards.countFiltered", { n: cards.length, total: totalCards }) : t("cards.countTotal", { n: cards.length }))}</span></h2>
        <button class="btn btn-sm" data-create="card" type="button">${esc(t("cards.addCard"))}</button>
      </div>
      ${
        cards.length
          ? `<div class="card-density-grid">
              ${cards
                .map((c) => {
                  const mList = c.displayMaintainers || c.maintainers || [];
                  const dList = c.displayDirectServices || c.directServices || [];
                  const totalShown = mList.length + dList.length;
                  const baseBindings = (c.maintainers?.length || 0) + (c.directServices?.length || 0);
                  const activeBindings = c.activeBindingCount ?? c.activeMaintainerCount ?? 0;
                  const mDisplay = c.displayMonthlyDisplay ?? c.monthlyDisplay ?? 0;
                  const countLabel = c.isFiltered
                    ? t("cards.badgeFiltered", {
                        n: totalShown,
                        base: state.data?.scope?.active
                          ? t("cards.badgeRouted", { n: activeBindings })
                          : String(baseBindings),
                      })
                    : state.data?.scope?.active
                      ? `${t("cards.badgeRouted", { n: activeBindings })}${c.allActiveMaintainerCount > activeBindings ? ` · ${t("cards.badgeAllCard", { n: c.allActiveMaintainerCount })}` : ""}`
                      : t("cards.badgeActive", { a: activeBindings, t: baseBindings });
                  const chips = [
                    ...mList.map(
                      (m) => `
                        <button class="badge badge-card" type="button" data-open-type="maintainer" data-open-id="${esc(m.id)}" title="${esc(maskText(m.email))}">
                          ${m.hasMagpieOnline ? '<i class="dot ok"></i>' : ""}${esc(maskText(m.email.split("@")[0]))}
                        </button>
                      `,
                    ),
                    ...dList.map((s) => {
                      const pm = getProductMeta(s.product);
                      return `
                        <button class="badge badge-card" type="button" data-open-type="service" data-open-id="${esc(s.id)}" title="${esc(pm.label)} · ${esc(maskText(s.email))}">
                          ${s.hasMagpieOnline ? '<i class="dot ok"></i>' : ""}${esc(pm.short)}: ${esc(maskText(s.alias || s.email.split("@")[0]))}
                        </button>
                      `;
                    }),
                  ];
                  return `
                <div class="card-density">
                  <div class="card-density-top">
                    <span class="card-density-title" data-edit-kind="card" data-edit-id="${esc(c.id)}" title="${esc(t("cards.editCardTitle"))}" style="display:inline-flex;align-items:center;gap:6px">
                      ${ICONS.card} ${esc(c.name)}${c.last4 ? ` · ${esc(c.last4)}` : ""}
                    </span>
                    <span class="badge ${c.overThreshold ? "badge-warn" : "badge-subtle"}">${esc(countLabel)}</span>
                  </div>
                  ${mDisplay > 0 ? `<div class="card-density-sub">${esc(t("cards.estMonthly", { val: formatDisplayMoney(mDisplay, dispCur) }))}</div>` : ""}
                  <div class="card-density-list">
                    ${
                      chips.length
                        ? chips.slice(0, 10).join("")
                        : `<span class="card-density-sub">${esc(t("cards.noBindings"))}</span>`
                    }
                  </div>
                </div>
              `;
                })
                .join("")}
            </div>`
          : `<div class="empty-box" style="padding:18px;margin-bottom:14px">${esc(t("cards.emptyCards"))}</div>`
      }
    `;

    const directHtml = directServices.length
      ? `
      <div class="section-hd">
        <h2>${esc(t("cards.secDirect"))} <span class="badge badge-subtle">${esc(t("cards.secDirectSub", { n: directServices.length }))}</span></h2>
        <button class="btn btn-sm" data-create="service" type="button">${esc(t("cards.addService"))}</button>
      </div>
      <div class="direct-grid">
        ${directServices.map(renderDirectServiceCard).join("")}
      </div>
    `
      : "";

    const resetBtnHtml = ctx.filtered
      ? ` <button class="btn btn-sm" data-reset-filters type="button" style="margin-left:8px">${esc(t("action.resetFilters"))}</button>`
      : "";

    const hiddenByScope = state.data?.scope?.active && (state.data?.scope?.hiddenServicesCount || 0) > 0;
    const showMaintainersSection =
      maintainers.length > 0 || (directServices.length === 0 && orphanServices.length === 0);

    let maintainersHtml = "";
    if (showMaintainersSection) {
      let emptyBody = "";
      if (!maintainers.length) {
        if (ctx.filtered) {
          emptyBody = `<div class="empty-box">${esc(t("cards.emptyFiltered"))}${resetBtnHtml}</div>`;
        } else if (hiddenByScope) {
          emptyBody = `<div class="empty-box">${esc(t("cards.emptyRoutedHidden", { n: state.data.scope.hiddenServicesCount }))}</div>`;
        } else {
          emptyBody = `<div class="empty-box">${esc(t("cards.emptyAll"))}</div>`;
        }
      }
      maintainersHtml = `
        <div class="section-hd">
          <h2>${esc(t("cards.secMaintainers"))} <span class="badge badge-subtle">${esc(t("cards.secMaintainersSub", { m: maintainers.length, s: visibleServicesCount }))}</span></h2>
          <button class="btn btn-sm" data-create="maintainer" type="button">${esc(t("cards.addMaintainer"))}</button>
        </div>
        ${maintainers.length ? `<div class="cards-grid">${maintainers.map(renderMaintainerCard).join("")}</div>` : emptyBody}
      `;
    }

    const orphanHtml = orphanServices.length
      ? `
      <div class="section-hd">
        <h2>${esc(t("cards.secUnmatched"))} <span class="badge badge-subtle">${esc(t("cards.secUnmatchedSub", { n: orphanServices.length }))}</span></h2>
        <button class="btn btn-sm" data-create="service" type="button">${esc(t("cards.addService"))}</button>
      </div>
      <div class="cards-grid">
        ${orphanServices.map(renderDirectServiceCard).join("")}
      </div>
    `
      : "";

    return `${cardsHtml}${directHtml}${maintainersHtml}${orphanHtml}`;
  }

  function renderDirectServiceCard(s) {
    const pm = getProductMeta(s.product);
    const renewText = renewWhenText(s);
    const renewUrgent = s.daysUntilRenew !== null && s.daysUntilRenew <= 5;
    const priceLabel = formatServicePrice(s);
    const cardPills = (s.cards || [])
      .map((c) => `<span class="badge badge-card">${ICONS.card} ${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>`)
      .join("");

    return `
      <div class="svc-direct-card" data-open-type="service" data-open-id="${esc(s.id)}">
        <div class="svc-head">
          <div class="svc-name-wrap">
            <span class="badge ${pm.cls}">${esc(pm.short)}</span>
            <span class="svc-email" title="${esc(maskText(s.email))}">${esc(maskText(s.email))}</span>
          </div>
          <span class="badge ${statusCls(s.status)}">${esc(t(`sstatus.${s.status}`))}</span>
        </div>
        <div class="svc-sub">
          ${cardPills ? `<span class="badge badge-direct">${esc(t("cards.directTag"))}</span>${cardPills}` : ""}
          ${s.magpie?.alias ? `<span class="badge badge-ok">Magpie: ${esc(maskText(s.magpie.alias))}</span>` : s.magpie ? `<span class="badge badge-ok">${esc(t("cards.online"))}</span>` : ""}
          ${s.plan ? `<span class="badge badge-subtle">${esc(s.plan)}</span>` : ""}
          ${s.billingCycle && s.billingCycle !== "monthly" ? `<span class="badge badge-subtle">${esc(t(`cycle.${s.billingCycle}`))}</span>` : ""}
          ${renewText ? `<span class="badge ${renewUrgent ? "badge-warn" : "badge-subtle"}">${ICONS.calendar} ${esc(renewText)}</span>` : ""}
          ${priceLabel ? `<span>${esc(priceLabel)}</span>` : ""}
        </div>
        ${(s.alerts || []).map((a) => `<div class="m-alert ${esc(a.level)}">${esc(maskInlineEmails(formatAlertText(a)))}</div>`).join("")}
        ${renderQuotaBars(s.magpie)}
      </div>
    `;
  }

  function renderMaintainerCard(m) {
    const ch = getChannelMeta(m.channel);
    const hasCritical = m.alerts.some((a) => a.level === "critical");
    const filteredSvcs = getVisibleServicesForMaintainer(m);

    const topAlert = m.alerts[0];
    const alertHtml = topAlert
      ? `<div class="m-alert ${esc(topAlert.level)}">${esc(maskInlineEmails(formatAlertText(topAlert)))}</div>`
      : "";

    const cardPills = [
      ...m.cards.map(
        (c) => `<span class="badge badge-card">${ICONS.card} ${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>`,
      ),
      ...(m.balance !== null && m.balance > 0
        ? [
            `<span class="badge badge-card">${ICONS.wallet} ${esc(t("cards.balance", { val: m.balance, cur: m.balanceCurrency }))}</span>`,
          ]
        : []),
    ];

    const devicePills = [
      ...m.devices.slice(0, 2).map((d) => `<span class="badge badge-subtle">${ICONS.phone} ${esc(d.name)}</span>`),
      ...(m.devices.length === 0 && m.deviceLabel
        ? [`<span class="badge badge-subtle">${ICONS.phone} ${esc(m.deviceLabel)}</span>`]
        : []),
    ];

    const servicesHtml = filteredSvcs.length
      ? `<div class="svc-list">${filteredSvcs.map(renderServiceSubCard).join("")}</div>`
      : `<div class="svc-empty">
           <span>${esc(t("cards.noSubsUnder"))}</span>
           <button class="btn btn-sm" data-attach-maintainer="${esc(m.id)}" type="button">${esc(t("cards.attachSub"))}</button>
         </div>`;

    return `
      <article class="m-card ${hasCritical ? "has-critical" : ""}">
        <div class="m-head" data-open-type="maintainer" data-open-id="${esc(m.id)}">
          <div class="m-id-block">
            <div class="m-top-tags">
              <span class="badge ${ch.cls}">${esc(ch.short)}${m.region && !ch.short.includes(m.region) && m.channel !== "apple-us" && m.channel !== "apple-tr" ? ` · ${esc(m.region)}` : ""}</span>
              <span class="badge ${statusCls(m.status)}">${esc(t(`mstatus.${m.status}`))}</span>
              ${m.hasMagpieOnline ? `<span class="badge badge-ok"><i class="dot ok"></i>${esc(t("cards.online"))}</span>` : ""}
            </div>
            <div class="m-email" title="${esc(maskText(m.email || m.label))}">${esc(maskText(m.email || m.label))}</div>
          </div>
          <div class="m-quick-btns">
            <button class="btn btn-sm" data-attach-maintainer="${esc(m.id)}" type="button" title="${esc(t("cards.addSubTitle"))}">${esc(t("action.addSubShort"))}</button>
            <button class="btn btn-sm" data-edit-kind="maintainer" data-edit-id="${esc(m.id)}" type="button" title="${esc(t("cards.editMaintainerTitle"))}">${esc(t("action.edit"))}</button>
          </div>
        </div>

        <div class="m-meta-row">
          ${cardPills.length ? cardPills.join("") : `<span class="badge badge-subtle">${esc(t("cards.unboundCard"))}</span>`}
          ${devicePills.join("")}
        </div>

        ${alertHtml}
        ${servicesHtml}
      </article>
    `;
  }

  function renderServiceSubCard(s) {
    const pm = getProductMeta(s.product);
    const renewText = renewWhenText(s);
    const renewUrgent = s.daysUntilRenew !== null && s.daysUntilRenew <= 5;
    const priceLabel = formatServicePrice(s);

    return `
      <div class="svc-item" data-open-type="service" data-open-id="${esc(s.id)}">
        <div class="svc-head">
          <div class="svc-name-wrap">
            <span class="badge ${pm.cls}">${esc(pm.short)}</span>
            <span class="svc-email" title="${esc(maskText(s.email))}">${esc(maskText(s.email))}</span>
          </div>
          <span class="badge ${statusCls(s.status)}">${esc(t(`sstatus.${s.status}`))}</span>
        </div>

        <div class="svc-sub">
          ${s.magpie?.alias ? `<span class="badge badge-ok">Magpie: ${esc(maskText(s.magpie.alias))}</span>` : s.magpie ? `<span class="badge badge-ok">${esc(t("cards.online"))}</span>` : ""}
          ${s.plan ? `<span class="badge badge-subtle">${esc(s.plan)}</span>` : ""}
          ${s.billingCycle && s.billingCycle !== "monthly" ? `<span class="badge badge-subtle">${esc(t(`cycle.${s.billingCycle}`))}</span>` : ""}
          ${renewText ? `<span class="badge ${renewUrgent ? "badge-warn" : "badge-subtle"}">${ICONS.calendar} ${esc(renewText)}</span>` : ""}
          ${priceLabel ? `<span>${esc(priceLabel)}</span>` : ""}
          ${s.primaryEmail && s.primaryEmail !== s.email ? `<span title="${esc(t("cards.primaryMailTitle"))}" style="display:inline-flex;align-items:center;gap:3px">${ICONS.mail} ${esc(maskText(s.primaryEmail.split("@")[0]))}</span>` : ""}
        </div>

        ${(s.alerts || []).map((a) => `<div class="m-alert ${esc(a.level)}" style="margin-top:6px">${esc(maskInlineEmails(formatAlertText(a)))}</div>`).join("")}
        ${renderQuotaBars(s.magpie)}
      </div>
    `;
  }

  // =========================================================================
  // View 2: Interactive 3/4-Column SVG Topology Graph
  // =========================================================================
  function renderGraphView(ctx) {
    const maintainers = ctx.maintainers.filter(
      (m) => getVisibleServicesForMaintainer(m).length > 0 || m.cards.length > 0,
    );
    const directServices = ctx.directServices || [];
    const orphanServices = ctx.orphanServices || [];

    if (!maintainers.length && !directServices.length && !orphanServices.length) {
      const resetBtn = ctx.filtered
        ? ` <button class="btn btn-sm" data-reset-filters type="button" style="margin-left:8px">${esc(t("action.resetFilters"))}</button>`
        : "";
      return `<div class="empty-box">${esc(t("graph.empty"))}${resetBtn}</div>`;
    }

    const useMiddleCol = maintainers.length > 0 || orphanServices.length > 0;
    const colCards = new Map();
    const colMaintainers = [];
    const colServices = new Map();
    const colTargets = new Map();
    const edges = [];

    const edgeClassForProduct = (prod) => {
      if (prod === "claude" || prod === "agy" || prod === "openai" || prod === "gemini") {
        return `edge-${prod === "gemini" ? "agy" : prod}`;
      }
      return "edge-card";
    };

    const ensureCardNode = (id, title) => {
      const cNodeId = `c::${id}`;
      if (!colCards.has(cNodeId)) {
        colCards.set(cNodeId, {
          id: cNodeId,
          rawId: id === "card-none" || id.startsWith("bal_") ? "" : id,
          openType: "",
          title,
          sub: t("graph.cardSub"),
        });
      }
      return cNodeId;
    };

    const appendServiceEdges = (parentNodeIds, s) => {
      const sNodeId = `s::${s.id}`;
      const pm = getProductMeta(s.product);
      if (!colServices.has(sNodeId)) {
        const dayPart = s.renewsMonthly
          ? ` · ${t("graph.daySuffix", { day: s.renewDay })}`
          : s.renewsOn
            ? ` · ${s.renewsOn}`
            : "";
        colServices.set(sNodeId, {
          id: sNodeId,
          rawId: s.id,
          openType: "service",
          title: maskText(s.email),
          sub: `${pm.short} · ${s.plan || t(`sstatus.${s.status}`)}${dayPart}`,
        });
      }
      for (const pid of parentNodeIds) {
        edges.push({ from: pid, to: sNodeId, cls: edgeClassForProduct(s.product) });
      }

      if (s.magpie) {
        const tNodeId = `t::magpie::${s.magpie.provider}::${s.magpie.user}`;
        if (!colTargets.has(tNodeId)) {
          const w7 = s.magpie.windows.find((w) => /7 days/i.test(w.name)) || s.magpie.windows[0];
          const w7Label = quotaWindowView(w7).label;
          const remTxt = w7Label ? ` · ${w7Label}` : "";
          colTargets.set(tNodeId, {
            id: tNodeId,
            rawId: s.id,
            openType: "service",
            title: `⚡ ${maskText(s.magpie.alias || s.magpie.user)}`,
            sub: `Magpie ${s.magpie.provider}${remTxt}`,
          });
        }
        edges.push({ from: sNodeId, to: tNodeId, cls: "edge-live" });
      } else if (s.devices[0] || s.loginLocation) {
        const label = maskInlineEmails(s.devices[0]?.name || s.loginLocation);
        const tNodeId = `t::dev::${label}`;
        if (!colTargets.has(tNodeId)) {
          colTargets.set(tNodeId, {
            id: tNodeId,
            rawId: s.id,
            openType: "service",
            title: label,
            sub: t("graph.deviceSub"),
          });
        }
        edges.push({ from: sNodeId, to: tNodeId, cls: "edge-card" });
      }
    };

    for (const m of maintainers) {
      const mNodeId = `m::${m.id}`;
      const ch = getChannelMeta(m.channel);
      colMaintainers.push({
        id: mNodeId,
        rawId: m.id,
        openType: "maintainer",
        title: maskText(m.email || m.label),
        sub: `${ch.short} · ${t(`mstatus.${m.status}`)}`,
        critical: m.alerts.some((a) => a.level === "critical"),
      });

      const cardList = m.cards.length
        ? m.cards.map((c) => ({ id: c.id, label: c.last4 ? `${c.name} ${c.last4}` : c.name }))
        : m.balance > 0
          ? [{ id: `bal_${m.balanceCurrency}`, label: t("graph.balanceNode", { cur: m.balanceCurrency }) }]
          : [{ id: "card-none", label: t("graph.noCard") }];

      for (const c of cardList) {
        const cNodeId = ensureCardNode(c.id, c.label);
        edges.push({ from: cNodeId, to: mNodeId, cls: "edge-card" });
      }

      for (const s of getVisibleServicesForMaintainer(m)) {
        appendServiceEdges([mNodeId], s);
      }
    }

    if (directServices.length > 0) {
      if (useMiddleCol) {
        const mNodeId = "m::__direct";
        colMaintainers.push({
          id: mNodeId,
          rawId: "",
          openType: "",
          title: t("graph.directNode"),
          sub: t("graph.directNodeSub"),
          critical: false,
        });
        const linkedCards = new Set();
        for (const s of directServices) {
          for (const c of s.cards || []) {
            const cNodeId = ensureCardNode(c.id, c.last4 ? `${c.name} ${c.last4}` : c.name);
            if (!linkedCards.has(cNodeId)) {
              linkedCards.add(cNodeId);
              edges.push({ from: cNodeId, to: mNodeId, cls: "edge-card" });
            }
          }
          appendServiceEdges([mNodeId], s);
        }
      } else {
        for (const s of directServices) {
          const parentIds = (s.cards || []).map((c) =>
            ensureCardNode(c.id, c.last4 ? `${c.name} ${c.last4}` : c.name),
          );
          appendServiceEdges(parentIds, s);
        }
      }
    }

    if (orphanServices.length > 0) {
      const mNodeId = "m::__unassigned";
      const cNodeId = ensureCardNode("card-none", t("graph.noCard"));
      colMaintainers.push({
        id: mNodeId,
        rawId: "",
        openType: "",
        title: t("graph.unassignedNode"),
        sub: t("graph.unassignedSub", { n: orphanServices.length }),
        critical: false,
      });
      edges.push({ from: cNodeId, to: mNodeId, cls: "edge-card" });
      for (const s of orphanServices) {
        appendServiceEdges([mNodeId], s);
      }
    }

    const columns = useMiddleCol
      ? [
          { title: t("graph.col1", { n: colCards.size }), x: 18, w: 184, nodes: [...colCards.values()] },
          { title: t("graph.col2", { n: colMaintainers.length }), x: 260, w: 252, nodes: colMaintainers },
          { title: t("graph.col3", { n: colServices.size }), x: 570, w: 256, nodes: [...colServices.values()] },
          ...(colTargets.size > 0
            ? [{ title: t("graph.col4", { n: colTargets.size }), x: 884, w: 230, nodes: [...colTargets.values()] }]
            : []),
        ]
      : [
          { title: t("graph.col1", { n: colCards.size }), x: 24, w: 240, nodes: [...colCards.values()] },
          { title: t("graph.col3Direct", { n: colServices.size }), x: 356, w: 300, nodes: [...colServices.values()] },
          ...(colTargets.size > 0
            ? [{ title: t("graph.col4Direct", { n: colTargets.size }), x: 748, w: 290, nodes: [...colTargets.values()] }]
            : []),
        ];

    const lastCol = columns[columns.length - 1];
    const svgWidth = Math.max(820, lastCol.x + lastCol.w + 24);
    const NODE_H = 48;
    const GAP_Y = 12;
    const TOP_Y = 42;
    const maxNodes = Math.max(...columns.map((c) => c.nodes.length), 1);
    const svgHeight = TOP_Y + maxNodes * (NODE_H + GAP_Y) + 20;

    const posMap = new Map();
    for (const col of columns) {
      col.nodes.forEach((n, idx) => {
        posMap.set(n.id, { ...n, x: col.x, y: TOP_Y + idx * (NODE_H + GAP_Y), w: col.w, h: NODE_H });
      });
    }

    const edgeSvg = edges
      .map((e) => {
        const a = posMap.get(e.from);
        const b = posMap.get(e.to);
        if (!a || !b) return "";
        const x1 = a.x + a.w;
        const y1 = a.y + a.h / 2;
        const x2 = b.x;
        const y2 = b.y + b.h / 2;
        const cx = (x1 + x2) / 2;
        return `<path class="g-edge ${e.cls}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" d="M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}" />`;
      })
      .join("");

    const trunc = (s, max) => (s.length > max ? s.slice(0, max - 1) + "…" : s);
    const nodesSvg = columns
      .map((col) => {
        const head = `<text class="g-col-title" x="${col.x}" y="22">${esc(col.title)}</text>`;
        const items = col.nodes
          .map((n) => {
            const p = posMap.get(n.id);
            const maxChars = Math.floor((p.w - 20) / 7);
            return `
              <g class="g-node ${n.critical ? "critical" : ""}" data-graph-node="${esc(n.id)}" data-open-type="${esc(n.openType || "")}" data-open-id="${esc(n.rawId || "")}">
                <rect class="g-node-rect" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" />
                <text class="g-node-title" x="${p.x + 10}" y="${p.y + 20}">${esc(trunc(n.title, maxChars))}</text>
                <text class="g-node-sub" x="${p.x + 10}" y="${p.y + 37}">${esc(trunc(n.sub, maxChars + 4))}</text>
              </g>
            `;
          })
          .join("");
        return head + items;
      })
      .join("");

    return `
      <div class="graph-wrap">
        <div class="graph-hint">
          <span>${esc(t("graph.hint"))}<button class="btn btn-sm" id="btnClearPin" type="button" style="margin-left:6px" ${state.pinnedNodeId ? "" : "hidden"}>${esc(t("graph.clearPin"))}</button></span>
          <div class="graph-legend">
            <span class="legend-item"><i class="legend-swatch" style="background:var(--claude)"></i>Claude</span>
            <span class="legend-item"><i class="legend-swatch" style="background:var(--agy)"></i>Gemini / AGY</span>
            <span class="legend-item"><i class="legend-swatch" style="background:var(--ok)"></i>${esc(t("graph.legendMagpie"))}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:var(--bad)"></i>${esc(t("graph.legendLocked"))}</span>
          </div>
        </div>
        <svg class="graph-svg" viewBox="0 0 ${svgWidth} ${svgHeight}" height="${svgHeight}">
          ${edgeSvg}
          ${nodesSvg}
        </svg>
      </div>
    `;
  }

  function applyGraphHighlight(focusId) {
    const svg = document.querySelector(".graph-svg");
    if (!svg) return;
    const edgeEls = [...svg.querySelectorAll(".g-edge")];
    const nodeEls = [...svg.querySelectorAll(".g-node")];
    const clearBtn = $("#btnClearPin");

    if (focusId && !nodeEls.some((el) => el.dataset.graphNode === focusId)) {
      if (state.pinnedNodeId === focusId) state.pinnedNodeId = null;
      focusId = null;
    }

    if (clearBtn) clearBtn.hidden = !state.pinnedNodeId;

    if (!focusId) {
      edgeEls.forEach((el) => el.classList.remove("active", "dimmed"));
      nodeEls.forEach((el) => el.classList.remove("active", "dimmed"));
      return;
    }

    const activeNodes = new Set([focusId]);
    const activeEdges = new Set();
    const qUp = [focusId];
    while (qUp.length) {
      const cur = qUp.pop();
      edgeEls.forEach((el, idx) => {
        if (el.dataset.to === cur) {
          activeEdges.add(idx);
          if (!activeNodes.has(el.dataset.from)) {
            activeNodes.add(el.dataset.from);
            qUp.push(el.dataset.from);
          }
        }
      });
    }
    const qDown = [focusId];
    while (qDown.length) {
      const cur = qDown.pop();
      edgeEls.forEach((el, idx) => {
        if (el.dataset.from === cur) {
          activeEdges.add(idx);
          if (!activeNodes.has(el.dataset.to)) {
            activeNodes.add(el.dataset.to);
            qDown.push(el.dataset.to);
          }
        }
      });
    }

    edgeEls.forEach((el, idx) => {
      const on = activeEdges.has(idx);
      el.classList.toggle("active", on);
      el.classList.toggle("dimmed", !on);
    });
    nodeEls.forEach((el) => {
      const on = activeNodes.has(el.dataset.graphNode);
      el.classList.toggle("active", on);
      el.classList.toggle("dimmed", !on);
    });
  }

  // =========================================================================
  // View 3: AI Subscriptions Directory Table
  // =========================================================================
  function renderServicesView(ctx) {
    const list = [...ctx.services].sort((a, b) => {
      const score = (x) =>
        (x.magpie ? 100 : 0) +
        (x.status === "active" ? 30 : 0) +
        (x.price > 0 ? 10 : 0);
      return score(b) - score(a) || a.email.localeCompare(b.email);
    });
    const maintainersById = new Map((state.data?.maintainers || []).map((m) => [m.id, m]));
    const resetBtn = ctx.filtered
      ? ` <button class="btn btn-sm" data-reset-filters type="button" style="margin-left:8px">${esc(t("action.resetFilters"))}</button>`
      : "";

    return `
      <div class="panel">
        <div class="panel-hd">
          <h3>${esc(t("svc.title"))} <span class="badge badge-subtle">${esc(t("svc.count", { n: list.length }))}</span></h3>
          <button class="btn btn-sm btn-primary" data-create="service" type="button">${esc(t("svc.add"))}</button>
        </div>
        ${
          list.length
            ? `<table class="data-table">
                <thead>
                  <tr>
                    <th>${esc(t("svc.colAccount"))}</th>
                    <th>${esc(t("svc.colPlan"))}</th>
                    <th>${esc(t("svc.colBilling"))}</th>
                    <th>${esc(t("svc.colMagpie"))}</th>
                    <th>${esc(t("svc.colLogin"))}</th>
                    <th>${esc(t("svc.colActions"))}</th>
                  </tr>
                </thead>
                <tbody>
                  ${list
                    .map((s) => {
                      const pm = getProductMeta(s.product);
                      const m = s.maintainerId ? maintainersById.get(s.maintainerId) : null;
                      const ch = m ? getChannelMeta(m.channel) : null;
                      const wins = s.magpie?.windows || [];
                      const quotaSummary = wins.length
                        ? wins
                            .slice(0, 2)
                            .map((w) => {
                              const label = quotaWindowView(w).label || "-";
                              return `${w.name.replace("Gemini · ", "G·").replace("Claude & GPT · ", "C·")}: ${label}`;
                            })
                            .join(" / ")
                        : t("svc.notInMagpie");
                      const priceLabel = formatServicePrice(s);
                      const directCards = (s.cards || [])
                        .map((c) => `<span class="badge badge-card" style="margin:1px">${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>`)
                        .join("");
                      let billingCell = `<span style="color:var(--dim)">${esc(t("svc.notSet"))}</span>`;
                      if (m) {
                        const mCards = [
                          ...m.cards.map((c) => `<span class="badge badge-card" style="margin:1px">${esc(c.name)}</span>`),
                          ...(m.balance !== null && m.balance > 0
                            ? [`<span class="badge badge-subtle" style="margin:1px">${esc(t("cards.balance", { val: m.balance, cur: m.balanceCurrency }))}</span>`]
                            : []),
                        ].join("");
                        billingCell = `
                          <span class="badge ${ch.cls}">${esc(ch.short)}</span>
                          <div style="margin-top:2px;font-weight:500">${esc(maskText(m.email))}</div>
                          ${mCards ? `<div style="margin-top:3px">${mCards}</div>` : ""}
                        `;
                      } else if (directCards) {
                        billingCell = `
                          <span class="badge badge-direct">${esc(t("cards.directTag"))}</span>
                          <div style="margin-top:3px">${directCards}</div>
                        `;
                      }
                      return `
                        <tr data-open-type="service" data-open-id="${esc(s.id)}">
                          <td>
                            <div style="display:flex;align-items:center;gap:6px">
                              <span class="badge ${pm.cls}">${esc(pm.short)}</span>
                              <span style="font-weight:600">${esc(maskText(s.email))}</span>
                            </div>
                            ${s.magpie?.alias ? `<div style="font-size:11px;color:var(--ok);margin-top:2px">⚡ ${esc(maskText(s.magpie.alias))}</div>` : ""}
                          </td>
                          <td style="white-space:nowrap">
                            <span class="badge ${statusCls(s.status)}">${esc(t(`sstatus.${s.status}`))}</span>
                            ${s.plan ? `<span class="badge badge-subtle" style="margin-left:3px">${esc(s.plan)}</span>` : ""}
                            <div style="font-size:11px;color:var(--dim);margin-top:3px">
                              ${esc(t(`cycle.${s.billingCycle}`))}
                              ${renewDateLabel(s) ? ` · ${esc(renewDateLabel(s))}` : ""}
                              ${s.daysUntilRenew !== null ? ` <span style="color:${s.daysUntilRenew <= 5 ? "var(--warn)" : "var(--dim)"}">(${esc(fmtWhen(s.daysUntilRenew))})</span>` : ""}
                            </div>
                            ${priceLabel ? `<div style="font-size:11px;color:var(--fg-2)">${esc(priceLabel)}</div>` : ""}
                          </td>
                          <td>${billingCell}</td>
                          <td><span style="font-size:11.5px;color:${wins.length ? "var(--fg)" : "var(--dim)"}">${esc(quotaSummary)}</span></td>
                          <td style="max-width:190px;white-space:normal">
                            <div style="font-size:11.5px">${esc(maskInlineEmails(s.loginLocation || "-"))}</div>
                            ${s.usageTag ? `<span class="badge badge-subtle" style="margin-top:2px">${esc(s.usageTag)}</span>` : ""}
                          </td>
                          <td style="white-space:nowrap">
                            <button class="btn btn-sm" data-confirm-renew="${esc(s.id)}" type="button" title="${esc(t("svc.renewBtnTitle"))}">${esc(t("svc.renewBtn"))}</button>
                            <button class="btn btn-sm" data-edit-kind="service" data-edit-id="${esc(s.id)}" type="button">${esc(t("action.edit"))}</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join("")}
                </tbody>
              </table>`
            : `<div class="empty-box">${esc(ctx.filtered ? t("svc.emptyFiltered") : t("svc.emptyAll"))}${resetBtn}</div>`
        }
      </div>
    `;
  }

  // =========================================================================
  // View 4: Subscription Spend Timeline + Transaction Ledger
  // =========================================================================
  const VIZ_SLOTS = [
    "var(--viz-1)",
    "var(--viz-2)",
    "var(--viz-3)",
    "var(--viz-4)",
    "var(--viz-5)",
    "var(--viz-6)",
  ];
  const VIZ_MUTED = "var(--viz-muted)";
  const DAY_MS = 86400000;

  const REGION_SLOT_MAP = {
    US: 0,
    TR: 1,
    CN: 2,
    EU: 3,
    JP: 4,
    HK: 5,
    UK: 3,
    OTHER: -1,
  };

  function parseIsoDayUtc(str) {
    const m = String(str || "").trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    if (!Number.isFinite(y) || mo < 0 || mo > 11 || d < 1 || d > 31) return null;
    return Date.UTC(y, mo, d);
  }

  function todayDayUtc() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function addMonthsUtc(ts, deltaMonths) {
    const dt = new Date(ts);
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + deltaMonths;
    const d = dt.getUTCDate();
    const base = new Date(Date.UTC(y, m, 1));
    const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
    return Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), Math.min(d, lastDay));
  }

  function addCycleEndUtc(startTs, cycle, planText) {
    const c = String(cycle || "").toLowerCase();
    const plan = String(planText || "");
    if (c === "yearly" || /年付|yearly|annual/i.test(plan)) return addMonthsUtc(startTs, 12);
    if (c === "quarterly" || /季付|quarter/i.test(plan)) return addMonthsUtc(startTs, 3);
    if (c === "weekly" || /周付|weekly/i.test(plan)) return startTs + 7 * DAY_MS;
    return addMonthsUtc(startTs, 1);
  }

  function fmtUtcDay(ts) {
    if (!Number.isFinite(ts)) return "-";
    const dt = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }

  function fmtMonthRangeTitle(startTs, endTs) {
    const s = new Date(startTs);
    const e = new Date(endTs - DAY_MS);
    return I18N ? I18N.fmtMonthRange(s, e) : `${s.getUTCFullYear()}-${s.getUTCMonth() + 1} – ${e.getUTCFullYear()}-${e.getUTCMonth() + 1}`;
  }

  function formatCompactMoney(amount, currency = "USD", status = "paid") {
    if (status === "trial" && (amount === 0 || amount === null || amount === undefined)) {
      return t("tl.trialZero");
    }
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "";
    const cur = String(currency || "USD").toUpperCase();
    const sym = CURRENCY_SYMBOLS[cur] ?? `${cur} `;
    const n = Number(amount);
    if (n === 0) return `${sym}0`;
    const numStr =
      Math.abs(n) >= 1000
        ? Math.round(n).toLocaleString("en-US")
        : Number.isInteger(n)
          ? String(n)
          : String(Number(n.toFixed(2)));
    return `${sym}${numStr}`;
  }

  function formatFullMoney(amount, currency = "USD") {
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return t("tl.noAmount");
    const cur = String(currency || "USD").toUpperCase();
    const sym = CURRENCY_SYMBOLS[cur] || "";
    const n = Number(amount);
    const numStr = Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(2);
    return sym ? `${sym}${numStr} ${cur}` : `${numStr} ${cur}`;
  }

  function estimateTxDisplay(tx, displayCurrency, rates) {
    const target = String(displayCurrency || "CNY").toUpperCase();
    const cur = String(tx.currency || "USD").toUpperCase();
    if (tx.amount !== null && tx.amount !== undefined && Number.isFinite(Number(tx.amount)) && cur === target) {
      return { value: Number(tx.amount), estimated: false };
    }
    if (tx.amountCny !== null && tx.amountCny !== undefined && Number.isFinite(Number(tx.amountCny))) {
      const cnyVal = Number(tx.amountCny);
      if (target === "CNY") return { value: cnyVal, estimated: false };
      const conv = convertCurrency(cnyVal, "CNY", target, rates);
      if (conv !== null) return { value: Number(conv.toFixed(2)), estimated: true };
    }
    if (tx.amount !== null && tx.amount !== undefined && Number.isFinite(Number(tx.amount))) {
      const conv = convertCurrency(Number(tx.amount), cur, target, rates);
      if (conv !== null) return { value: Number(conv.toFixed(2)), estimated: true };
    }
    return { value: null, estimated: false };
  }

  function classifyTxPayment(tx, svc, mnt, catalogCards) {
    // 1. Structured cardId takes top priority (language-independent)
    if (tx.cardId) {
      const matchedCard = (catalogCards || []).find((c) => c.id === tx.cardId);
      if (matchedCard) {
        return {
          key: `card:${matchedCard.id}`,
          label: matchedCard.last4 ? `${matchedCard.name} ${matchedCard.last4}` : matchedCard.name,
        };
      }
    }

    const pm = String(tx.paymentMethod || "").trim();
    const pmLow = pm.toLowerCase();

    // 2. Payment method string matching registered cards or known rails
    if (pm) {
      for (const c of catalogCards || []) {
        const last4 = String(c.last4 || "").trim();
        const name = String(c.name || "").trim();
        const hitLast4 =
          last4.length >= 4 &&
          new RegExp(`(?<!\\d)${last4.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}(?!\\d)`).test(pm);
        const hitName = name.length >= 3 && pmLow.includes(name.toLowerCase());
        if (hitLast4 || hitName) {
          return { key: `card:${c.id}`, label: last4 ? `${c.name} ${last4}` : c.name };
        }
      }
      if (/余额|balance|gift\s*card|礼品卡/i.test(pm)) {
        return { key: "rail:balance", label: t("tl.railBalance") };
      }
      if (/土区|土耳其|apple-tr/i.test(pm) || String(tx.currency || "").toUpperCase() === "TRY") {
        return { key: "rail:apple-tr", label: t("ch.apple-tr.short") };
      }
      if (/google\s*play|gplay|google-play/i.test(pm)) {
        return { key: "rail:google-play", label: t("tl.railGooglePlay") };
      }
      if (/paypal/i.test(pm)) {
        return { key: "rail:paypal", label: t("tl.railPayPal") };
      }
      if (/app\s*store|apple/i.test(pm)) {
        return { key: "rail:apple-store", label: t("tl.railAppStore") };
      }
      if (/官网|直付|direct|stripe/i.test(pm)) {
        return { key: "rail:direct", label: t("tl.railDirect") };
      }
      const primary = pm.split(/[·；;/（(]/)[0].trim().slice(0, 18);
      if (primary) {
        return { key: `custom:${primary.toLowerCase()}`, label: maskInlineEmails(primary) };
      }
    }

    // 3. Direct card bound to service
    if (svc?.cards?.length) {
      const c = svc.cards[0];
      return { key: `card:${c.id}`, label: c.last4 ? `${c.name} ${c.last4}` : c.name };
    }
    // 4. Card bound to maintainer
    if (mnt?.cards?.length) {
      const c = mnt.cards[0];
      return { key: `card:${c.id}`, label: c.last4 ? `${c.name} ${c.last4}` : c.name };
    }
    // 5. Maintainer channel fallback
    if (mnt?.channel === "apple-tr") return { key: "rail:apple-tr", label: t("ch.apple-tr.short") };
    if (mnt?.channel === "google-play") return { key: "rail:google-play", label: t("tl.railGooglePlay") };
    if (mnt?.channel === "paypal") return { key: "rail:paypal", label: t("tl.railPayPal") };
    if (mnt?.channel === "apple" || mnt?.channel === "apple-us" || mnt?.channel === "apple-other") {
      return { key: "rail:apple-store", label: t("tl.railAppStore") };
    }
    if (mnt?.channel === "direct") return { key: "rail:direct", label: t("tl.railDirect") };
    return { key: "rail:other", label: t("tl.otherPayment") };
  }

  function classifyTxRegion(tx, mnt) {
    const pm = String(tx.paymentMethod || "");
    const cur = String(tx.currency || "").toUpperCase();
    const reg = String(mnt?.region || "").trim().toUpperCase();
    const ch = String(mnt?.channel || "");

    if (ch === "apple-tr" || reg === "TR" || cur === "TRY" || /土区|土耳其/i.test(pm)) return "TR";
    if (ch === "apple-us" || reg === "US" || /美区|美国/i.test(pm)) return "US";
    if (reg === "CN" || cur === "CNY" || /国区|中国|支付宝|微信/i.test(pm)) return "CN";
    if (reg === "EU" || cur === "EUR" || /欧区|欧洲/i.test(pm)) return "EU";
    if (reg === "UK" || reg === "GB" || cur === "GBP") return "UK";
    if (reg === "JP" || cur === "JPY" || /日区|日本/i.test(pm)) return "JP";
    if (reg === "HK" || cur === "HKD" || /港区|香港/i.test(pm)) return "HK";
    if (cur === "USD") return "US";
    return "OTHER";
  }

  function buildStableTimelinePalette(d, colorBy) {
    const map = new Map();
    if (colorBy === "region") {
      for (const [k, slot] of Object.entries(REGION_SLOT_MAP)) {
        map.set(k, {
          key: k,
          label: t(`region.${k}`),
          color: slot >= 0 ? VIZ_SLOTS[slot] : VIZ_MUTED,
          order: slot >= 0 ? slot : 99,
        });
      }
      return map;
    }

    const catalogCards = d?.catalog?.cards || d?.paymentCards || [];
    const allM = new Map((d?.maintainers || []).map((m) => [m.id, m]));
    const allS = new Map((d?.services || []).map((s) => [s.id, s]));
    const counts = new Map();
    const labels = new Map();

    for (const c of catalogCards) {
      const key = `card:${c.id}`;
      labels.set(key, c.last4 ? `${c.name} ${c.last4}` : c.name);
      if (!counts.has(key)) counts.set(key, 0);
    }

    const touch = (cat) => {
      labels.set(cat.key, cat.label);
      counts.set(cat.key, (counts.get(cat.key) || 0) + 1);
    };

    for (const tx of d?.transactions || []) {
      const svc = tx.serviceId ? allS.get(tx.serviceId) : null;
      const mnt = tx.maintainerId ? allM.get(tx.maintainerId) : svc?.maintainerId ? allM.get(svc.maintainerId) : null;
      touch(classifyTxPayment(tx, svc, mnt, catalogCards));
    }
    for (const s of d?.services || []) {
      if (s.daysUntilRenew !== null) {
        const mnt = s.maintainerId ? allM.get(s.maintainerId) : null;
        touch(classifyTxPayment({ paymentMethod: "", currency: s.currency, cardId: s.cardIds?.[0] || "" }, s, mnt, catalogCards));
      }
    }

    const railPriority = ["rail:apple-store", "rail:balance", "rail:apple-tr", "rail:google-play", "rail:paypal", "rail:direct"];
    const orderedKeys = [...counts.keys()]
      .filter((k) => k !== "rail:other" && (counts.get(k) || 0) > 0)
      .sort((a, b) => {
        const aCard = a.startsWith("card:") ? 0 : 1;
        const bCard = b.startsWith("card:") ? 0 : 1;
        if (aCard !== bCard) return aCard - bCard;
        if (aCard === 0) {
          return (
            catalogCards.findIndex((c) => `card:${c.id}` === a) -
            catalogCards.findIndex((c) => `card:${c.id}` === b)
          );
        }
        const aRail = railPriority.indexOf(a);
        const bRail = railPriority.indexOf(b);
        if (aRail >= 0 || bRail >= 0) {
          return (aRail >= 0 ? aRail : 99) - (bRail >= 0 ? bRail : 99);
        }
        return (counts.get(b) || 0) - (counts.get(a) || 0) || a.localeCompare(b);
      });

    orderedKeys.forEach((key, idx) => {
      if (idx < VIZ_SLOTS.length) {
        map.set(key, { key, label: labels.get(key) || key, color: VIZ_SLOTS[idx], order: idx });
      } else {
        map.set(key, { key: "rail:other", label: t("tl.otherPayment"), color: VIZ_MUTED, order: 99 });
      }
    });
    map.set("rail:other", { key: "rail:other", label: t("tl.otherPayment"), color: VIZ_MUTED, order: 99 });
    return map;
  }

  function matchTxStatusFilter(status) {
    if (state.tlStatus === "all") return true;
    if (state.tlStatus === "paid") return status === "paid";
    if (state.tlStatus === "trial") return status === "trial";
    if (state.tlStatus === "stopped") {
      return status === "cancelled" || status === "refunding" || status === "refunded";
    }
    return true;
  }

  function shortPlanLabel(plan, product) {
    const raw = String(plan || "").trim();
    if (!raw) return getProductMeta(product).short;
    const clean = raw.split(/[（(；;，,]/)[0].trim();
    return clean.length > 28 ? `${clean.slice(0, 27)}…` : clean;
  }

  function composeRowTitle(plan, product) {
    const prodShort = getProductMeta(product).short;
    const planShort = shortPlanLabel(plan, product);
    const low = planShort.toLowerCase();
    const hasBrand =
      low.includes(prodShort.toLowerCase()) ||
      (product === "agy" && /^(google|gemini|antigravity)/i.test(planShort)) ||
      (product === "openai" && /^(chatgpt|openai)/i.test(planShort));
    return hasBrand ? planShort : `${prodShort} ${planShort}`;
  }

  function cleanAccountDisplay(email) {
    return String(email || "").replace(/^apple[：:]\s*/i, "").trim();
  }

  function approxLabelWidthPx(text) {
    let w = 0;
    for (const ch of String(text || "")) {
      w += ch.charCodeAt(0) > 255 ? 10.5 : 6.4;
    }
    return w;
  }

  function buildTimelineModel(ctx, plotW) {
    const d = state.data;
    const dispCur = getDisplayCurrency();
    const rates = getRates();
    const catalogCards = d?.catalog?.cards || d?.paymentCards || [];
    const allM = new Map((d?.maintainers || []).map((m) => [m.id, m]));
    const allS = new Map((d?.services || []).map((s) => [s.id, s]));
    const todayTs = todayDayUtc();

    const paletteMap = buildStableTimelinePalette(d, state.tlColorBy);
    const resolveSeries = (tx, svc, mnt) => {
      if (state.tlColorBy === "region") {
        const rk = classifyTxRegion(tx, mnt);
        return paletteMap.get(rk) || paletteMap.get("OTHER");
      }
      const pk = classifyTxPayment(tx, svc, mnt, catalogCards).key;
      return paletteMap.get(pk) || paletteMap.get("rail:other");
    };

    const statusTxs = ctx.transactions.filter((tx) => matchTxStatusFilter(tx.status));

    const rowMap = new Map();
    const ensureRow = (key, init) => {
      if (!rowMap.has(key)) {
        rowMap.set(key, {
          key,
          product: init.product || "other",
          serviceId: init.serviceId || "",
          title: init.title || "",
          sub: init.sub || "",
          rawEmail: init.rawEmail || "",
          service: init.service || null,
          maintainer: init.maintainer || null,
          txs: [],
          segments: [],
          gaps: [],
          latestEndTs: 0,
          hasActiveCycle: false,
        });
      }
      return rowMap.get(key);
    };

    for (const tx of statusTxs) {
      const startTs = parseIsoDayUtc(tx.date);
      if (startTs === null) continue;
      const svc = tx.serviceId
        ? allS.get(tx.serviceId)
        : (d?.services || []).find((s) => s.email && s.email === tx.accountEmail && s.product === tx.product) || null;
      const mnt = tx.maintainerId
        ? allM.get(tx.maintainerId)
        : svc?.maintainerId
          ? allM.get(svc.maintainerId)
          : null;

      const cleanMail = cleanAccountDisplay(svc?.email || tx.accountEmail);
      const rowKey = svc ? `svc::${svc.id}` : `raw::${tx.product}::${cleanMail.toLowerCase() || tx.id}`;
      const title = composeRowTitle(svc?.plan || tx.plan, tx.product);
      const aliasOrMail = svc?.magpie?.alias || cleanMail || t("svc.notSet");

      const row = ensureRow(rowKey, {
        product: tx.product,
        serviceId: svc?.id || "",
        title,
        sub: aliasOrMail,
        rawEmail: cleanMail,
        service: svc,
        maintainer: mnt,
      });
      row.txs.push({ tx, startTs, svc, mnt });
    }

    if (state.tlStatus === "all" || state.tlStatus === "paid") {
      for (const svc of ctx.services) {
        if (svc.daysUntilRenew === null) continue;
        const rowKey = `svc::${svc.id}`;
        if (!rowMap.has(rowKey)) {
          const mnt = svc.maintainerId ? allM.get(svc.maintainerId) : null;
          ensureRow(rowKey, {
            product: svc.product,
            serviceId: svc.id,
            title: composeRowTitle(svc.plan, svc.product),
            sub: svc.magpie?.alias || svc.email,
            rawEmail: svc.email,
            service: svc,
            maintainer: mnt,
          });
        }
      }
    }

    let globalMinStart = Infinity;
    let globalMaxEnd = 0;

    for (const row of rowMap.values()) {
      row.txs.sort((a, b) => a.startTs - b.startTs || Number(a.tx.amount || 0) - Number(b.tx.amount || 0));

      for (let i = 0; i < row.txs.length; i++) {
        const cur = row.txs[i];
        const next = row.txs[i + 1];
        let segStart = cur.startTs;
        let segEnd = addCycleEndUtc(cur.startTs, cur.svc?.billingCycle, cur.tx.plan);

        if (next) {
          if (next.startTs > cur.startTs && next.startTs < segEnd) {
            segEnd = next.startTs;
          } else if (next.startTs === cur.startTs) {
            segEnd = cur.startTs + 4 * DAY_MS;
          }
        }
        if (i > 0 && row.txs[i - 1].startTs === cur.startTs) {
          segStart = cur.startTs + 4 * DAY_MS;
        }
        if (segEnd <= segStart) segEnd = segStart + 3 * DAY_MS;

        const series = resolveSeries(cur.tx, cur.svc, cur.mnt);
        const dispInfo = estimateTxDisplay(cur.tx, dispCur, rates);
        row.segments.push({
          kind: "recorded",
          tx: cur.tx,
          serviceId: row.serviceId,
          startTs: segStart,
          realDateTs: cur.startTs,
          endTs: segEnd,
          status: cur.tx.status || "paid",
          seriesKey: series.key,
          seriesLabel: series.label,
          color: series.color,
          priceLabel: formatCompactMoney(cur.tx.amount, cur.tx.currency, cur.tx.status),
          fullMoney: formatFullMoney(cur.tx.amount, cur.tx.currency),
          dispValue: dispInfo.value,
          dispEstimated: dispInfo.estimated,
          dispCurrency: dispCur,
          txCurrency: String(cur.tx.currency || "USD").toUpperCase(),
          plan: cur.tx.plan || cur.svc?.plan || "",
          paymentMethod: cur.tx.paymentMethod || series.label,
        });

        if (segStart < globalMinStart) globalMinStart = segStart;
        if (segEnd > globalMaxEnd) globalMaxEnd = segEnd;
        if (segEnd > row.latestEndTs) row.latestEndTs = segEnd;
        if (cur.tx.status === "paid" && segEnd >= todayTs) row.hasActiveCycle = true;
      }

      for (let i = 0; i < row.segments.length - 1; i++) {
        const a = row.segments[i];
        const b = row.segments[i + 1];
        if (b.startTs - a.endTs > 2 * DAY_MS) {
          row.gaps.push({ fromTs: a.endTs, toTs: b.startTs });
        }
      }

      const svc = row.service;
      if (
        svc &&
        svc.status === "active" &&
        svc.autoRenew &&
        svc.billingCycle !== "payg" &&
        svc.daysUntilRenew !== null &&
        (state.tlStatus === "all" || state.tlStatus === "paid")
      ) {
        const nextStart = todayTs + svc.daysUntilRenew * DAY_MS;
        const nextEnd = addCycleEndUtc(nextStart, svc.billingCycle, svc.plan);
        if (nextStart >= row.latestEndTs - 2 * DAY_MS) {
          const lastSeg = row.segments[row.segments.length - 1];
          if (lastSeg && nextStart < lastSeg.endTs && nextStart > lastSeg.startTs + 2 * DAY_MS) {
            lastSeg.endTs = nextStart;
          }
          const fakeTx = { paymentMethod: "", currency: svc.currency || "USD", cardId: svc.cardIds?.[0] || "" };
          const series = resolveSeries(fakeTx, svc, row.maintainer);
          const dispInfo = estimateTxDisplay({ amount: svc.price, currency: svc.currency, amountCny: null }, dispCur, rates);
          row.segments.push({
            kind: "upcoming",
            tx: null,
            serviceId: svc.id,
            startTs: nextStart,
            realDateTs: nextStart,
            endTs: nextEnd,
            status: "upcoming",
            daysUntil: svc.daysUntilRenew,
            seriesKey: series.key,
            seriesLabel: series.label,
            color: series.color,
            priceLabel: formatCompactMoney(svc.price, svc.currency, "paid"),
            fullMoney: formatFullMoney(svc.price, svc.currency),
            dispValue: dispInfo.value,
            dispEstimated: true,
            dispCurrency: dispCur,
            txCurrency: String(svc.currency || "USD").toUpperCase(),
            plan: svc.plan || "",
            paymentMethod: series.label,
          });
          row.hasActiveCycle = true;
          if (nextStart < globalMinStart) globalMinStart = nextStart;
          if (nextEnd > globalMaxEnd) globalMaxEnd = nextEnd;
          if (nextEnd > row.latestEndTs) row.latestEndTs = nextEnd;
        }
      }
    }

    let effectiveRange = state.tlRange;
    if (effectiveRange === "auto") {
      if (!Number.isFinite(globalMinStart)) {
        effectiveRange = "3m";
      } else {
        const spanDays = (Math.max(todayTs, globalMaxEnd) - globalMinStart) / DAY_MS;
        if (spanDays <= 100) effectiveRange = "3m";
        else if (spanDays <= 200) effectiveRange = "6m";
        else if (spanDays <= 400) effectiveRange = "1y";
        else effectiveRange = "all";
      }
    }

    const nowDate = new Date(todayTs);
    let windowStart;
    let windowEnd;
    if (effectiveRange === "all") {
      const minD = Number.isFinite(globalMinStart)
        ? new Date(globalMinStart)
        : new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - 2, 1));
      const maxTs = Math.max(todayTs + 35 * DAY_MS, globalMaxEnd || todayTs + 35 * DAY_MS);
      const maxD = new Date(maxTs);
      windowStart = Date.UTC(minD.getUTCFullYear(), minD.getUTCMonth(), 1);
      windowEnd = Date.UTC(maxD.getUTCFullYear(), maxD.getUTCMonth() + 1, 1);
      if (windowEnd - windowStart < 85 * DAY_MS) {
        windowStart = addMonthsUtc(windowEnd, -3);
      }
    } else {
      const monthCountMap = { "3m": 3, "6m": 6, "1y": 12, "3y": 36 };
      const months = monthCountMap[effectiveRange] || 3;
      const anchorEndMonth = nowDate.getUTCMonth() + 2 + state.tlOffsetMonths;
      windowEnd = Date.UTC(nowDate.getUTCFullYear(), anchorEndMonth, 1);
      windowStart = addMonthsUtc(windowEnd, -months);
    }

    const allRows = [...rowMap.values()].sort((a, b) => {
      if (a.hasActiveCycle !== b.hasActiveCycle) return a.hasActiveCycle ? -1 : 1;
      return (
        b.latestEndTs - a.latestEndTs ||
        (b.service?.monthlyCny || 0) - (a.service?.monthlyCny || 0) ||
        a.title.localeCompare(b.title)
      );
    });
    const visibleRows = allRows.filter((r) =>
      r.segments.some((seg) => seg.endTs > windowStart && seg.startTs < windowEnd),
    );

    const ticks = [];
    {
      let cur = windowStart;
      let safety = 0;
      while (cur <= windowEnd && safety < 240) {
        const dt = new Date(cur);
        ticks.push({ ts: cur, year: dt.getUTCFullYear(), monthIndex: dt.getUTCMonth() });
        cur = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1);
        safety++;
      }
    }
    const totalMonths = Math.max(1, ticks.length - 1);
    const pxPerMonth = plotW / totalMonths;
    const labelStep = pxPerMonth >= 42 ? 1 : pxPerMonth >= 22 ? 2 : pxPerMonth >= 12 ? 3 : 6;

    const legendMap = new Map();
    const statusFlags = {
      cancelled: false,
      refunding: false,
      refunded: false,
      trial: false,
      upcoming: false,
      gap: false,
    };
    let windowPaidCount = 0;
    let windowPaidDisplay = 0;
    let windowHasEst = false;

    for (const row of visibleRows) {
      if (row.gaps.some((g) => g.toTs > windowStart && g.fromTs < windowEnd)) {
        statusFlags.gap = true;
      }
      for (const seg of row.segments) {
        if (seg.endTs <= windowStart || seg.startTs >= windowEnd) continue;
        if (seg.status === "cancelled") statusFlags.cancelled = true;
        else if (seg.status === "refunding") statusFlags.refunding = true;
        else if (seg.status === "refunded") statusFlags.refunded = true;
        else if (seg.status === "trial") statusFlags.trial = true;
        else if (seg.status === "upcoming") statusFlags.upcoming = true;

        if (seg.kind === "recorded") {
          const entry = legendMap.get(seg.seriesKey) || {
            key: seg.seriesKey,
            label: seg.seriesLabel,
            color: seg.color,
            order: paletteMap.get(seg.seriesKey)?.order ?? 99,
            count: 0,
          };
          entry.count++;
          legendMap.set(seg.seriesKey, entry);

          if (seg.status === "paid") {
            windowPaidCount++;
            if (seg.dispValue !== null) {
              windowPaidDisplay += seg.dispValue;
              if (seg.dispEstimated) windowHasEst = true;
            }
          }
        } else if (!legendMap.has(seg.seriesKey)) {
          legendMap.set(seg.seriesKey, {
            key: seg.seriesKey,
            label: seg.seriesLabel,
            color: seg.color,
            order: paletteMap.get(seg.seriesKey)?.order ?? 99,
            count: 0,
          });
        }
      }
    }

    const legend = [...legendMap.values()].sort(
      (a, b) => a.order - b.order || b.count - a.count || a.label.localeCompare(b.label),
    );
    if (state.tlHighlightKey && !legend.some((x) => x.key === state.tlHighlightKey)) {
      state.tlHighlightKey = null;
    }

    return {
      effectiveRange,
      windowStart,
      windowEnd,
      todayTs,
      allRows,
      visibleRows,
      ticks,
      labelStep,
      legend,
      statusFlags,
      windowPaidCount,
      windowPaidDisplay: Number(windowPaidDisplay.toFixed(2)),
      windowHasEst,
      dispCur,
    };
  }

  function renderTimelineChartPanel(ctx) {
    const mainEl = $("#mainView");
    const containerW = mainEl ? mainEl.clientWidth : 1040;
    const leftColW = containerW < 720 ? 162 : 210;
    const plotW = Math.max(460, Math.round(containerW - leftColW - 34));
    const model = buildTimelineModel(ctx, plotW);

    const resetBtn =
      ctx.filtered || state.tlStatus !== "all"
        ? ` <button class="btn btn-sm" data-reset-filters type="button" style="margin-left:8px">${esc(t("action.resetFilters"))}</button>`
        : "";

    const rangeOptions = [
      ["3m", t("tl.range3m")],
      ["6m", t("tl.range6m")],
      ["1y", t("tl.range1y")],
      ["3y", t("tl.range3y")],
      ["all", t("tl.rangeAll")],
    ];
    const statusOptions = [
      ["all", t("tl.statusAll")],
      ["paid", t("tl.statusPaid")],
      ["trial", t("tl.statusTrial")],
      ["stopped", t("tl.statusStopped")],
    ];

    const chevLeft = `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 2.5 4 6l3.5 3.5"/></svg>`;
    const chevRight = `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>`;

    const controlsHtml = `
      <div class="tl-bar">
        <div class="tl-bar-left">
          <div class="segs" role="group" aria-label="${esc(t("tl.ariaRange"))}">
            ${rangeOptions
              .map(
                ([k, lbl]) =>
                  `<button class="opt ${model.effectiveRange === k ? "active" : ""}" type="button" data-tl-range="${k}">${esc(lbl)}</button>`,
              )
              .join("")}
          </div>
          <div class="tl-nav">
            <button class="tl-nav-btn" type="button" data-tl-step="-1" ${model.effectiveRange === "all" ? "disabled" : ""} title="${esc(t("tl.prevPage"))}" aria-label="${esc(t("tl.prevPage"))}">${chevLeft}</button>
            <span class="tl-range-label">${esc(fmtMonthRangeTitle(model.windowStart, model.windowEnd))}</span>
            <button class="tl-nav-btn" type="button" data-tl-step="1" ${model.effectiveRange === "all" ? "disabled" : ""} title="${esc(t("tl.nextPage"))}" aria-label="${esc(t("tl.nextPage"))}">${chevRight}</button>
            ${state.tlOffsetMonths !== 0 && model.effectiveRange !== "all" ? `<button class="btn btn-sm" type="button" data-tl-today>${esc(t("tl.today"))}</button>` : ""}
          </div>
        </div>
        <div class="tl-bar-right">
          <div class="segs" role="group" aria-label="${esc(t("tl.ariaStatus"))}">
            ${statusOptions
              .map(
                ([k, lbl]) =>
                  `<button class="opt ${state.tlStatus === k ? "active" : ""}" type="button" data-tl-status="${k}">${esc(lbl)}</button>`,
              )
              .join("")}
          </div>
          <div class="segs" role="group" aria-label="${esc(t("tl.ariaColor"))}">
            <button class="opt ${state.tlColorBy === "payment" ? "active" : ""}" type="button" data-tl-color="payment">${esc(t("tl.colorPayment"))}</button>
            <button class="opt ${state.tlColorBy === "region" ? "active" : ""}" type="button" data-tl-color="region">${esc(t("tl.colorRegion"))}</button>
          </div>
        </div>
      </div>
    `;

    state.tlSegMeta = [];
    state.tlEffectiveRange = model.effectiveRange;

    if (!model.visibleRows.length) {
      const emptyMsg =
        model.allRows.length > 0
          ? `${esc(t("tl.emptyWindow", { range: fmtMonthRangeTitle(model.windowStart, model.windowEnd) }))}<button class="btn btn-sm" type="button" data-tl-range="all" style="margin-left:8px">${esc(t("tl.jumpAll"))}</button>`
          : ctx.filtered || state.tlStatus !== "all"
            ? `${esc(t("tl.emptyFiltered"))}${resetBtn}`
            : esc(t("tl.emptyAll"));
      return `
        <div class="panel tl-panel">
          <div class="panel-hd">
            <h3>${ICONS.timeline} ${esc(t("tl.title"))} <span class="badge badge-subtle">0</span></h3>
            <button class="btn btn-sm btn-primary" data-create="transaction" type="button">${esc(t("tl.addTx"))}</button>
          </div>
          ${controlsHtml}
          <div class="empty-box" style="padding:24px">${emptyMsg}</div>
        </div>
      `;
    }

    const AXIS_H = 30;
    const ROW_H = 38;
    const PILL_H = 20;
    const PILL_TOP = (ROW_H - PILL_H) / 2;
    const svgH = AXIS_H + model.visibleRows.length * ROW_H;
    const spanMs = Math.max(DAY_MS, model.windowEnd - model.windowStart);
    const xOf = (ts) => ((ts - model.windowStart) / spanMs) * plotW;

    const leftRowsHtml = model.visibleRows
      .map((row, rIdx) => {
        const pm = getProductMeta(row.product);
        const mark = getProductMark(row.product);
        const maskedSub = maskText(row.sub);
        const clickable = Boolean(row.serviceId);
        return `
          <div class="tl-row-hd ${clickable ? "clickable" : ""}" data-tl-row="${rIdx}" ${clickable ? `data-open-type="service" data-open-id="${esc(row.serviceId)}"` : ""} title="${esc(row.title)} · ${esc(maskedSub)}">
            <span class="tl-prod-dot ${pm.cls}">${mark}</span>
            <div class="tl-row-meta">
              <div class="tl-row-title">${esc(row.title)}</div>
              <div class="tl-row-sub">${esc(maskedSub)}</div>
            </div>
          </div>
        `;
      })
      .join("");

    const todayLabel = t("tl.today");
    const todayPillW = I18N && I18N.getLang() === "zh" ? 32 : 42;
    const hasToday = model.todayTs >= model.windowStart && model.todayTs <= model.windowEnd;
    const todayX = hasToday ? xOf(model.todayTs) : -999;
    const todayPillX = hasToday ? Math.max(2, Math.min(plotW - todayPillW - 2, todayX - todayPillW / 2)) : -999;
    const todayLeft = todayPillX - 4;
    const todayRight = todayPillX + todayPillW + 4;

    const axisSvgParts = [];
    axisSvgParts.push(`<rect class="tl-axis-bg" x="0" y="0" width="${plotW}" height="${AXIS_H}" />`);
    axisSvgParts.push(`<line class="tl-axis-sep" x1="0" y1="${AXIS_H}" x2="${plotW}" y2="${AXIS_H}" />`);

    let lastLabelRight = -999;
    model.ticks.forEach((tk, idx) => {
      const x = xOf(tk.ts);
      if (x < -1 || x > plotW + 1) return;
      if (idx > 0 && idx < model.ticks.length - 1) {
        axisSvgParts.push(
          `<line class="tl-grid-v" x1="${x.toFixed(1)}" y1="${AXIS_H}" x2="${x.toFixed(1)}" y2="${svgH}" />`,
        );
      }
      const isJan = tk.monthIndex === 0;
      const showLabel = isJan || idx % model.labelStep === 0;
      if (showLabel && x <= plotW - 26) {
        const text = I18N ? I18N.fmtMonthTick(tk.year, tk.monthIndex) : isJan ? String(tk.year) : String(tk.monthIndex + 1);
        const lx = Math.max(6, x + 5);
        const estW = approxLabelWidthPx(text) + 4;
        const hitsToday = hasToday && !(lx + estW < todayLeft || lx > todayRight);
        if (!hitsToday && lx >= lastLabelRight + 6) {
          axisSvgParts.push(
            `<text class="tl-axis-txt ${isJan ? "is-year" : ""}" x="${lx.toFixed(1)}" y="19">${esc(text)}</text>`,
          );
          lastLabelRight = lx + estW;
        }
      }
    });

    const rowsBgParts = [];
    model.visibleRows.forEach((row, rIdx) => {
      const y = AXIS_H + rIdx * ROW_H;
      rowsBgParts.push(
        `<rect class="tl-row-bg" data-tl-row="${rIdx}" x="0" y="${y}" width="${plotW}" height="${ROW_H}" />`,
      );
      if (rIdx < model.visibleRows.length - 1) {
        rowsBgParts.push(
          `<line class="tl-grid-h" x1="0" y1="${y + ROW_H}" x2="${plotW}" y2="${y + ROW_H}" />`,
        );
      }
    });

    const gapParts = [];
    const segParts = [];
    const activeHighlight = state.tlHighlightKey;

    model.visibleRows.forEach((row, rIdx) => {
      const rowY = AXIS_H + rIdx * ROW_H;
      const cy = rowY + ROW_H / 2;

      for (const g of row.gaps) {
        if (g.toTs <= model.windowStart || g.fromTs >= model.windowEnd) continue;
        const gx1 = Math.max(0, xOf(g.fromTs)) + 2;
        const gx2 = Math.min(plotW, xOf(g.toTs)) - 2;
        if (gx2 - gx1 >= 6) {
          gapParts.push(
            `<line class="tl-gap-line" x1="${gx1.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${gx2.toFixed(1)}" y2="${cy.toFixed(1)}" />`,
          );
        }
      }

      const visSegs = row.segments.filter((seg) => seg.endTs > model.windowStart && seg.startTs < model.windowEnd);
      let prevShownPrice = null;
      let prevShownSeries = null;
      let prevShownStatus = null;

      visSegs.forEach((seg, sIdx) => {
        const rawX1 = xOf(seg.startTs);
        const rawX2 = xOf(seg.endTs);
        const clippedLeft = rawX1 < 0;
        const clippedRight = rawX2 > plotW;
        const nextSeg = visSegs[sIdx + 1];
        const prevSeg = visSegs[sIdx - 1];
        const touchesPrev = prevSeg && Math.abs(seg.startTs - prevSeg.endTs) <= DAY_MS;
        const touchesNext = nextSeg && Math.abs(nextSeg.startTs - seg.endTs) <= DAY_MS;

        const x1 = Math.max(0, rawX1) + (touchesPrev && !clippedLeft ? 1 : 0);
        const x2 = Math.min(plotW, rawX2) - (touchesNext && !clippedRight ? 1 : 0);
        const w = Math.max(6, x2 - x1);
        const pillY = rowY + PILL_TOP;
        const rx = Math.min(10, w / 2);

        const segIdx = state.tlSegMeta.length;
        state.tlSegMeta.push({
          rowIdx: rIdx,
          rowTitle: row.title,
          rowSub: maskText(row.sub),
          kind: seg.kind,
          txId: seg.tx?.id || "",
          serviceId: seg.serviceId || "",
          status: seg.status,
          daysUntil: seg.daysUntil ?? null,
          statusLabel: seg.status === "upcoming" ? t("tl.statusScheduled") : t(`tstatus.${seg.status}`),
          seriesKey: seg.seriesKey,
          seriesLabel: seg.seriesLabel,
          color: seg.color,
          fullMoney: seg.fullMoney,
          dispValue: seg.dispValue,
          dispEstimated: seg.dispEstimated,
          dispCurrency: seg.dispCurrency,
          txCurrency: seg.txCurrency,
          startStr: fmtUtcDay(seg.realDateTs),
          endStr: fmtUtcDay(seg.endTs),
          plan: seg.plan,
          paymentMethod: maskInlineEmails(seg.paymentMethod),
        });

        const isDimmed = activeHighlight && seg.seriesKey !== activeHighlight;
        const isUpcoming = seg.kind === "upcoming";
        const isTrial = seg.status === "trial";
        const isRefunded = seg.status === "refunded";
        const hasEndBadge = seg.status === "cancelled" || seg.status === "refunding" || seg.status === "refunded";

        let barSvg = "";
        if (isUpcoming) {
          barSvg = `<rect class="tl-pill-bar" x="${x1.toFixed(1)}" y="${pillY.toFixed(1)}" width="${w.toFixed(1)}" height="${PILL_H}" rx="${rx.toFixed(1)}" fill="${seg.color}" fill-opacity="0.16" stroke="${seg.color}" stroke-opacity="0.62" stroke-width="1.2" stroke-dasharray="3 2.5" />`;
        } else if (isTrial) {
          barSvg = `<rect class="tl-pill-bar" x="${x1.toFixed(1)}" y="${pillY.toFixed(1)}" width="${w.toFixed(1)}" height="${PILL_H}" rx="${rx.toFixed(1)}" fill="${seg.color}" fill-opacity="0.22" stroke="${seg.color}" stroke-width="1.3" />`;
        } else if (isRefunded) {
          barSvg = `<rect class="tl-pill-bar" x="${x1.toFixed(1)}" y="${pillY.toFixed(1)}" width="${w.toFixed(1)}" height="${PILL_H}" rx="${rx.toFixed(1)}" fill="var(--pill)" stroke="var(--line)" stroke-width="1" />`;
        } else {
          const op = seg.status === "cancelled" ? "0.78" : "1";
          barSvg = `<rect class="tl-pill-bar" x="${x1.toFixed(1)}" y="${pillY.toFixed(1)}" width="${w.toFixed(1)}" height="${PILL_H}" rx="${rx.toFixed(1)}" fill="${seg.color}" fill-opacity="${op}" />`;
        }

        let labelSvg = "";
        const shouldDirectLabel =
          Boolean(seg.priceLabel) &&
          (sIdx === 0 ||
            seg.priceLabel !== prevShownPrice ||
            seg.seriesKey !== prevShownSeries ||
            seg.status !== prevShownStatus);
        if (shouldDirectLabel) {
          const rightReserve = hasEndBadge ? 22 : 10;
          const neededW = approxLabelWidthPx(seg.priceLabel) + 10 + rightReserve;
          if (w >= neededW) {
            const surfaceInk = isUpcoming || isTrial || isRefunded;
            labelSvg = `<text class="tl-pill-label ${surfaceInk ? "is-surface-ink" : ""}" x="${(x1 + 9).toFixed(1)}" y="${(cy + 3.6).toFixed(1)}">${esc(seg.priceLabel)}</text>`;
            prevShownPrice = seg.priceLabel;
            prevShownSeries = seg.seriesKey;
            prevShownStatus = seg.status;
          }
        }

        let badgeSvg = "";
        if (hasEndBadge && w >= 18) {
          const bx = x1 + w - 10;
          if (seg.status === "cancelled") {
            badgeSvg = `
              <circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6.5" fill="var(--card)" stroke="var(--card)" stroke-width="2" />
              <circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="none" stroke="var(--red)" stroke-width="1.6" />
              <line x1="${(bx - 3.6).toFixed(1)}" y1="${(cy + 3.6).toFixed(1)}" x2="${(bx + 3.6).toFixed(1)}" y2="${(cy - 3.6).toFixed(1)}" stroke="var(--red)" stroke-width="1.6" stroke-linecap="round" />
            `;
          } else if (seg.status === "refunding") {
            badgeSvg = `
              <circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6.5" fill="var(--card)" stroke="var(--card)" stroke-width="2" />
              <circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="none" stroke="var(--amber)" stroke-width="1.6" />
              <circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2" fill="var(--amber)" />
            `;
          } else if (seg.status === "refunded") {
            badgeSvg = `
              <circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6.5" fill="var(--card)" stroke="var(--card)" stroke-width="2" />
              <path d="M ${(bx - 3).toFixed(1)} ${cy.toFixed(1)} l 2 2 l 4 -4" fill="none" stroke="var(--muted)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            `;
          }
        }

        const hitW = Math.max(24, w);
        const hitX = Math.max(0, x1 - (hitW - w) / 2);
        const hitY = rowY + 5;
        const ariaDesc = `${row.title} ${maskText(row.sub)} ${seg.fullMoney} ${fmtUtcDay(seg.realDateTs)} - ${fmtUtcDay(seg.endTs)}`;

        segParts.push(`
          <g class="tl-seg ${isDimmed ? "is-dimmed" : ""}" tabindex="0" role="button" aria-label="${esc(ariaDesc)}" data-tl-seg="${segIdx}" data-tl-series="${esc(seg.seriesKey)}" data-tl-row="${rIdx}">
            ${barSvg}
            <rect class="tl-pill-focus" x="${(x1 - 1.5).toFixed(1)}" y="${(pillY - 1.5).toFixed(1)}" width="${(w + 3).toFixed(1)}" height="${PILL_H + 3}" rx="${Math.min(11.5, (w + 3) / 2).toFixed(1)}" />
            ${labelSvg}
            ${badgeSvg}
            <rect class="tl-seg-hit" x="${hitX.toFixed(1)}" y="${hitY.toFixed(1)}" width="${hitW.toFixed(1)}" height="28" />
          </g>
        `);
      });
    });

    let todaySvg = "";
    if (hasToday) {
      todaySvg = `
        <line class="tl-today-line" x1="${todayX.toFixed(1)}" y1="${AXIS_H}" x2="${todayX.toFixed(1)}" y2="${svgH}" />
        <rect class="tl-today-pill" x="${todayPillX.toFixed(1)}" y="5" width="${todayPillW}" height="16" rx="8" />
        <text class="tl-today-txt" x="${(todayPillX + todayPillW / 2).toFixed(1)}" y="16" text-anchor="middle">${esc(todayLabel)}</text>
      `;
    }

    const showSeriesLegend = model.legend.length >= 2;
    const legendItems = [];
    if (showSeriesLegend) {
      for (const item of model.legend) {
        const isAct = state.tlHighlightKey === item.key;
        const isDim = Boolean(state.tlHighlightKey) && !isAct;
        legendItems.push(`
          <button class="tl-leg-btn ${isAct ? "is-active" : ""} ${isDim ? "is-dimmed" : ""}" type="button" data-tl-legend="${esc(item.key)}">
            <i class="tl-leg-swatch" style="background:${item.color}"></i>
            <span>${esc(item.label)}</span>
            ${item.count > 0 ? `<span class="tl-leg-cnt">×${item.count}</span>` : ""}
          </button>
        `);
      }
    }

    const staticLegends = [];
    if (model.statusFlags.upcoming) {
      staticLegends.push(
        `<span class="tl-leg-static"><svg width="14" height="8" viewBox="0 0 14 8"><rect x="1" y="1" width="12" height="6" rx="3" fill="var(--accent)" fill-opacity=".18" stroke="var(--accent)" stroke-width="1.1" stroke-dasharray="2.5 2"/></svg>${esc(t("tl.legendScheduled"))}</span>`,
      );
    }
    if (model.statusFlags.trial) {
      staticLegends.push(
        `<span class="tl-leg-static"><svg width="14" height="8" viewBox="0 0 14 8"><rect x="1" y="1" width="12" height="6" rx="3" fill="var(--accent)" fill-opacity=".22" stroke="var(--accent)" stroke-width="1.2"/></svg>${esc(t("tl.legendTrial"))}</span>`,
      );
    }
    if (model.statusFlags.cancelled) {
      staticLegends.push(
        `<span class="tl-leg-static"><svg width="11" height="11" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="none" stroke="var(--red)" stroke-width="1.5"/><line x1="3" y1="9" x2="9" y2="3" stroke="var(--red)" stroke-width="1.5" stroke-linecap="round"/></svg>${esc(t("tl.legendCancelled"))}</span>`,
      );
    }
    if (model.statusFlags.refunding) {
      staticLegends.push(
        `<span class="tl-leg-static"><svg width="11" height="11" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="none" stroke="var(--amber)" stroke-width="1.5"/><circle cx="6" cy="6" r="1.8" fill="var(--amber)"/></svg>${esc(t("tl.legendRefunding"))}</span>`,
      );
    }
    if (model.statusFlags.refunded) {
      staticLegends.push(
        `<span class="tl-leg-static"><svg width="14" height="8" viewBox="0 0 14 8"><rect x="1" y="1" width="12" height="6" rx="3" fill="var(--pill)" stroke="var(--line)" stroke-width="1"/></svg>${esc(t("tl.legendRefunded"))}</span>`,
      );
    }
    if (model.statusFlags.gap) {
      staticLegends.push(
        `<span class="tl-leg-static"><svg width="16" height="6" viewBox="0 0 16 6"><line x1="0" y1="3" x2="16" y2="3" stroke="var(--faint)" stroke-width="1.2" stroke-dasharray="2.5 2.5"/></svg>${esc(t("tl.legendGap"))}</span>`,
      );
    }

    const singleSeriesHint =
      !showSeriesLegend && model.legend.length === 1
        ? `<span class="tl-leg-static"><i class="tl-leg-swatch" style="background:${model.legend[0].color}"></i>${esc(model.legend[0].label)}</span>`
        : "";
    const sepHtml =
      (legendItems.length || singleSeriesHint) && staticLegends.length ? `<span class="tl-leg-sep"></span>` : "";

    const summaryTotalStr =
      model.windowPaidDisplay > 0
        ? formatDisplayMoney(model.windowPaidDisplay, model.dispCur)
        : formatDisplayMoney(0, model.dispCur);

    return `
      <div class="panel tl-panel" id="tlPanel">
        <div class="panel-hd">
          <h3>
            ${ICONS.timeline} ${esc(t("tl.title"))}
            <span class="badge badge-subtle">${esc(t("tl.summary", { rows: model.visibleRows.length, paid: model.windowPaidCount, total: summaryTotalStr }))}</span>
          </h3>
          <button class="btn btn-sm btn-primary" data-create="transaction" type="button">${esc(t("tl.addTx"))}</button>
        </div>
        ${controlsHtml}
        <div class="tl-stage-wrap" id="tlStageWrap">
          <div class="tl-scroll">
            <div class="tl-canvas">
              <div class="tl-left-col">
                <div class="tl-left-axis-hd">
                  <span>${esc(t("tl.colLeft"))}</span>
                  <span>${model.visibleRows.length}</span>
                </div>
                ${leftRowsHtml}
              </div>
              <div class="tl-plot-col">
                <svg class="tl-svg" width="${plotW}" height="${svgH}" viewBox="0 0 ${plotW} ${svgH}" role="img" aria-label="${esc(t("tl.title"))}">
                  ${axisSvgParts.join("")}
                  ${rowsBgParts.join("")}
                  ${gapParts.join("")}
                  ${todaySvg}
                  ${segParts.join("")}
                </svg>
              </div>
            </div>
          </div>
          <div class="tl-tip" id="tlTip" hidden></div>
        </div>
        <div class="tl-foot">
          <div class="tl-legend">
            ${legendItems.join("")}${singleSeriesHint}${sepHtml}${staticLegends.join("")}
          </div>
          <div class="tl-summary-note">${esc(t("tl.legendHint"))}</div>
        </div>
      </div>
    `;
  }

  function renderTransactionsView(ctx) {
    const dispCur = getDisplayCurrency();
    const rates = getRates();
    const txs = ctx.transactions.filter((tx) => matchTxStatusFilter(tx.status));
    const resetBtn =
      ctx.filtered || state.tlStatus !== "all"
        ? ` <button class="btn btn-sm" data-reset-filters type="button" style="margin-left:8px">${esc(t("action.resetFilters"))}</button>`
        : "";

    let totalPaidDisplay = 0;
    let hasEstimated = false;
    for (const tx of txs) {
      if (tx.status !== "paid") continue;
      const c = estimateTxDisplay(tx, dispCur, rates);
      if (c.value !== null) {
        totalPaidDisplay += c.value;
        if (c.estimated) hasEstimated = true;
      }
    }

    const timelineHtml = renderTimelineChartPanel(ctx);

    const tableHtml = `
      <div class="panel">
        <div class="panel-hd">
          <h3>${ICONS.receipt} ${esc(t("tl.tableTitle"))} <span class="badge badge-subtle">${esc(t("tl.tableCount", { n: txs.length }))}${totalPaidDisplay > 0 ? ` · ${hasEstimated ? "≈ " : ""}${esc(formatDisplayMoney(totalPaidDisplay, dispCur))}` : ""}</span></h3>
          <button class="btn btn-sm" data-create="transaction" type="button">${esc(t("tl.addTx"))}</button>
        </div>
        ${
          txs.length
            ? `<table class="data-table">
                <thead>
                  <tr>
                    <th>${esc(t("tl.colDate"))}</th>
                    <th>${esc(t("tl.colSub"))}</th>
                    <th>${esc(t("tl.colPlan"))}</th>
                    <th>${esc(t("tl.colAmount"))}</th>
                    <th>${esc(t("tl.colEquiv", { cur: dispCur }))}</th>
                    <th>${esc(t("tl.colPayment"))}</th>
                    <th>${esc(t("tl.colStatus"))}</th>
                    <th>${esc(t("svc.colActions"))}</th>
                  </tr>
                </thead>
                <tbody>
                  ${txs
                    .slice(0, 100)
                    .map((tx) => {
                      const pm = getProductMeta(tx.product);
                      const eq = estimateTxDisplay(tx, dispCur, rates);
                      const eqCell =
                        eq.value !== null
                          ? eq.estimated
                            ? `<span style="color:var(--muted)">≈ ${esc(formatDisplayMoney(eq.value, dispCur))}</span>`
                            : esc(formatDisplayMoney(eq.value, dispCur))
                          : "-";
                      return `
                    <tr data-edit-kind="transaction" data-edit-id="${esc(tx.id)}">
                      <td style="white-space:nowrap">${esc(tx.date || "-")}</td>
                      <td>
                        <div style="display:flex;align-items:center;gap:6px">
                          <span class="badge ${pm.cls}">${esc(pm.short)}</span>
                          <span>${esc(maskText(tx.accountEmail))}</span>
                        </div>
                      </td>
                      <td style="max-width:190px;white-space:normal">${esc(tx.plan)}</td>
                      <td style="white-space:nowrap">${tx.amount !== null ? `${esc(tx.amount)} ${esc(tx.currency)}` : "-"}</td>
                      <td style="white-space:nowrap">${eqCell}</td>
                      <td style="max-width:220px;white-space:normal">${esc(maskInlineEmails(tx.paymentMethod))}</td>
                      <td><span class="badge ${statusCls(tx.status)}">${esc(t(`tstatus.${tx.status}`))}</span></td>
                      <td><button class="btn btn-sm" data-edit-kind="transaction" data-edit-id="${esc(tx.id)}" type="button">${esc(t("action.edit"))}</button></td>
                    </tr>
                  `;
                    })
                    .join("")}
                </tbody>
              </table>`
            : `<div class="empty-box" style="padding:18px">${esc(ctx.filtered || state.tlStatus !== "all" ? t("tl.emptyFiltered") : t("tl.emptyAll"))}${resetBtn}</div>`
        }
      </div>
    `;

    return `${timelineHtml}${tableHtml}`;
  }

  function showTimelineTooltip(segEl) {
    const tip = $("#tlTip");
    const stage = $("#tlStageWrap");
    if (!tip || !stage || !segEl) return;
    const meta = state.tlSegMeta[Number(segEl.dataset.tlSeg)];
    if (!meta) return;

    stage.querySelectorAll(".is-hot").forEach((el) => el.classList.remove("is-hot"));
    stage.querySelectorAll(`[data-tl-row="${meta.rowIdx}"]`).forEach((el) => el.classList.add("is-hot"));

    // Construct strictly with DOM + textContent (no innerHTML)
    tip.textContent = "";

    const hd = document.createElement("div");
    hd.className = "tl-tip-hd";
    const titleEl = document.createElement("span");
    titleEl.className = "tl-tip-title";
    titleEl.textContent = meta.rowTitle;
    const stBadge = document.createElement("span");
    stBadge.className = `badge ${meta.status === "upcoming" ? "badge-subtle" : statusCls(meta.status)}`;
    stBadge.textContent = meta.statusLabel;
    hd.append(titleEl, stBadge);
    tip.append(hd);

    const valEl = document.createElement("div");
    valEl.className = "tl-tip-val";
    const mainAmt = document.createElement("span");
    mainAmt.textContent = meta.fullMoney;
    valEl.append(mainAmt);
    if (meta.dispValue !== null && meta.txCurrency !== meta.dispCurrency) {
      const subEq = document.createElement("small");
      subEq.textContent = `${meta.dispEstimated ? "≈ " : ""}${formatDisplayMoney(meta.dispValue, meta.dispCurrency)}`;
      valEl.append(subEq);
    }
    tip.append(valEl);

    const addRow = (lbl, txt, keyColor = "") => {
      if (!txt) return;
      const r = document.createElement("div");
      r.className = "tl-tip-row";
      if (keyColor) {
        const keyBar = document.createElement("i");
        keyBar.className = "tl-tip-key";
        keyBar.style.background = keyColor;
        r.append(keyBar);
      }
      const l = document.createElement("span");
      l.className = "tl-tip-lbl";
      l.textContent = lbl;
      const v = document.createElement("span");
      v.className = "tl-tip-txt";
      v.textContent = txt;
      r.append(l, v);
      tip.append(r);
    };

    addRow(t("tl.tipAccount"), meta.rowSub);
    addRow(t("tl.tipPeriod"), `${meta.startStr} → ${meta.endStr}`);
    if (meta.plan) addRow(t("tl.tipPlan"), meta.plan);
    addRow(
      state.tlColorBy === "region" ? t("tl.tipRegion") : t("tl.tipPayment"),
      meta.paymentMethod || meta.seriesLabel,
      meta.color,
    );

    const foot = document.createElement("div");
    foot.className = "tl-tip-foot";
    foot.textContent =
      meta.kind === "upcoming"
        ? `${t("tl.tipNext", { when: fmtWhen(meta.daysUntil) })} · ${t("tl.tipClickOpen")}`
        : t("tl.tipClickEdit");
    tip.append(foot);

    tip.hidden = false;

    const stageRect = stage.getBoundingClientRect();
    const barRect = (segEl.querySelector(".tl-pill-bar") || segEl).getBoundingClientRect();
    const tipW = tip.offsetWidth || 230;
    const tipH = tip.offsetHeight || 130;

    let left = barRect.left - stageRect.left + Math.min(barRect.width / 2, 48);
    if (left + tipW > stageRect.width - 8) {
      left = Math.max(8, barRect.right - stageRect.left - tipW);
    }
    left = Math.max(8, Math.min(stageRect.width - tipW - 8, left));

    let top = barRect.bottom - stageRect.top + 8;
    if (top + tipH > stageRect.height + 40 && barRect.top - stageRect.top > tipH + 10) {
      top = barRect.top - stageRect.top - tipH - 8;
    }

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function hideTimelineTooltip() {
    const tip = $("#tlTip");
    if (tip) tip.hidden = true;
    const stage = $("#tlStageWrap");
    if (stage) stage.querySelectorAll(".is-hot").forEach((el) => el.classList.remove("is-hot"));
  }

  function applyTimelineLegendHighlight() {
    const panel = $("#tlPanel");
    if (!panel) return;
    const key = state.tlHighlightKey;
    panel.querySelectorAll(".tl-seg").forEach((el) => {
      el.classList.toggle("is-dimmed", Boolean(key) && el.dataset.tlSeries !== key);
    });
    panel.querySelectorAll(".tl-leg-btn").forEach((el) => {
      const on = el.dataset.tlLegend === key;
      el.classList.toggle("is-active", on);
      el.classList.toggle("is-dimmed", Boolean(key) && !on);
    });
  }

  // =========================================================================
  // View 5: Renewal Calendar & Devices Inventory
  // =========================================================================
  function renderOpsView(ctx) {
    const renewals = ctx.renewals;
    const devices = ctx.devices;
    const dispCur = getDisplayCurrency();
    const resetBtn = ctx.filtered
      ? ` <button class="btn btn-sm" data-reset-filters type="button" style="margin-left:8px">${esc(t("action.resetFilters"))}</button>`
      : "";

    const renewalsMonthlyDisplay = renewals.reduce((sum, r) => sum + Number(r.monthlyDisplay ?? 0), 0);

    return `
      <div class="panel">
        <div class="panel-hd">
          <h3>${ICONS.calendar} ${esc(t("ops.renewalsTitle"))} <span class="badge badge-subtle">${esc(t("ops.renewalsSub", { n: renewals.length, total: formatDisplayMoney(renewalsMonthlyDisplay, dispCur) }))}</span></h3>
        </div>
        ${
          renewals.length
            ? `<div class="calendar-grid">
                ${renewals
                  .map((r) => {
                    const cls =
                      r.hasCriticalAlert || (r.daysUntil !== null && r.daysUntil <= 2)
                        ? "urgent"
                        : r.daysUntil !== null && r.daysUntil <= 7
                          ? "soon"
                          : "";
                    const pm = getProductMeta(r.product);
                    const priceLabel = formatServicePrice(r) || r.plan;
                    return `
                      <div class="cal-card ${cls}">
                        <div class="cal-day">
                          <span>${esc(renewDateLabel(r))}</span>
                          <span class="badge ${r.daysUntil <= 5 ? "badge-warn" : "badge-subtle"}">${esc(fmtWhen(r.daysUntil))}</span>
                        </div>
                        <div style="display:flex;gap:5px;align-items:center;cursor:pointer" data-open-type="service" data-open-id="${esc(r.serviceId)}">
                          <span class="badge ${pm.cls}">${esc(pm.short)}</span>
                          <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(maskText(r.alias || r.email))}</strong>
                        </div>
                        <div style="font-size:11.5px;color:var(--dim)">${esc(t("ops.payer", { who: maskText(r.maintainerEmail || t("svc.notSet")) }))}</div>
                        ${r.hasCriticalAlert ? `<div style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--bad)">${ICONS.warn} ${esc(t("ops.lockRisk"))}</div>` : ""}
                        <div class="cal-foot">
                          <span style="font-size:11.5px;font-weight:600">${esc(priceLabel)}</span>
                          <button class="btn btn-sm" data-confirm-renew="${esc(r.serviceId)}" type="button">${esc(t("ops.confirmRenew"))}</button>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
            : `<div class="empty-box" style="padding:18px">${esc(ctx.filtered ? t("ops.emptyRenewalsFiltered") : t("ops.emptyRenewals"))}${resetBtn}</div>`
        }
      </div>

      <div class="panel">
        <div class="panel-hd">
          <h3>${ICONS.phone} ${esc(t("ops.devicesTitle"))} <span class="badge badge-subtle">${esc(t("ops.devicesCount", { n: devices.length }))}</span></h3>
          <button class="btn btn-sm" data-create="device" type="button">${esc(t("ops.addDevice"))}</button>
        </div>
        ${
          devices.length
            ? `<table class="data-table">
                <thead>
                  <tr>
                    <th>${esc(t("ops.colDevName"))}</th>
                    <th>${esc(t("ops.colDevType"))}</th>
                    <th>${esc(t("ops.colDevStatus"))}</th>
                    <th>${esc(t("ops.colDevMaintainers"))}</th>
                    <th>${esc(t("ops.colDevServices"))}</th>
                    <th>${esc(t("svc.colActions"))}</th>
                  </tr>
                </thead>
                <tbody>
                  ${devices
                    .map(
                      (d) => `
                    <tr>
                      <td>
                        <strong>${esc(d.name)}</strong>
                        ${d.serial ? `<div style="font-size:11px;color:var(--dim)"><code>${esc(d.serial)}</code></div>` : ""}
                      </td>
                      <td>${esc(t(`dtype.${d.type}`))}${d.region ? ` · ${esc(d.region)}` : ""}</td>
                      <td><span class="badge ${statusCls(d.status)}">${esc(t(`dstatus.${d.status}`))}</span></td>
                      <td>${d.maintainers.length ? d.maintainers.map((m) => `<button class="badge ${m.hasCriticalAlert ? "badge-bad" : getChannelMeta(m.channel).cls}" type="button" style="margin:1px" data-open-type="maintainer" data-open-id="${esc(m.id)}">${esc(maskText(m.email))}</button>`).join("") : "<span style='color:var(--dim)'>-</span>"}</td>
                      <td>${d.services.length ? d.services.map((s) => `<button class="badge ${getProductMeta(s.product).cls}" type="button" style="margin:1px" data-open-type="service" data-open-id="${esc(s.id)}">${esc(maskText(s.alias || s.email))}</button>`).join("") : "<span style='color:var(--dim)'>-</span>"}</td>
                      <td><button class="btn btn-sm" data-edit-kind="device" data-edit-id="${esc(d.id)}" type="button">${esc(t("action.edit"))}</button></td>
                    </tr>
                  `,
                    )
                    .join("")}
                </tbody>
              </table>`
            : `<div class="empty-box" style="padding:18px">${esc(ctx.filtered ? t("ops.emptyDevicesFiltered") : t("ops.emptyDevices"))}${resetBtn}</div>`
        }
      </div>
    `;
  }

  // =========================================================================
  // Right Detail Drawer
  // =========================================================================
  function openDrawer(type, id) {
    state.drawerTarget = { type, id };
    const d = state.data;
    if (!d) return;
    const dispCur = getDisplayCurrency();

    if (type === "maintainer") {
      const m = d.maintainers.find((x) => x.id === id);
      if (!m) {
        closeDrawer();
        return;
      }
      const ch = getChannelMeta(m.channel);
      $("#drawerKicker").textContent = ch.label;
      $("#drawerTitle").textContent = maskText(m.email || m.label);
      $("#drawerHdActions").innerHTML = `
        <button class="btn btn-sm" data-attach-maintainer="${esc(m.id)}" type="button">${esc(t("drawer.addSub"))}</button>
        <button class="btn btn-sm" data-edit-kind="maintainer" data-edit-id="${esc(m.id)}" type="button">${esc(t("action.edit"))}</button>
      `;

      const mMonthly = m.monthlyDisplay ?? 0;

      $("#drawerBody").innerHTML = `
        <div class="detail-sec">
          <div class="detail-sec-hd"><h4>${esc(t("drawer.overview"))}</h4></div>
          <dl class="kv-list">
            <dt>${esc(t("drawer.channel"))}</dt><dd><span class="badge ${ch.cls}">${esc(ch.short)}</span> ${m.region ? esc(m.region) : ""}</dd>
            <dt>${esc(t("drawer.status"))}</dt><dd><span class="badge ${statusCls(m.status)}">${esc(t(`mstatus.${m.status}`))}</span></dd>
            <dt>${esc(t("drawer.cards"))}</dt><dd>${m.cards.length ? m.cards.map((c) => `<span class="badge badge-card" style="margin:1px">${ICONS.card} ${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>`).join("") : esc(t("drawer.unbound"))}</dd>
            <dt>${esc(t("drawer.balance"))}</dt><dd>${m.balance !== null ? `${esc(m.balance)} ${esc(m.balanceCurrency)}` : "-"}</dd>
            <dt>${esc(t("drawer.estMonthly"))}</dt><dd>${mMonthly > 0 ? esc(t("drawer.perMonth", { val: formatDisplayMoney(mMonthly, dispCur) })) : "-"}</dd>
            <dt>${esc(t("drawer.devices"))}</dt><dd>${m.devices.length ? m.devices.map((dev) => `<div style="display:flex;align-items:center;gap:5px">${ICONS.phone} ${esc(dev.name)}</div>`).join("") : esc(m.deviceLabel || "-")}</dd>
          </dl>
        </div>

        ${m.alerts.length ? `<div class="detail-sec"><div class="detail-sec-hd"><h4>${esc(t("drawer.alertsTitle"))}</h4></div>${m.alerts.map((a) => `<div class="m-alert ${esc(a.level)}">${esc(maskInlineEmails(formatAlertText(a)))}</div>`).join("")}</div>` : ""}

        <div class="detail-sec">
          <div class="detail-sec-hd">
            <h4>${esc(t("drawer.linkedSubs", { n: m.services.length }))}</h4>
            <button class="btn btn-sm" data-attach-maintainer="${esc(m.id)}" type="button">${esc(t("drawer.addSub"))}</button>
          </div>
          ${m.services.length ? m.services.map(renderServiceSubCard).join("") : `<div style="color:var(--dim);font-size:12px">${esc(t("drawer.noSubs"))}</div>`}
        </div>

        <div class="detail-sec">
          <div class="detail-sec-hd"><h4>${esc(t("drawer.notes", { n: m.notes.length }))}</h4></div>
          <div class="note-add-row">
            <input id="quickNoteInput" type="text" placeholder="${esc(t("drawer.notePlaceholder"))}">
            <button class="btn btn-primary btn-sm" id="btnAddQuickNote" data-mnt-id="${esc(m.id)}" type="button">${esc(t("drawer.noteAdd"))}</button>
          </div>
          ${
            m.notes.length
              ? `<div class="note-lines">${m.notes
                  .map((n) => {
                    const bodyText =
                      n.date && n.text.startsWith(n.date)
                        ? n.text.slice(n.date.length).replace(/^[：:\s]+/, "")
                        : n.text;
                    return `
                  <div class="note-line">
                    <div><span class="note-date">${esc(n.date)}</span><span>${esc(maskInlineEmails(bodyText))}</span></div>
                    <button class="note-del" data-del-note-mnt="${esc(m.id)}" data-del-note-id="${esc(n.id)}" type="button" title="${esc(t("action.delete"))}">✕</button>
                  </div>
                `;
                  })
                  .join("")}</div>`
              : `<div style="color:var(--dim);font-size:12px">${esc(t("drawer.noteEmpty"))}</div>`
          }
        </div>
      `;
    } else {
      const s = d.services.find((x) => x.id === id);
      if (!s) {
        closeDrawer();
        return;
      }
      const pm = getProductMeta(s.product);
      const m = s.maintainerId ? d.maintainers.find((x) => x.id === s.maintainerId) : null;
      $("#drawerKicker").textContent = t("drawer.serviceKicker", { prod: pm.label });
      $("#drawerTitle").textContent = maskText(s.email);
      $("#drawerHdActions").innerHTML = `
        <button class="btn btn-sm" data-confirm-renew="${esc(s.id)}" type="button">${esc(t("svc.renewBtn"))}</button>
        <button class="btn btn-sm" data-edit-kind="service" data-edit-id="${esc(s.id)}" type="button">${esc(t("action.edit"))}</button>
      `;

      const priceLabel = formatServicePrice(s);
      const billingViaHtml = m
        ? `<button class="badge ${getChannelMeta(m.channel).cls}" type="button" data-open-type="maintainer" data-open-id="${esc(m.id)}">${esc(maskText(m.email))}</button>`
        : (s.cards || []).length > 0
          ? `<span class="badge badge-direct">${esc(t("cards.directTag"))}</span>`
          : esc(t("drawer.notSpecified"));
      const directCardsHtml = (s.cards || []).length
        ? `<dt>${esc(t("drawer.directCards"))}</dt><dd>${s.cards.map((c) => `<span class="badge badge-card" style="margin:1px">${ICONS.card} ${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>`).join("")}</dd>`
        : "";
      const renewRuleText = `${renewDateLabel(s) || "-"} (${s.autoRenew ? t("drawer.autoRenewOn") : t("drawer.autoRenewOff")})`;

      $("#drawerBody").innerHTML = `
        <div class="detail-sec">
          <div class="detail-sec-hd"><h4>${esc(t("drawer.overview"))}</h4></div>
          <dl class="kv-list">
            <dt>${esc(t("drawer.product"))}</dt><dd><span class="badge ${pm.cls}">${esc(pm.label)}</span></dd>
            <dt>${esc(t("drawer.status"))}</dt><dd><span class="badge ${statusCls(s.status)}">${esc(t(`sstatus.${s.status}`))}</span></dd>
            <dt>${esc(t("drawer.planPrice"))}</dt><dd>${esc(s.plan || "-")}${priceLabel ? ` · ${esc(priceLabel)}` : ""}</dd>
            <dt>${esc(t("drawer.billingCycle"))}</dt><dd>${esc(t(`cycle.${s.billingCycle}`))}</dd>
            <dt>${esc(t("drawer.renewRule"))}</dt><dd>${esc(renewRuleText)}</dd>
            <dt>${esc(t("drawer.billingVia"))}</dt><dd>${billingViaHtml}</dd>
            ${directCardsHtml}
            <dt>${esc(t("drawer.primaryEmail"))}</dt><dd>${s.primaryEmail ? esc(maskText(s.primaryEmail)) : "-"}</dd>
            <dt>${esc(t("drawer.loginLocation"))}</dt><dd>${esc(maskInlineEmails(s.loginLocation || "-"))}</dd>
            <dt>${esc(t("drawer.usageTag"))}</dt><dd>${esc(s.usageTag || "-")}</dd>
          </dl>
        </div>

        ${
          s.magpie
            ? `<div class="detail-sec">
                <div class="detail-sec-hd"><h4>${esc(t("drawer.magpieLive"))}</h4></div>
                <dl class="kv-list" style="margin-bottom:8px">
                  <dt>${esc(t("drawer.provider"))}</dt><dd>${esc(s.magpie.providerName)} (<code>${esc(s.magpie.provider)}</code>)</dd>
                  <dt>${esc(t("drawer.alias"))}</dt><dd>${esc(maskText(s.magpie.alias || "-"))}</dd>
                  <dt>${esc(t("drawer.accountId"))}</dt><dd><code>${esc(maskText(s.magpie.user))}</code></dd>
                  <dt>${esc(t("drawer.lastRead"))}</dt><dd>${esc(fmtTime(s.magpie.readAt || s.magpie.asOf))}</dd>
                </dl>
                ${renderQuotaBars(s.magpie)}
              </div>`
            : ""
        }

        <div class="detail-sec">
          <div class="detail-sec-hd">
            <h4>${esc(t("drawer.txHistory", { n: s.transactions.length }))}</h4>
            <button class="btn btn-sm" data-confirm-renew="${esc(s.id)}" type="button">${esc(t("drawer.addRenewal"))}</button>
          </div>
          ${
            s.transactions.length
              ? `<div class="note-lines">${s.transactions
                  .map(
                    (tx) => `
                  <div class="note-line" style="cursor:pointer" data-edit-kind="transaction" data-edit-id="${esc(tx.id)}">
                    <div>
                      <span class="note-date">${esc(tx.date)}</span>
                      <strong>${esc(tx.plan)}</strong>
                      <div style="font-size:11px;color:var(--dim)">${tx.amount !== null ? `${esc(tx.amount)} ${esc(tx.currency)}` : ""}${tx.amountCny ? ` (¥${esc(tx.amountCny)})` : ""} · ${esc(maskInlineEmails(tx.paymentMethod))}</div>
                    </div>
                    <span class="badge ${statusCls(tx.status)}">${esc(t(`tstatus.${tx.status}`))}</span>
                  </div>
                `,
                  )
                  .join("")}</div>`
              : `<div style="color:var(--dim);font-size:12px">${esc(t("drawer.noTx"))}</div>`
          }
        </div>

        ${s.note ? `<div class="detail-sec"><div class="detail-sec-hd"><h4>${esc(t("drawer.noteLabel"))}</h4></div><div class="note-line">${esc(maskInlineEmails(s.note))}</div></div>` : ""}
      `;
    }

    $("#drawerBackdrop").hidden = false;
    $("#detailDrawer").hidden = false;
  }

  function closeDrawer() {
    $("#detailDrawer").hidden = true;
    $("#drawerBackdrop").hidden = true;
    $("#drawerKicker").textContent = "";
    $("#drawerTitle").textContent = "";
    $("#drawerHdActions").innerHTML = "";
    $("#drawerBody").innerHTML = "";
    state.drawerTarget = null;
  }

  // =========================================================================
  // Generic CRUD Editor Modal (supports custom products, direct cards, 7 cycles)
  // =========================================================================
  function renderProductSelector(currentProduct) {
    const slug = String(currentProduct || "claude").trim().toLowerCase();
    const isKnown = Object.prototype.hasOwnProperty.call(KNOWN_PRODUCTS, slug);
    const selectVal = isKnown ? slug : "__custom__";
    const options = [
      ...Object.keys(KNOWN_PRODUCTS).map((k) => {
        const pm = getProductMeta(k);
        return `<option value="${esc(k)}" ${selectVal === k ? "selected" : ""}>${esc(pm.label)}</option>`;
      }),
      `<option value="__custom__" ${selectVal === "__custom__" ? "selected" : ""}>${esc(t("ed.productCustom"))}</option>`,
    ].join("");
    return {
      selectHtml: `<select id="ed_product">${options}</select>`,
      customRowHtml: `
        <label class="field" id="ed_productCustomWrap" ${selectVal === "__custom__" ? "" : "hidden"}>
          <span>${esc(t("ed.productCustom"))}</span>
          <input id="ed_productCustom" type="text" value="${esc(isKnown ? "" : slug)}" placeholder="${esc(t("ed.productCustomPh"))}">
        </label>
      `,
    };
  }

  function bindProductCustomToggle() {
    const sel = $("#ed_product");
    const wrap = $("#ed_productCustomWrap");
    if (!sel || !wrap) return;
    sel.addEventListener("change", () => {
      wrap.hidden = sel.value !== "__custom__";
      if (!wrap.hidden) $("#ed_productCustom")?.focus();
    });
  }

  function openEditor(kind, id = null, preset = {}) {
    const d = state.data;
    if (!d) return;
    state.editor = { kind, id, preset, deleteArmed: false };

    const delBtn = $("#btnEditorDelete");
    delBtn.hidden = !id;
    delBtn.textContent = t("action.delete");

    const titleKeyMap = {
      maintainer: id ? "ed.titleMaintainerEdit" : "ed.titleMaintainerNew",
      service: id ? "ed.titleServiceEdit" : "ed.titleServiceNew",
      card: id ? "ed.titleCardEdit" : "ed.titleCardNew",
      transaction: id ? "ed.titleTxEdit" : "ed.titleTxNew",
      device: id ? "ed.titleDeviceEdit" : "ed.titleDeviceNew",
    };
    $("#editorTitle").textContent = t(titleKeyMap[kind] || "ed.edit");

    let html = "";
    const catCards = d.catalog?.cards || d.paymentCards || [];
    const catMaintainers = d.catalog?.maintainers || d.maintainers || [];
    const catServices = d.catalog?.services || d.services || [];
    const catDevices = d.catalog?.devices || d.devices || [];

    if (kind === "maintainer") {
      const m = (id && d.maintainers.find((x) => x.id === id)) || {
        channel: "apple",
        region: "",
        email: "",
        label: "",
        status: "active",
        cardIds: [],
        balance: "",
        balanceCurrency: "USD",
        deviceIds: [],
        deviceLabel: "",
        alertLevel: "none",
        alertText: "",
      };
      html = `
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.channelType"))}</span>
            <select id="ed_channel">
              ${CHANNEL_ORDER.map((k) => `<option value="${k}" ${m.channel === k ? "selected" : ""}>${esc(t(`ch.${k}`))}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.status"))}</span>
            <select id="ed_status">
              ${MAINTAINER_STATUS_KEYS.map((k) => `<option value="${k}" ${m.status === k ? "selected" : ""}>${esc(t(`mstatus.${k}`))}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.maintainerEmail"))}</span>
            <input id="ed_email" type="text" value="${esc(m.email)}" placeholder="${esc(t("ed.maintainerEmailPh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.region"))}</span>
            <input id="ed_region" type="text" value="${esc(m.region)}" placeholder="${esc(t("ed.regionPh"))}">
          </label>
        </div>
        <div class="field">
          <span>${esc(t("ed.bindCards"))}</span>
          <div class="check-grid">
            ${
              catCards.length
                ? catCards
                    .map(
                      (c) => `
                  <label class="check-pill">
                    <input type="checkbox" class="ed_card_chk" value="${esc(c.id)}" ${(m.cardIds || []).includes(c.id) ? "checked" : ""}>
                    <span>${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>
                  </label>
                `,
                    )
                    .join("")
                : `<span style="color:var(--dim);font-size:11.5px">${esc(t("ed.noCardsYet"))}</span>`
            }
          </div>
        </div>
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.balance"))}</span>
            <input id="ed_balance" type="number" step="0.01" value="${m.balance ?? ""}" placeholder="${esc(t("ed.balancePh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.balanceCur"))}</span>
            <select id="ed_balanceCurrency">
              ${CURRENCIES.map((c) => `<option value="${c}" ${(m.balanceCurrency || "USD") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </label>
        </div>
        ${
          catDevices.length
            ? `
        <div class="field">
          <span>${esc(t("ed.bindDevices"))}</span>
          <div class="check-grid">
            ${catDevices
              .map(
                (dev) => `
              <label class="check-pill">
                <input type="checkbox" class="ed_dev_chk" value="${esc(dev.id)}" ${(m.deviceIds || []).includes(dev.id) ? "checked" : ""}>
                <span>${esc(dev.name)}</span>
              </label>
            `,
              )
              .join("")}
          </div>
        </div>`
            : ""
        }
        <label class="field">
          <span>${esc(t("ed.deviceLabel"))}</span>
          <input id="ed_deviceLabel" type="text" value="${esc(m.deviceLabel || "")}" placeholder="${esc(t("ed.deviceLabelPh"))}">
        </label>
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.alertLevel"))}</span>
            <select id="ed_alertLevel">
              <option value="none" ${m.alertLevel === "none" ? "selected" : ""}>${esc(t("ed.alertNone"))}</option>
              <option value="info" ${m.alertLevel === "info" ? "selected" : ""}>${esc(t("ed.alertInfo"))}</option>
              <option value="warn" ${m.alertLevel === "warn" ? "selected" : ""}>${esc(t("ed.alertWarn"))}</option>
              <option value="critical" ${m.alertLevel === "critical" ? "selected" : ""}>${esc(t("ed.alertCrit"))}</option>
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.alertText"))}</span>
            <input id="ed_alertText" type="text" value="${esc(m.alertText || "")}" placeholder="${esc(t("ed.alertTextPh"))}">
          </label>
        </div>
      `;
    } else if (kind === "service") {
      const s = (id && d.services.find((x) => x.id === id)) || {
        product: preset.product || "claude",
        email: preset.email || "",
        status: "active",
        plan: preset.plan || "",
        maintainerId: preset.maintainerId || "",
        cardIds: [],
        price: "",
        currency: "USD",
        billingCycle: "monthly",
        renewDay: "",
        autoRenew: true,
        primaryEmail: "",
        loginLocation: preset.loginLocation || "",
        magpieProvider: preset.magpieProvider || "",
        magpieUser: preset.magpieUser || "",
        usageTag: "",
        alertText: "",
        note: "",
      };
      const magpieSelected =
        s.magpieProvider && s.magpieUser
          ? `${s.magpieProvider}::${s.magpieUser}`
          : s.magpie
            ? `${s.magpie.provider}::${s.magpie.user}`
            : "";
      const prodSel = renderProductSelector(s.product);
      html = `
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.product"))}</span>
            ${prodSel.selectHtml}
          </label>
          <label class="field">
            <span>${esc(t("ed.status"))}</span>
            <select id="ed_status">
              ${SERVICE_STATUS_KEYS.map((k) => `<option value="${k}" ${s.status === k ? "selected" : ""}>${esc(t(`sstatus.${k}`))}</option>`).join("")}
            </select>
          </label>
        </div>
        ${prodSel.customRowHtml}
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.svcEmail"))}</span>
            <input id="ed_email" type="text" value="${esc(s.email)}" placeholder="${esc(t("ed.svcEmailPh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.plan"))}</span>
            <input id="ed_plan" type="text" value="${esc(s.plan || "")}" placeholder="${esc(t("ed.planPh"))}">
          </label>
        </div>
        <label class="field">
          <span>${esc(t("ed.maintainerPick"))}</span>
          <select id="ed_maintainerId">
            <option value="">${esc(t("ed.maintainerNone"))}</option>
            ${catMaintainers.map((m) => `<option value="${esc(m.id)}" ${m.id === s.maintainerId ? "selected" : ""}>[${esc(getChannelMeta(m.channel).short)}] ${esc(m.email || m.label)}</option>`).join("")}
          </select>
        </label>
        <div class="field">
          <span>${esc(t("ed.directCardPick"))}</span>
          <div class="check-grid">
            ${
              catCards.length
                ? catCards
                    .map(
                      (c) => `
                  <label class="check-pill">
                    <input type="checkbox" class="ed_svc_card_chk" value="${esc(c.id)}" ${(s.cardIds || []).includes(c.id) ? "checked" : ""}>
                    <span>${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</span>
                  </label>
                `,
                    )
                    .join("")
                : `<span style="color:var(--dim);font-size:11.5px">${esc(t("ed.noCardsYet"))}</span>`
            }
          </div>
        </div>
        <div class="field-row-3">
          <label class="field">
            <span>${esc(t("ed.price"))}</span>
            <input id="ed_price" type="number" step="0.01" value="${s.price ?? ""}" placeholder="20">
          </label>
          <label class="field">
            <span>${esc(t("ed.currency"))}</span>
            <select id="ed_currency">
              ${CURRENCIES.map((c) => `<option value="${c}" ${(s.currency || "USD") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.cycle"))}</span>
            <select id="ed_billingCycle">
              ${CYCLE_KEYS.map((k) => `<option value="${k}" ${s.billingCycle === k ? "selected" : ""}>${esc(t(`cycle.${k}`))}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="field-row-3">
          <label class="field">
            <span>${esc(t("ed.renewDay"))}</span>
            <input id="ed_renewDay" type="number" min="1" max="31" value="${s.renewDay ?? ""}" placeholder="12">
          </label>
          <label class="field">
            <span>${esc(t("ed.usageTag"))}</span>
            <input id="ed_usageTag" type="text" value="${esc(s.usageTag || "")}" placeholder="${esc(t("ed.usageTagPh"))}">
          </label>
          <label class="field" style="justify-content:flex-end">
            <label class="check-pill" style="height:32px">
              <input id="ed_autoRenew" type="checkbox" ${s.autoRenew ? "checked" : ""}>
              <span>${esc(t("ed.autoRenew"))}</span>
            </label>
          </label>
        </div>
        <label class="field">
          <span>${esc(t("ed.magpieBind"))}</span>
          <select id="ed_magpieBind">
            <option value="">${esc(t("ed.magpieAuto"))}</option>
            ${(d.magpieAccounts || [])
              .map((a) => {
                const val = `${a.provider}::${a.user}`;
                const label = `[${a.provider}] ${a.alias ? `${a.alias} (${a.user})` : a.user}`;
                return `<option value="${esc(val)}" ${val === magpieSelected ? "selected" : ""}>${esc(label)}</option>`;
              })
              .join("")}
          </select>
        </label>
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.primaryEmail"))}</span>
            <input id="ed_primaryEmail" type="text" value="${esc(s.primaryEmail || "")}" placeholder="${esc(t("ed.primaryEmailPh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.loginLocation"))}</span>
            <input id="ed_loginLocation" type="text" value="${esc(s.loginLocation || "")}" placeholder="${esc(t("ed.loginLocationPh"))}">
          </label>
        </div>
        ${
          catDevices.length
            ? `
        <div class="field">
          <span>${esc(t("ed.bindDevices"))}</span>
          <div class="check-grid">
            ${catDevices
              .map(
                (dev) => `
              <label class="check-pill">
                <input type="checkbox" class="ed_svc_dev_chk" value="${esc(dev.id)}" ${(s.deviceIds || []).includes(dev.id) ? "checked" : ""}>
                <span>${esc(dev.name)}</span>
              </label>
            `,
              )
              .join("")}
          </div>
        </div>`
            : ""
        }
        <label class="field">
          <span>${esc(t("ed.svcAlert"))}</span>
          <input id="ed_alertText" type="text" value="${esc(s.alertText || "")}" placeholder="${esc(t("ed.svcAlertPh"))}">
        </label>
        <label class="field">
          <span>${esc(t("ed.note"))}</span>
          <textarea id="ed_note" rows="3">${esc(s.note || "")}</textarea>
        </label>
      `;
    } else if (kind === "card") {
      const c = (id && d.paymentCards.find((x) => x.id === id)) || {
        name: "",
        brand: "Visa",
        last4: "",
        currency: "USD",
        status: "active",
        note: "",
      };
      html = `
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.cardName"))}</span>
            <input id="ed_name" type="text" value="${esc(c.name)}" placeholder="${esc(t("ed.cardNamePh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.cardLast4"))}</span>
            <input id="ed_last4" type="text" value="${esc(c.last4 || "")}" placeholder="4242" maxlength="8">
          </label>
        </div>
        <div class="field-row-3">
          <label class="field">
            <span>${esc(t("ed.cardBrand"))}</span>
            <select id="ed_brand">
              ${["Visa", "Mastercard", "Amex", "UnionPay", "GiftCard", "PayPal", "Alipay", "Other"].map((b) => `<option value="${b}" ${c.brand === b ? "selected" : ""}>${b}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.cardCurrency"))}</span>
            <select id="ed_currency">
              ${CURRENCIES.map((cur) => `<option value="${cur}" ${(c.currency || "USD") === cur ? "selected" : ""}>${cur}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.status"))}</span>
            <select id="ed_status">
              <option value="active" ${c.status === "active" ? "selected" : ""}>${esc(t("ed.cardStatusActive"))}</option>
              <option value="warn" ${c.status === "warn" ? "selected" : ""}>${esc(t("ed.cardStatusWarn"))}</option>
              <option value="disabled" ${c.status === "disabled" ? "selected" : ""}>${esc(t("ed.cardStatusDisabled"))}</option>
            </select>
          </label>
        </div>
        <label class="field">
          <span>${esc(t("ed.cardNote"))}</span>
          <textarea id="ed_note" rows="2">${esc(c.note || "")}</textarea>
        </label>
      `;
    } else if (kind === "transaction") {
      const tx = (id && d.transactions.find((x) => x.id === id)) || {
        date: new Date().toISOString().slice(0, 10),
        product: "claude",
        serviceId: "",
        maintainerId: "",
        cardId: "",
        accountEmail: "",
        plan: "",
        amount: "",
        currency: "USD",
        amountCny: "",
        paymentMethod: "",
        status: "paid",
        receiptNo: "",
        note: "",
      };
      const prodSel = renderProductSelector(tx.product);
      html = `
        <div class="field-row-3">
          <label class="field">
            <span>${esc(t("ed.txDate"))}</span>
            <input id="ed_date" type="text" value="${esc(tx.date)}" placeholder="YYYY-MM-DD">
          </label>
          <label class="field">
            <span>${esc(t("ed.product"))}</span>
            ${prodSel.selectHtml}
          </label>
          <label class="field">
            <span>${esc(t("ed.status"))}</span>
            <select id="ed_status">
              ${TX_STATUS_KEYS.map((k) => `<option value="${k}" ${tx.status === k ? "selected" : ""}>${esc(t(`tstatus.${k}`))}</option>`).join("")}
            </select>
          </label>
        </div>
        ${prodSel.customRowHtml}
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.txService"))}</span>
            <select id="ed_serviceId">
              <option value="">${esc(t("ed.txUnbound"))}</option>
              ${catServices.map((s) => `<option value="${esc(s.id)}" ${s.id === tx.serviceId ? "selected" : ""}>[${esc(getProductMeta(s.product).short)}] ${esc(s.email)}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.txEmail"))}</span>
            <input id="ed_accountEmail" type="text" value="${esc(tx.accountEmail || "")}" placeholder="${esc(t("ed.svcEmailPh"))}">
          </label>
        </div>
        <div class="field-row-3">
          <label class="field">
            <span>${esc(t("ed.txAmount"))}</span>
            <input id="ed_amount" type="number" step="0.01" value="${tx.amount ?? ""}">
          </label>
          <label class="field">
            <span>${esc(t("ed.currency"))}</span>
            <select id="ed_currency">
              ${CURRENCIES.map((c) => `<option value="${c}" ${(tx.currency || "USD") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>${esc(t("ed.txAmountCny"))}</span>
            <input id="ed_amountCny" type="number" step="0.01" value="${tx.amountCny ?? ""}" placeholder="${esc(t("ed.txAmountCnyPh"))}">
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.txPlan"))}</span>
            <input id="ed_plan" type="text" value="${esc(tx.plan || "")}" placeholder="${esc(t("ed.planPh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.txCard"))}</span>
            <select id="ed_cardId">
              <option value="">${esc(t("ed.txUnbound"))}</option>
              ${catCards.map((c) => `<option value="${esc(c.id)}" ${c.id === tx.cardId ? "selected" : ""}>${esc(c.name)}${c.last4 ? ` ${esc(c.last4)}` : ""}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.txPaymentMethod"))}</span>
            <input id="ed_paymentMethod" type="text" value="${esc(tx.paymentMethod || "")}" placeholder="${esc(t("ed.txPaymentMethodPh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.txReceipt"))}</span>
            <input id="ed_receiptNo" type="text" value="${esc(tx.receiptNo || "")}" placeholder="INV-...">
          </label>
        </div>
        <label class="field">
          <span>${esc(t("ed.note"))}</span>
          <textarea id="ed_note" rows="2">${esc(tx.note || "")}</textarea>
        </label>
      `;
    } else if (kind === "device") {
      const dev = (id && d.devices.find((x) => x.id === id)) || {
        name: "",
        type: "desktop",
        serial: "",
        region: "",
        status: "active",
        note: "",
      };
      html = `
        <div class="field-row">
          <label class="field">
            <span>${esc(t("ed.devName"))}</span>
            <input id="ed_name" type="text" value="${esc(dev.name)}" placeholder="${esc(t("ed.devNamePh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.devType"))}</span>
            <select id="ed_type">
              ${DEVICE_TYPE_KEYS.map((k) => `<option value="${k}" ${dev.type === k ? "selected" : ""}>${esc(t(`dtype.${k}`))}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="field-row-3">
          <label class="field">
            <span>${esc(t("ed.devSerial"))}</span>
            <input id="ed_serial" type="text" value="${esc(dev.serial || "")}">
          </label>
          <label class="field">
            <span>${esc(t("ed.devRegion"))}</span>
            <input id="ed_region" type="text" value="${esc(dev.region || "")}" placeholder="${esc(t("ed.regionPh"))}">
          </label>
          <label class="field">
            <span>${esc(t("ed.status"))}</span>
            <select id="ed_status">
              ${DEVICE_STATUS_KEYS.map((k) => `<option value="${k}" ${dev.status === k ? "selected" : ""}>${esc(t(`dstatus.${k}`))}</option>`).join("")}
            </select>
          </label>
        </div>
        <label class="field">
          <span>${esc(t("ed.note"))}</span>
          <textarea id="ed_note" rows="2">${esc(dev.note || "")}</textarea>
        </label>
      `;
    }

    $("#editorBody").innerHTML = html;
    if (kind === "service" || kind === "transaction") {
      bindProductCustomToggle();
    }
    if (kind === "transaction") {
      const svcSel = $("#ed_serviceId");
      if (svcSel) {
        svcSel.addEventListener("change", () => {
          const picked = catServices.find((x) => x.id === svcSel.value);
          if (!picked) return;
          const prodEl = $("#ed_product");
          const customWrap = $("#ed_productCustomWrap");
          const customInput = $("#ed_productCustom");
          if (prodEl) {
            if (Object.prototype.hasOwnProperty.call(KNOWN_PRODUCTS, picked.product)) {
              prodEl.value = picked.product;
              if (customWrap) customWrap.hidden = true;
            } else {
              prodEl.value = "__custom__";
              if (customWrap) customWrap.hidden = false;
              if (customInput) customInput.value = picked.product || "";
            }
          }
          if ($("#ed_accountEmail") && (!id || !$("#ed_accountEmail").value.trim())) {
            $("#ed_accountEmail").value = picked.email || "";
          }
          if ($("#ed_plan") && !$("#ed_plan").value.trim() && picked.plan) {
            $("#ed_plan").value = picked.plan;
          }
          if ($("#ed_amount") && !$("#ed_amount").value.trim() && picked.price != null) {
            $("#ed_amount").value = picked.price;
          }
          if ($("#ed_currency") && picked.currency) {
            $("#ed_currency").value = picked.currency;
          }
          const linkedMnt = picked.maintainerId ? catMaintainers.find((m) => m.id === picked.maintainerId) : null;
          const autoCardId = picked.cardIds?.[0] || linkedMnt?.cardIds?.[0] || "";
          if ($("#ed_cardId") && !$("#ed_cardId").value && autoCardId) {
            $("#ed_cardId").value = autoCardId;
          }
        });
      }
    }
    $("#editorModal").hidden = false;
  }

  function isEntityVisibleInState(nextState, kind, id) {
    if (!id || !nextState) return true;
    const map = {
      maintainer: nextState.maintainers,
      service: nextState.services,
      card: nextState.paymentCards,
      transaction: nextState.transactions,
      device: nextState.devices,
    };
    return (map[kind] || []).some((x) => x.id === id);
  }

  function readSelectedProduct() {
    const sel = ($("#ed_product")?.value || "").trim();
    if (sel === "__custom__") {
      const custom = normalizeProductSlug($("#ed_productCustom")?.value, "");
      return custom;
    }
    return sel || "other";
  }

  async function saveEditor() {
    const ed = state.editor;
    if (!ed) return;
    const val = (id) => ($(`#${id}`)?.value ?? "").trim();

    let endpoint = "";
    let payload = ed.id ? { id: ed.id } : {};

    if (ed.kind === "maintainer") {
      const email = val("ed_email");
      if (!email) {
        showToast(t("toast.reqMaintainerEmail"), "bad");
        return;
      }
      endpoint = "api/maintainers";
      payload = {
        ...payload,
        channel: val("ed_channel"),
        status: val("ed_status"),
        email,
        region: val("ed_region"),
        cardIds: [...document.querySelectorAll(".ed_card_chk:checked")].map((el) => el.value),
        deviceIds: [...document.querySelectorAll(".ed_dev_chk:checked")].map((el) => el.value),
        deviceLabel: val("ed_deviceLabel"),
        balance: val("ed_balance") === "" ? null : Number(val("ed_balance")),
        balanceCurrency: val("ed_balanceCurrency"),
        alertLevel: val("ed_alertLevel"),
        alertText: val("ed_alertText"),
      };
    } else if (ed.kind === "service") {
      const email = val("ed_email");
      if (!email) {
        showToast(t("toast.reqSvcEmail"), "bad");
        return;
      }
      const product = readSelectedProduct();
      if (!product) {
        showToast(t("toast.reqCustomProduct"), "bad");
        return;
      }
      const bindRaw = val("ed_magpieBind");
      let magpieProvider = "";
      let magpieUser = "";
      if (bindRaw.includes("::")) {
        const idx = bindRaw.indexOf("::");
        magpieProvider = bindRaw.slice(0, idx);
        magpieUser = bindRaw.slice(idx + 2);
      }
      endpoint = "api/services";
      payload = {
        ...payload,
        product,
        status: val("ed_status"),
        email,
        plan: val("ed_plan"),
        maintainerId: val("ed_maintainerId"),
        cardIds: [...document.querySelectorAll(".ed_svc_card_chk:checked")].map((el) => el.value),
        deviceIds: [...document.querySelectorAll(".ed_svc_dev_chk:checked")].map((el) => el.value),
        price: val("ed_price") === "" ? null : Number(val("ed_price")),
        currency: val("ed_currency"),
        billingCycle: val("ed_billingCycle"),
        renewDay: val("ed_renewDay") === "" ? null : Number(val("ed_renewDay")),
        autoRenew: Boolean($("#ed_autoRenew")?.checked),
        usageTag: val("ed_usageTag"),
        magpieProvider,
        magpieUser,
        primaryEmail: val("ed_primaryEmail"),
        loginLocation: val("ed_loginLocation"),
        alertText: val("ed_alertText"),
        note: val("ed_note"),
      };
    } else if (ed.kind === "card") {
      const name = val("ed_name");
      if (!name) {
        showToast(t("toast.reqCardName"), "bad");
        return;
      }
      endpoint = "api/cards";
      payload = {
        ...payload,
        name,
        last4: val("ed_last4"),
        brand: val("ed_brand"),
        currency: val("ed_currency"),
        status: val("ed_status"),
        note: val("ed_note"),
      };
    } else if (ed.kind === "transaction") {
      const product = readSelectedProduct();
      if (!product) {
        showToast(t("toast.reqCustomProduct"), "bad");
        return;
      }
      endpoint = "api/transactions";
      const serviceId = val("ed_serviceId");
      const catServices = state.data?.catalog?.services || state.data?.services || [];
      const linkedSvc = serviceId ? catServices.find((x) => x.id === serviceId) : null;
      const amount = val("ed_amount") === "" ? null : Number(val("ed_amount"));
      const currency = val("ed_currency") || "USD";
      let amountCny = val("ed_amountCny") === "" ? null : Number(val("ed_amountCny"));
      if (amount !== null && amountCny === null) {
        const rate = getRates()[currency];
        if (rate) amountCny = Number((amount * rate).toFixed(2));
      }
      payload = {
        ...payload,
        date: val("ed_date"),
        product: product || linkedSvc?.product || "claude",
        status: val("ed_status"),
        serviceId,
        maintainerId: linkedSvc?.maintainerId ?? undefined,
        cardId: val("ed_cardId"),
        accountEmail: val("ed_accountEmail") || linkedSvc?.email || "",
        amount,
        currency,
        amountCny,
        plan: val("ed_plan") || linkedSvc?.plan || "",
        receiptNo: val("ed_receiptNo"),
        paymentMethod: val("ed_paymentMethod"),
        note: val("ed_note"),
      };
    } else if (ed.kind === "device") {
      const name = val("ed_name");
      if (!name) {
        showToast(t("toast.reqDevName"), "bad");
        return;
      }
      endpoint = "api/devices";
      payload = {
        ...payload,
        name,
        type: val("ed_type"),
        serial: val("ed_serial"),
        region: val("ed_region"),
        status: val("ed_status"),
        note: val("ed_note"),
      };
    }

    try {
      const res = await apiFetch(endpoint, { method: "POST", body: JSON.stringify(payload) });
      const savedKind = ed.kind;
      const savedId = res.id || ed.id || "";
      state.data = res.state;
      $("#editorModal").hidden = true;
      state.editor = null;
      renderMain();
      if (state.drawerTarget) openDrawer(state.drawerTarget.type, state.drawerTarget.id);
      if (res.state?.scope?.active && savedId && !isEntityVisibleInState(res.state, savedKind, savedId)) {
        showToast(t("toast.savedHidden"), "ok", 4500);
      } else {
        showToast(t("toast.saved"), "ok");
      }
    } catch (err) {
      showToast(t("toast.saveFailed", { err: err.message }), "bad");
    }
  }

  async function deleteEditorEntity() {
    const ed = state.editor;
    if (!ed || !ed.id) return;
    const btn = $("#btnEditorDelete");
    if (!ed.deleteArmed) {
      ed.deleteArmed = true;
      btn.textContent = t("action.deleteConfirm");
      setTimeout(() => {
        if (state.editor === ed) {
          ed.deleteArmed = false;
          btn.textContent = t("action.delete");
        }
      }, 3500);
      return;
    }

    const routeMap = {
      maintainer: "api/maintainers",
      service: "api/services",
      card: "api/cards",
      transaction: "api/transactions",
      device: "api/devices",
    };
    try {
      const res = await apiFetch(`${routeMap[ed.kind]}/${encodeURIComponent(ed.id)}`, { method: "DELETE" });
      state.data = res.state;
      $("#editorModal").hidden = true;
      if (state.drawerTarget && state.drawerTarget.id === ed.id) closeDrawer();
      state.editor = null;
      renderMain();
      showToast(t("toast.deleted"), "ok");
    } catch (err) {
      showToast(t("toast.deleteFailed", { err: err.message }), "bad");
    }
  }

  // =========================================================================
  // Main Render Loop & Data Loading
  // =========================================================================
  function renderMain() {
    if (!state.data) return;
    renderDynamicFilters();
    syncControlStates();
    const ctx = computeFilteredContext();
    renderHeader();
    renderFilterStatus(ctx);
    renderKpis(ctx);
    renderAlertStrip(ctx);
    const main = $("#mainView");
    if (state.view === "cards") main.innerHTML = renderCardsView(ctx);
    else if (state.view === "graph") {
      main.innerHTML = renderGraphView(ctx);
      applyGraphHighlight(state.pinnedNodeId);
    } else if (state.view === "services") main.innerHTML = renderServicesView(ctx);
    else if (state.view === "transactions") main.innerHTML = renderTransactionsView(ctx);
    else main.innerHTML = renderOpsView(ctx);
  }

  async function loadState() {
    try {
      state.data = await apiFetch("api/state");
      renderMain();
      if (state.drawerTarget) openDrawer(state.drawerTarget.type, state.drawerTarget.id);
      return true;
    } catch (err) {
      if (err?.status === 401) {
        renderSessionExpiredBanner();
      } else {
        const msg =
          err?.code === "ledger_unreadable"
            ? t("app.ledgerUnreadable", { err: err.message })
            : t("app.loadFailed", { err: err.message });
        $("#mainView").innerHTML = `<div class="empty-box" style="color:var(--bad)">${esc(msg)}</div>`;
      }
      return false;
    }
  }

  function populateSettingsInputs() {
    const s = state.data?.settings || {};
    const rates = { ...DEFAULT_RATES_TO_CNY, ...(s.ratesToCny || {}) };
    const chk = $("#setOnlyRouted");
    if (chk) chk.checked = s.onlyRouted !== false;
    const dispSel = $("#setDisplayCurrency");
    if (dispSel) dispSel.value = getDisplayCurrency();
    $("#setWarnThreshold").value = s.cardWarnThreshold ?? 5;
    $("#setRateUSD").value = rates.USD;
    $("#setRateEUR").value = rates.EUR;
    $("#setRateGBP").value = rates.GBP;
    $("#setRateJPY").value = rates.JPY;
    $("#setRateHKD").value = rates.HKD;
    $("#setRateTRY").value = rates.TRY;
    const pathEl = $("#setLedgerPath");
    if (pathEl) pathEl.textContent = state.data?.meta?.ledgerFile || "ledger.json";
  }

  function openSettings() {
    populateSettingsInputs();
    $("#settingsModal").hidden = false;
  }

  // =========================================================================
  // Event Bindings (zero native confirm / alert / form submit for sandbox)
  // =========================================================================
  $("#btnAddMenu").addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = $("#addMenu");
    menu.hidden = !menu.hidden;
  });

  $("#btnRefresh").addEventListener("click", async () => {
    const ok = await loadState();
    if (!ok) {
      showToast(t("toast.refreshFailed"), "bad");
    } else if (state.data?.meta?.magpieConnected) {
      showToast(t("toast.refreshedOnline"), "ok");
    } else {
      showToast(t("toast.refreshedOffline"), "ok");
    }
  });

  $("#btnPrivacy").addEventListener("click", (e) => {
    state.privacy = !state.privacy;
    e.currentTarget.setAttribute("aria-pressed", String(state.privacy));
    syncLangButton();
    renderMain();
    if (state.drawerTarget) openDrawer(state.drawerTarget.type, state.drawerTarget.id);
    showToast(state.privacy ? t("toast.privacyOn") : t("toast.privacyOff"), "ok");
  });

  $("#btnLang").addEventListener("click", () => {
    if (!I18N) return;
    const next = I18N.getLang() === "zh" ? "en" : "zh";
    applyLanguage(next, true);
  });

  $("#btnTheme").addEventListener("click", () => {
    const root = document.documentElement;
    for (const k of [
      "bg", "card", "pane", "fg", "fg-2", "muted", "faint", "line",
      "accent", "accent-soft", "accent-fg", "green", "red", "amber",
    ]) {
      root.style.removeProperty(`--${k}`);
    }
    root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
  });

  $("#btnSettings").addEventListener("click", openSettings);
  $("#btnCloseSettings").addEventListener("click", () => ($("#settingsModal").hidden = true));
  $("#btnCloseEditor").addEventListener("click", () => ($("#editorModal").hidden = true));
  $("#btnEditorCancel").addEventListener("click", () => ($("#editorModal").hidden = true));
  $("#btnEditorSave").addEventListener("click", saveEditor);
  $("#btnEditorDelete").addEventListener("click", deleteEditorEntity);
  $("#btnCloseDrawer").addEventListener("click", closeDrawer);
  $("#drawerBackdrop").addEventListener("click", closeDrawer);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      $("#addMenu").hidden = true;
      $("#editorModal").hidden = true;
      $("#settingsModal").hidden = true;
      closeDrawer();
      return;
    }
    if (e.key === "Enter" && e.target && e.target.id === "quickNoteInput") {
      e.preventDefault();
      $("#btnAddQuickNote")?.click();
    }
  });

  $("#viewTabs").addEventListener("click", (e) => {
    const tab = e.target.closest(".tab");
    if (!tab) return;
    state.view = tab.dataset.view;
    syncControlStates();
    renderMain();
  });

  $("#channelFilter").addEventListener("click", (e) => {
    const pill = e.target.closest(".pill");
    if (!pill) return;
    state.channel = pill.dataset.channel;
    syncControlStates();
    renderMain();
  });

  $("#productFilter").addEventListener("click", (e) => {
    const pill = e.target.closest(".pill");
    if (!pill) return;
    state.product = pill.dataset.product;
    syncControlStates();
    renderMain();
  });

  $("#chkOnlyRouted").addEventListener("change", async (e) => {
    const onlyRouted = Boolean(e.target.checked);
    try {
      const res = await apiFetch("api/settings", {
        method: "POST",
        body: JSON.stringify({ onlyRouted }),
      });
      state.data = res.state;
      state.tlRange = "auto";
      state.tlOffsetMonths = 0;
      state.tlHighlightKey = null;
      renderMain();
      showToast(onlyRouted ? t("toast.switchedRouted") : t("toast.switchedAll"), "ok");
    } catch (err) {
      e.target.checked = !onlyRouted;
      showToast(t("toast.actionFailed", { err: err.message }), "bad");
    }
  });

  $("#chkActiveOnly").addEventListener("change", (e) => {
    state.activeOnly = e.target.checked;
    renderMain();
  });

  $("#searchInput").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderMain();
  });

  // Settings & Backup controls
  $("#btnSaveSettings").addEventListener("click", async () => {
    try {
      const res = await apiFetch("api/settings", {
        method: "POST",
        body: JSON.stringify({
          displayCurrency: $("#setDisplayCurrency")?.value || "CNY",
          onlyRouted: $("#setOnlyRouted") ? Boolean($("#setOnlyRouted").checked) : true,
          cardWarnThreshold: Number($("#setWarnThreshold").value || 5),
          ratesToCny: {
            USD: Number($("#setRateUSD").value || DEFAULT_RATES_TO_CNY.USD),
            EUR: Number($("#setRateEUR").value || DEFAULT_RATES_TO_CNY.EUR),
            GBP: Number($("#setRateGBP").value || DEFAULT_RATES_TO_CNY.GBP),
            JPY: Number($("#setRateJPY").value || DEFAULT_RATES_TO_CNY.JPY),
            HKD: Number($("#setRateHKD").value || DEFAULT_RATES_TO_CNY.HKD),
            TRY: Number($("#setRateTRY").value || DEFAULT_RATES_TO_CNY.TRY),
          },
        }),
      });
      state.data = res.state;
      populateSettingsInputs();
      renderMain();
      showToast(t("toast.settingsSaved"), "ok");
    } catch (err) {
      showToast(t("toast.saveFailed", { err: err.message }), "bad");
    }
  });

  $("#btnResetRates").addEventListener("click", async () => {
    try {
      const res = await apiFetch("api/settings", {
        method: "POST",
        body: JSON.stringify({ resetRates: true }),
      });
      state.data = res.state;
      populateSettingsInputs();
      renderMain();
      showToast(t("toast.ratesReset"), "ok");
    } catch (err) {
      showToast(t("toast.actionFailed", { err: err.message }), "bad");
    }
  });

  $("#btnExportJson").addEventListener("click", async () => {
    try {
      const dump = await apiFetch("api/export");
      const text = JSON.stringify(dump, null, 2);
      $("#backupJsonArea").value = text;
      const inSandboxedIframe = location.origin === "null" || window.self !== window.top;
      if (!inSandboxedIframe) {
        try {
          const blob = new Blob([text], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `magpie-billing-backup-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
          // ignore sandbox download restriction
        }
      }
      showToast(t("toast.exported"), "ok");
    } catch (err) {
      showToast(t("toast.actionFailed", { err: err.message }), "bad");
    }
  });

  $("#btnCopyJson").addEventListener("click", async () => {
    const area = $("#backupJsonArea");
    if (!area.value.trim()) {
      showToast(t("toast.exportEmpty"), "bad");
      return;
    }
    try {
      await navigator.clipboard.writeText(area.value);
      showToast(t("toast.exportCopied"), "ok");
    } catch {
      area.select();
      const copied = document.execCommand && document.execCommand("copy");
      showToast(copied ? t("toast.exportCopied") : t("toast.copyManual"), copied ? "ok" : "bad");
    }
  });

  async function runImport(mode) {
    const raw = $("#backupJsonArea").value.trim();
    if (!raw) {
      showToast(t("toast.pasteFirst"), "bad");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      showToast(t("toast.invalidJson"), "bad");
      return;
    }
    try {
      const res = await apiFetch("api/import", {
        method: "POST",
        body: JSON.stringify({ mode, data: parsed }),
      });
      state.data = res.state;
      $("#settingsModal").hidden = true;
      renderMain();
      showToast(mode === "replace" ? t("toast.importedReplace") : t("toast.importedMerge"), "ok");
    } catch (err) {
      showToast(t("toast.importFailed", { err: err.message }), "bad");
    }
  }

  let replaceArmed = false;
  $("#btnImportMerge").addEventListener("click", () => runImport("merge"));
  $("#btnImportReplace").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (!replaceArmed) {
      replaceArmed = true;
      btn.textContent = t("set.confirmReplace");
      setTimeout(() => {
        replaceArmed = false;
        btn.textContent = t("set.importReplace");
      }, 3500);
      return;
    }
    replaceArmed = false;
    btn.textContent = t("set.importReplace");
    runImport("replace");
  });

  let demoArmed = false;
  $("#btnLoadDemo").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const isEmpty = Boolean(state.data?.summary?.isEmpty);
    if (!isEmpty && !demoArmed) {
      demoArmed = true;
      btn.textContent = t("set.confirmLoadDemo");
      setTimeout(() => {
        demoArmed = false;
        btn.textContent = t("set.loadDemo");
      }, 3500);
      return;
    }
    demoArmed = false;
    btn.textContent = t("set.loadDemo");
    try {
      const res = await apiFetch("api/demo", {
        method: "POST",
        body: JSON.stringify({ action: "load", lang: I18N ? I18N.getLang() : "en" }),
      });
      state.data = res.state;
      $("#settingsModal").hidden = true;
      renderMain();
      showToast(t("toast.demoLoaded"), "ok");
    } catch (err) {
      showToast(t("toast.actionFailed", { err: err.message }), "bad");
    }
  });

  let clearArmed = false;
  $("#btnClearAll").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!clearArmed) {
      clearArmed = true;
      btn.textContent = t("set.confirmClear");
      setTimeout(() => {
        clearArmed = false;
        btn.textContent = t("set.clearAll");
      }, 3500);
      return;
    }
    clearArmed = false;
    btn.textContent = t("set.clearAll");
    try {
      const res = await apiFetch("api/demo", { method: "POST", body: JSON.stringify({ action: "clear" }) });
      state.data = res.state;
      $("#settingsModal").hidden = true;
      closeDrawer();
      renderMain();
      showToast(t("toast.cleared"), "ok");
    } catch (err) {
      showToast(t("toast.actionFailed", { err: err.message }), "bad");
    }
  });

  // Global delegated click handlers
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("#addMenuWrap")) $("#addMenu").hidden = true;

    if (e.target.id === "btnReloadPage") {
      location.reload();
      return;
    }

    if (e.target.closest("[data-reset-filters]")) {
      resetFilters();
      return;
    }

    if (e.target.closest("#btnAlertCollapse")) {
      state.alertsCollapsed = !state.alertsCollapsed;
      renderAlertStrip(computeFilteredContext());
      return;
    }

    if (e.target.closest("#btnAlertExpandMore")) {
      state.alertsExpanded = !state.alertsExpanded;
      renderAlertStrip(computeFilteredContext());
      return;
    }

    const createBtn = e.target.closest("[data-create]");
    if (createBtn) {
      e.stopPropagation();
      $("#addMenu").hidden = true;
      openEditor(createBtn.dataset.create, null, {});
      return;
    }

    const attachBtn = e.target.closest("[data-attach-maintainer]");
    if (attachBtn) {
      e.stopPropagation();
      openEditor("service", null, { maintainerId: attachBtn.dataset.attachMaintainer });
      return;
    }

    const editBtn = e.target.closest("[data-edit-kind][data-edit-id]");
    if (editBtn) {
      e.stopPropagation();
      openEditor(editBtn.dataset.editKind, editBtn.dataset.editId);
      return;
    }

    const renewBtn = e.target.closest("[data-confirm-renew]");
    if (renewBtn) {
      e.stopPropagation();
      const sid = renewBtn.dataset.confirmRenew;
      try {
        const res = await apiFetch(`api/services/${encodeURIComponent(sid)}/renew`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        state.data = res.state;
        renderMain();
        if (state.drawerTarget) openDrawer(state.drawerTarget.type, state.drawerTarget.id);
        showToast(t("toast.renewRecorded"), "ok");
      } catch (err) {
        showToast(t("toast.actionFailed", { err: err.message }), "bad");
      }
      return;
    }

    const bindMagpieBtn = e.target.closest("[data-bind-magpie-idx]");
    if (bindMagpieBtn) {
      e.stopPropagation();
      const idx = Number(bindMagpieBtn.dataset.bindMagpieIdx);
      const ma = state.data?.unmatchedMagpie?.[idx];
      if (ma) {
        const alias = String(ma.alias || "").trim();
        const planFromAlias = alias.match(/\(([^)]+)\)/)?.[1] || "";
        openEditor("service", null, {
          product: inferProductFromProvider(ma.provider),
          email: ma.user.includes("@") ? ma.user : alias || ma.user,
          plan: ma.plan || planFromAlias,
          magpieProvider: ma.provider,
          magpieUser: ma.user,
          loginLocation: `Magpie (${ma.provider})`,
        });
      }
      return;
    }

    if (e.target.id === "btnOnbImportMagpie" || e.target.id === "btnImportUnmatched") {
      try {
        const res = await apiFetch("api/import-magpie", { method: "POST" });
        state.data = res.state;
        renderMain();
        showToast(
          res.importedCount > 0 ? t("toast.importedCount", { n: res.importedCount }) : t("toast.importedNone"),
          "ok",
        );
      } catch (err) {
        showToast(t("toast.importFailed", { err: err.message }), "bad");
      }
      return;
    }

    if (e.target.id === "btnOnbDemo") {
      try {
        const res = await apiFetch("api/demo", {
          method: "POST",
          body: JSON.stringify({ action: "load", lang: I18N ? I18N.getLang() : "en" }),
        });
        state.data = res.state;
        renderMain();
        showToast(t("toast.demoLoaded"), "ok");
      } catch (err) {
        showToast(t("toast.actionFailed", { err: err.message }), "bad");
      }
      return;
    }

    if (e.target.id === "btnAddQuickNote") {
      const input = $("#quickNoteInput");
      const mntId = e.target.dataset.mntId;
      const text = input?.value?.trim();
      if (!text) {
        showToast(t("toast.reqNoteText"), "bad");
        return;
      }
      try {
        const res = await apiFetch(`api/maintainers/${encodeURIComponent(mntId)}/notes`, {
          method: "POST",
          body: JSON.stringify({ text }),
        });
        state.data = res.state;
        renderMain();
        openDrawer("maintainer", mntId);
        showToast(t("toast.noteAdded"), "ok");
      } catch (err) {
        showToast(t("toast.actionFailed", { err: err.message }), "bad");
      }
      return;
    }

    const delNoteBtn = e.target.closest("[data-del-note-mnt][data-del-note-id]");
    if (delNoteBtn) {
      e.stopPropagation();
      const mntId = delNoteBtn.dataset.delNoteMnt;
      const noteId = delNoteBtn.dataset.delNoteId;
      try {
        const res = await apiFetch(
          `api/maintainers/${encodeURIComponent(mntId)}/notes/${encodeURIComponent(noteId)}`,
          { method: "DELETE" },
        );
        state.data = res.state;
        renderMain();
        openDrawer("maintainer", mntId);
        showToast(t("toast.noteDeleted"), "ok");
      } catch (err) {
        showToast(t("toast.deleteFailed", { err: err.message }), "bad");
      }
      return;
    }

    if (e.target.id === "btnClearPin") {
      state.pinnedNodeId = null;
      state.hoveredNodeId = null;
      applyGraphHighlight(null);
      return;
    }

    const kpi = e.target.closest("[data-kpi-action]");
    if (kpi) {
      const act = kpi.dataset.kpiAction;
      if (act === "alert") {
        state.view = "cards";
        state.channel = "alert";
      } else if (act === "ops") {
        state.view = "ops";
      } else if (act === "services") {
        state.view = "services";
      } else if (act === "transactions") {
        state.view = "transactions";
      } else {
        state.view = "cards";
        state.channel = "all";
        state.product = "all";
      }
      syncControlStates();
      renderMain();
      return;
    }

    const tlRangeBtn = e.target.closest("[data-tl-range]");
    if (tlRangeBtn) {
      state.tlRange = tlRangeBtn.dataset.tlRange;
      state.tlOffsetMonths = 0;
      renderMain();
      return;
    }

    const tlStepBtn = e.target.closest("[data-tl-step]");
    if (tlStepBtn) {
      const dir = Number(tlStepBtn.dataset.tlStep) || 0;
      const eff = state.tlEffectiveRange || (state.tlRange === "auto" ? "1y" : state.tlRange);
      if (eff !== "all" && dir !== 0) {
        const stepMap = { "3m": 1, "6m": 2, "1y": 4, "3y": 12 };
        const step = stepMap[eff] || 3;
        state.tlRange = eff;
        state.tlOffsetMonths += dir * step;
        renderMain();
      }
      return;
    }

    if (e.target.closest("[data-tl-today]")) {
      state.tlOffsetMonths = 0;
      renderMain();
      return;
    }

    const tlStatusBtn = e.target.closest("[data-tl-status]");
    if (tlStatusBtn) {
      state.tlStatus = tlStatusBtn.dataset.tlStatus;
      state.tlHighlightKey = null;
      renderMain();
      return;
    }

    const tlColorBtn = e.target.closest("[data-tl-color]");
    if (tlColorBtn) {
      state.tlColorBy = tlColorBtn.dataset.tlColor;
      state.tlHighlightKey = null;
      renderMain();
      return;
    }

    const tlLegendBtn = e.target.closest("[data-tl-legend]");
    if (tlLegendBtn) {
      const key = tlLegendBtn.dataset.tlLegend;
      state.tlHighlightKey = state.tlHighlightKey === key ? null : key;
      applyTimelineLegendHighlight();
      return;
    }

    const tlSeg = e.target.closest("[data-tl-seg]");
    if (tlSeg) {
      const meta = state.tlSegMeta[Number(tlSeg.dataset.tlSeg)];
      if (meta) {
        hideTimelineTooltip();
        if (meta.kind === "recorded" && meta.txId) {
          openEditor("transaction", meta.txId);
        } else if (meta.serviceId) {
          openDrawer("service", meta.serviceId);
        }
      }
      return;
    }

    const graphNode = e.target.closest("[data-graph-node]");
    if (graphNode) {
      const gid = graphNode.dataset.graphNode;
      state.pinnedNodeId = state.pinnedNodeId === gid ? null : gid;
      applyGraphHighlight(state.pinnedNodeId);
      if (graphNode.dataset.openType && graphNode.dataset.openId) {
        openDrawer(graphNode.dataset.openType, graphNode.dataset.openId);
      }
      return;
    }

    const opener = e.target.closest("[data-open-type][data-open-id]");
    if (opener) {
      e.stopPropagation();
      openDrawer(opener.dataset.openType, opener.dataset.openId);
    }
  });

  // SVG hover & keyboard focus interactions (zero DOM rebuild)
  let lastTlMouseX = -1;
  let lastTlMouseY = -1;
  $("#mainView").addEventListener("mouseover", (e) => {
    if (state.view === "graph") {
      const node = e.target.closest("[data-graph-node]");
      const nextId = node ? node.dataset.graphNode : null;
      if (nextId !== state.hoveredNodeId) {
        state.hoveredNodeId = nextId;
        applyGraphHighlight(state.hoveredNodeId || state.pinnedNodeId);
      }
      return;
    }
    if (state.view === "transactions") {
      const moved = e.clientX !== lastTlMouseX || e.clientY !== lastTlMouseY;
      lastTlMouseX = e.clientX;
      lastTlMouseY = e.clientY;
      const seg = e.target.closest(".tl-seg");
      if (seg) {
        showTimelineTooltip(seg);
      } else if (e.target.closest("#tlStageWrap")) {
        const hasKeyboardSegFocus = Boolean(document.activeElement?.closest?.(".tl-seg"));
        if (moved || !hasKeyboardSegFocus) hideTimelineTooltip();
      }
    }
  });

  $("#mainView").addEventListener("mouseleave", () => {
    if (state.view === "graph" && state.hoveredNodeId) {
      state.hoveredNodeId = null;
      applyGraphHighlight(state.pinnedNodeId);
    }
    if (state.view === "transactions") {
      hideTimelineTooltip();
    }
  });

  $("#mainView").addEventListener("focusin", (e) => {
    if (state.view !== "transactions") return;
    const seg = e.target.closest(".tl-seg");
    if (seg) showTimelineTooltip(seg);
  });

  $("#mainView").addEventListener("focusout", (e) => {
    if (state.view !== "transactions") return;
    if (!e.relatedTarget || !e.relatedTarget.closest?.(".tl-seg")) {
      hideTimelineTooltip();
    }
  });

  $("#mainView").addEventListener("keydown", (e) => {
    if (state.view !== "transactions") return;
    if (e.key === "Enter" || e.key === " ") {
      const seg = e.target.closest(".tl-seg");
      if (seg) {
        e.preventDefault();
        seg.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }
    }
  });

  if (typeof ResizeObserver === "function") {
    let lastMainW = 0;
    let resizeRaf = 0;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (state.view === "transactions" && w > 0 && lastMainW > 0 && Math.abs(w - lastMainW) > 8) {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          if (state.view === "transactions") renderMain();
        });
      }
      if (w > 0) lastMainW = w;
    });
    ro.observe($("#mainView"));
  }

  loadState();
})();
