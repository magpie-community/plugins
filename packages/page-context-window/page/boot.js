(async () => {
  const DEFAULT_PORT = 3489;
  let port = DEFAULT_PORT;
  let theme = "";
  let lang = "";
  let tokens = null;
  let serviceUrl = null;

  const BOOT_TEXT = {
    en: {
      title: "Context Window",
      connecting: "Connecting to context monitor service…",
      offlineLocal: (p) => `Local context monitor service is not running (127.0.0.1:${p}).`,
      offlineProxy: "Context monitor service did not respond via Magpie proxy.",
      remoteHint: (p) => `Opened remotely. Forward port ${p} to this browser before continuing.`,
      retry: "Retry",
      proceed: "Continue",
    },
    zh: {
      title: "上下文窗口",
      connecting: "正在连接到上下文监控服务…",
      offlineLocal: (p) => `本地上下文监控服务未运行（127.0.0.1:${p}）。`,
      offlineProxy: "通过 Magpie 代理连接上下文监控服务超时，请稍后重试。",
      remoteHint: (p) => `当前为远程浏览器访问，请先转发本地端口 ${p} 后再继续。`,
      retry: "重试",
      proceed: "继续",
    },
    "zh-TW": {
      title: "上下文視窗",
      connecting: "正在連線至上下文監控服務…",
      offlineLocal: (p) => `本機上下文監控服務未執行（127.0.0.1:${p}）。`,
      offlineProxy: "透過 Magpie 代理連線上下文監控服務逾時，請稍後重試。",
      remoteHint: (p) => `目前為遠端瀏覽器存取，請先轉發本機連接埠 ${p} 後再繼續。`,
      retry: "重試",
      proceed: "繼續",
    },
    ja: {
      title: "コンテキスト",
      connecting: "コンテキスト監視サービスへ接続中…",
      offlineLocal: (p) => `ローカル監視サービスが起動していません（127.0.0.1:${p}）。`,
      offlineProxy: "Magpie プロキシ経由の接続がタイムアウトしました。",
      remoteHint: (p) => `リモート接続です。ポート ${p} を転送してから続行してください。`,
      retry: "再試行",
      proceed: "続行",
    },
    de: {
      title: "Kontextfenster",
      connecting: "Verbinde mit dem Kontext-Monitor…",
      offlineLocal: (p) => `Lokaler Dienst läuft nicht (127.0.0.1:${p}).`,
      offlineProxy: "Zeitüberschreitung über den Magpie-Proxy.",
      remoteHint: (p) => `Remote-Zugriff erkannt. Leite Port ${p} weiter, bevor du fortfährst.`,
      retry: "Erneut versuchen",
      proceed: "Fortfahren",
    },
  };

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

  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  try {
    const t = await window.magpie?.ready;
    if (t) {
      if (typeof t.dark === "boolean") theme = t.dark ? "dark" : "light";
      if (typeof t.lang === "string" && t.lang) lang = normLang(t.lang);
      if (t.tokens && typeof t.tokens === "object") tokens = t.tokens;
    }
  } catch { /* ignore */ }

  lang = lang || normLang("");
  const msg = BOOT_TEXT[lang] || BOOT_TEXT.en;
  const titleEl = document.getElementById("title");
  const saidEl = document.getElementById("said");
  if (titleEl) titleEl.textContent = msg.title;
  if (saidEl) saidEl.textContent = msg.connecting;
  document.documentElement.lang = lang;

  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && s.trim()) {
      const parsed = new URL(s.trim(), location.href);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        serviceUrl = parsed;
      }
    }
  } catch { /* ignore */ }

  try {
    const o = await window.magpie?.options?.get?.();
    if (o && Number.isFinite(Number(o.port)) && Number(o.port) > 0) port = Number(o.port);
  } catch { /* ignore */ }

  const q = new URLSearchParams();
  if (theme) q.set("theme", theme);
  if (lang) q.set("lang", lang);
  if (tokens) {
    const slim = {};
    for (const [k, v] of Object.entries(tokens)) {
      const s = String(v ?? "").trim();
      if (s) slim[k] = s;
    }
    if (Object.keys(slim).length) {
      try {
        q.set("tokens", encodeBase64Utf8(JSON.stringify(slim)));
      } catch { /* ignore */ }
    }
  }

  function isLoopback(host) {
    const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
    return (
      !h ||
      h === "localhost" ||
      h.endsWith(".localhost") ||
      h === "::1" ||
      /^127\./.test(h)
    );
  }

  function buildTargetUrl() {
    const base = serviceUrl
      ? new URL(serviceUrl.href)
      : new URL(`http://127.0.0.1:${port}/`);
    if (!base.pathname.endsWith("/")) {
      base.pathname += "/";
    }
    for (const [k, v] of q.entries()) {
      base.searchParams.set(k, v);
    }
    return base;
  }

  let offlineTimer = null;

  function clearActions() {
    if (offlineTimer !== null) {
      clearTimeout(offlineTimer);
      offlineTimer = null;
    }
    const oldRetry = document.getElementById("boot-retry");
    if (oldRetry) oldRetry.remove();
  }

  function showOffline(isProxy, onRetry) {
    const said = document.getElementById("said");
    if (!said) return;
    clearActions();
    said.textContent = isProxy ? msg.offlineProxy : msg.offlineLocal(port);
    const btn = document.createElement("button");
    btn.id = "boot-retry";
    btn.type = "button";
    btn.textContent = msg.retry;
    btn.addEventListener("click", onRetry);
    (said.parentNode || said).appendChild(btn);
  }

  function connectAndRedirect(isProxy) {
    const targetUrl = buildTargetUrl();
    clearActions();
    if (saidEl) saidEl.textContent = msg.connecting;
    offlineTimer = setTimeout(() => {
      offlineTimer = null;
      showOffline(isProxy, () => {
        connectAndRedirect(isProxy);
      });
    }, 5000);
    location.replace(targetUrl.href);
  }

  if (serviceUrl) {
    connectAndRedirect(true);
    return;
  }

  if (!isLoopback(location.hostname)) {
    const said = document.getElementById("said");
    if (said) {
      said.textContent = "";
      const p = document.createElement("p");
      p.textContent = msg.remoteHint(port);
      const btn = document.createElement("button");
      btn.id = "boot-proceed";
      btn.type = "button";
      btn.textContent = msg.proceed;
      btn.addEventListener("click", () => {
        connectAndRedirect(false);
      });
      said.appendChild(p);
      said.appendChild(btn);
    }
    return;
  }

  connectAndRedirect(false);
})();
