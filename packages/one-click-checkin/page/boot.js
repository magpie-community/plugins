(async () => {
  const DEFAULT_PORT = 3485;
  const words = {
    zh: {
      title: "一键签到",
      connecting: "正在连接本地签到服务…",
      stopped: (port) => `本地签到服务没有响应（127.0.0.1:${port}）。`,
      hint: "请确认 Magpie 仍在运行，然后重试。",
      retry: "重试",
    },
    en: {
      title: "One-click check-in",
      connecting: "Connecting to the local check-in service…",
      stopped: (port) => `The local check-in service is not answering (127.0.0.1:${port}).`,
      hint: "Make sure Magpie is still running, then retry.",
      retry: "Retry",
    },
  };

  let lang = "en";
  let theme = "light";
  let tokens = null;
  let port = DEFAULT_PORT;
  let autoStart = false;
  let actionSeen = false;
  let wakeAction = null;
  const actionArrived = new Promise((resolve) => {
    wakeAction = resolve;
  });
  // Starts now, so the time spent asking for the theme and options counts
  // toward the grace a late action gets.
  const actionGrace = new Promise((resolve) => setTimeout(resolve, 700));

  window.magpie?.onAction?.((action) => {
    if (
      action?.id === "checkin-all" ||
      action?.id === "checkin-all-toolbar"
    ) {
      autoStart = true;
      actionSeen = true;
      wakeAction?.();
    }
  });

  function followLanguage(value) {
    lang = String(value || "").toLowerCase().startsWith("zh") ? "zh" : "en";
    const text = words[lang];
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    document.title = text.title;
    const title = document.getElementById("title");
    const said = document.getElementById("said");
    const retry = document.getElementById("retry");
    if (title) title.textContent = text.title;
    if (said) said.textContent = text.connecting;
    if (retry) retry.textContent = text.retry;
  }

  function slimTokens(value) {
    if (!value || typeof value !== "object") return null;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const text = String(item ?? "").trim();
      if (text && text.length <= 160) out[key] = text;
    }
    return Object.keys(out).length ? out : null;
  }

  function encodeTokens(value) {
    try {
      const json = JSON.stringify(value);
      const bytes = new TextEncoder().encode(json);
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    } catch {
      return "";
    }
  }

  try {
    const current = await window.magpie?.ready;
    if (current) {
      theme = current.dark ? "dark" : "light";
      tokens = slimTokens(current.tokens);
      followLanguage(current.lang || navigator.language);
    } else {
      followLanguage(navigator.language);
    }
  } catch {
    followLanguage(navigator.language);
  }

  try {
    const options = await window.magpie?.options?.get?.();
    const value = Number(options?.port);
    if (Number.isInteger(value) && value > 0 && value < 65536) port = value;
  } catch {
    // The declared port is the fallback.
  }

  window.magpie?.onTheme?.((next) => {
    if (!next) return;
    if (typeof next.dark === "boolean") theme = next.dark ? "dark" : "light";
    if (typeof next.lang === "string") followLanguage(next.lang);
  });

  // A row action opens this page and posts its event just after the page
  // says hello. Leave as soon as it arrives; a normal open waits out a
  // short grace period instead of guessing a fixed delay. Should the
  // message still arrive after this page is replaced, bridge.js on the
  // service page takes the same action and starts the run there.
  if (!actionSeen) {
    await Promise.race([actionArrived, actionGrace]);
  }

  const query = new URLSearchParams();
  query.set("theme", theme);
  query.set("lang", lang === "zh" ? "zh-CN" : "en");
  if (autoStart) query.set("autostart", "1");
  if (tokens) {
    const encoded = encodeTokens(tokens);
    if (encoded) query.set("tokens", encoded);
  }

  let service = "";
  try {
    const value = window.magpie?.service;
    if (typeof value === "string" && value) {
      const parsed = new URL(value, location.href);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") service = parsed.href;
    }
  } catch {
    // Desktop windows navigate directly to loopback.
  }

  const target = service || `http://127.0.0.1:${port}/`;
  let url;
  try {
    url = new URL(target, location.href);
    for (const [key, value] of query) url.searchParams.set(key, value);
  } catch {
    followLanguage(lang);
    const said = document.getElementById("said");
    if (said) said.textContent = words[lang].stopped(port);
    document.getElementById("retry")?.removeAttribute("hidden");
    return;
  }

  const timer = setTimeout(() => {
    const said = document.getElementById("said");
    if (!said) return;
    said.textContent = `${words[lang].stopped(port)} ${words[lang].hint}`;
    const retry = document.getElementById("retry");
    if (retry) retry.hidden = false;
  }, 6000);

  document.getElementById("retry")?.addEventListener("click", () => {
    clearTimeout(timer);
    location.reload();
  });

  location.replace(url.href);
})();
