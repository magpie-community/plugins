// Magpie page bootstrapper: locates the local Billing service via window.magpie.service
// (for magpie web reverse proxy) or 127.0.0.1:<port> (desktop app), preserving lang & theme.
(async () => {
  const DEFAULT_PORT = 3507;
  const BRIDGE_TIMEOUT_MS = 1500;
  const words = {
    en: {
      title: "Billing",
      bridging: "Connecting to Magpie host bridge…",
      nobridge: "No host bridge — opening local service…",
      ready: "Located service via Magpie proxy, opening…",
      readyLocal: "Ready — opening Billing…",
      err: (m) => `Bridge error: ${m} — opening local service…`,
      hint: (p) => `Still waiting? Make sure port ${p} is free, or change it in plugin options.`,
    },
    zh: {
      title: "账单",
      bridging: "正在连接 Magpie 宿主桥接…",
      nobridge: "未检测到宿主桥接，直接打开本机服务…",
      ready: "已定位反代服务，正在进入…",
      readyLocal: "已就绪，正在打开账单…",
      err: (m) => `桥接未响应：${m} — 将直接打开本机服务…`,
      hint: (p) => `长时间未响应？请确认本机端口 ${p} 未被占用，或在插件选项中修改端口。`,
    },
  };

  function withTimeout(promise, ms, fallbackValue) {
    if (!promise || typeof promise.then !== "function") return Promise.resolve(promise);
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).finally(() => {
        if (timer !== null) clearTimeout(timer);
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallbackValue), ms);
      }),
    ]);
  }

  let lang = String(navigator.language || "en").toLowerCase().startsWith("zh") ? "zh" : "en";
  let port = DEFAULT_PORT;
  let theme = "";
  const bar = document.getElementById("bar");
  const msg = document.getElementById("msg");
  const hint = document.getElementById("hint");

  const say = (text, bad) => {
    if (!msg) return;
    msg.textContent = text;
    msg.classList.toggle("bad", Boolean(bad));
  };
  const setBar = (pct, bad) => {
    if (!bar) return;
    bar.style.width = pct + "%";
    if (bar.parentElement) bar.parentElement.classList.toggle("bad", Boolean(bad));
  };

  setBar(20);
  const creep = setInterval(() => {
    setBar(Math.min(48, (parseFloat(bar?.style.width) || 20) + 3));
  }, 300);

  let service = "";
  let bridgeErr = "";
  const hasBridge = Boolean(window.magpie);
  const TIMED_OUT = Symbol("timeout");

  try {
    try {
      const current = await withTimeout(window.magpie?.ready, BRIDGE_TIMEOUT_MS, TIMED_OUT);
      if (current === TIMED_OUT) {
        bridgeErr = "bridge timeout";
      } else if (current) {
        if (typeof current.lang === "string" && current.lang) {
          lang = current.lang.toLowerCase().startsWith("zh") ? "zh" : "en";
        }
        if (typeof current.dark === "boolean") {
          theme = current.dark ? "dark" : "light";
        }
      }
    } catch (err) {
      bridgeErr = String(err?.message || "handshake failed");
    }

    try {
      const opts = await withTimeout(window.magpie?.options?.get?.(), BRIDGE_TIMEOUT_MS, null);
      const n = Number(opts?.port);
      if (Number.isInteger(n) && n > 0 && n < 65536) port = n;
    } catch {
      // fallback to DEFAULT_PORT
    }

    try {
      const s = window.magpie?.service;
      if (typeof s === "string" && s.trim()) {
        const resolved = new URL(s.trim(), location.href);
        if (resolved.protocol === "http:" || resolved.protocol === "https:") {
          service = resolved.href;
        }
      }
    } catch {
      // desktop mode uses loopback directly
    }
  } finally {
    clearInterval(creep);
  }
  const w = words[lang] || words.en;
  document.documentElement.lang = lang;
  document.title = w.title;
  const titleEl = document.querySelector(".box b");
  if (titleEl) titleEl.textContent = w.title;

  if (bridgeErr) {
    setBar(40, true);
    say(w.err(bridgeErr), true);
  } else if (!hasBridge) {
    setBar(75);
    say(w.nobridge);
  } else {
    setBar(85);
    say(service ? w.ready : w.readyLocal);
  }

  let target = service || `http://127.0.0.1:${port}/`;
  try {
    const u = new URL(target, location.href);
    if (!u.pathname.endsWith("/")) u.pathname += "/";
    u.searchParams.set("lang", lang);
    if (theme) u.searchParams.set("theme", theme);
    target = u.href;
  } catch {
    if (!target.includes("?") && !target.endsWith("/")) target += "/";
    target += (target.includes("?") ? "&" : "?") + "lang=" + lang + (theme ? "&theme=" + theme : "");
  }

  // Insert dynamic meta refresh fallback only after target URL is resolved
  const meta = document.createElement("meta");
  meta.httpEquiv = "refresh";
  meta.content = "1;url=" + target;
  document.head.appendChild(meta);

  setTimeout(() => {
    try {
      location.replace(target);
    } catch {
      // meta refresh handles fallback
    }
  }, 180);

  setTimeout(() => {
    if (hint) {
      hint.textContent = w.hint(port);
      hint.hidden = false;
    }
  }, 4500);
})();
