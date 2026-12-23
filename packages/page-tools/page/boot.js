// Magpie sandboxed bridge page: locates the local MCP Tools service via
// window.magpie.service (magpie web proxy) or http://127.0.0.1:<port>/ (desktop).
(async () => {
  const DEFAULT_PORT = 3432;
  const BRIDGE_TIMEOUT_MS = 1500;
  const words = {
    en: {
      title: "MCP Tools",
      ready: "Located service via Magpie proxy, opening…",
      readyLocal: "Ready — opening MCP Tools…",
      err: (m) => `Bridge error: ${m} — opening local service…`,
      hint: (p) => `Still waiting? Make sure port ${p} is free, or change it in plugin options.`,
    },
    zh: {
      title: "MCP 工具箱",
      ready: "已定位反代服务，正在进入…",
      readyLocal: "已就绪，正在打开 MCP 工具箱…",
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

  let service = "";
  let bridgeErr = "";
  const TIMED_OUT = Symbol("timeout");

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
  } catch {}

  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && s.trim()) {
      const resolved = new URL(s.trim(), location.href);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        service = resolved.href;
      }
    }
  } catch {}

  const w = words[lang] || words.en;
  document.documentElement.lang = lang;
  document.title = w.title;
  const titleEl = document.querySelector(".box b");
  if (titleEl) titleEl.textContent = w.title;

  if (bridgeErr) {
    setBar(45, true);
    say(w.err(bridgeErr), true);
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
  } catch {}

  setTimeout(() => {
    try {
      location.replace(target);
    } catch {}
  }, 120);

  setTimeout(() => {
    if (hint) {
      hint.textContent = w.hint(port);
      hint.hidden = false;
    }
  }, 4500);
})();
