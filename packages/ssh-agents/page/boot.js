(() => {
  const messages = {
    en: {
      title: "SSH Agents",
      connecting: "Connecting to SSH Agents…",
      remote: "Open this page from Magpie on the computer running the plugin (or use Magpie web there).",
      invalidPort: "Invalid SSH Agents service port.",
      failed: "Could not connect",
      fallback: "If the page does not open, copy this address into a browser on this computer:",
    },
    zhHans: {
      title: "SSH 远端 Agent",
      connecting: "正在连接 SSH 远端 Agent…",
      remote: "请在运行插件的电脑上通过 Magpie 打开此页面。",
      invalidPort: "SSH Agents 服务端口无效。",
      failed: "连接失败",
      fallback: "如果页面没有打开，请把下面的地址复制到本机浏览器：",
    },
    zhHant: {
      title: "SSH 遠端 Agent",
      connecting: "正在連線到 SSH 遠端 Agent…",
      remote: "請在執行外掛的電腦上透過 Magpie 開啟此頁面。",
      invalidPort: "SSH Agents 服務連接埠無效。",
      failed: "連線失敗",
      fallback: "如果頁面沒有開啟，請將下列位址複製到本機瀏覽器：",
    },
  };
  let text = messages.en;
  const status = document.getElementById("status");
  function followLanguage(theme) {
    const language = String(theme?.lang || "en")
      .toLowerCase()
      .replaceAll("_", "-");
    const parts = language.split("-");
    let key = "en";
    if (parts[0] === "zh") {
      const traditional = parts.includes("hant") || (!parts.includes("hans") && parts.some((p) => ["tw", "hk", "mo"].includes(p)));
      key = traditional ? "zhHant" : "zhHans";
    }
    text = messages[key] || messages.en;
    document.documentElement.lang = key === "zhHans" ? "zh-CN" : key === "zhHant" ? "zh-TW" : "en";
    document.title = text.title;
    document.getElementById("title").textContent = text.title;
    status.textContent = text.connecting;
  }
  return (async () => {
    const theme = await window.magpie?.ready;
    followLanguage(theme);
    window.magpie?.onTheme?.(followLanguage);
    const config = (await window.magpie?.options?.get?.()) || {};
    const port = Number(config.port ?? 3489);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(text.invalidPort);
    let service = window.magpie?.service;
    let localFallback = "";
    if (!service) {
      const host = String(location.hostname || "")
        .toLowerCase()
        .replace(/^\[|\]$/g, "");
      const local =
        !host || host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host);
      if (!local) {
        status.textContent = text.remote;
        return;
      }
      service = `http://127.0.0.1:${port}/`;
      localFallback = service;
    }
    const url = new URL(service, location.href);
    url.searchParams.set("uiOrigin", url.origin);
    if (theme) {
      url.searchParams.set("theme", theme.dark ? "dark" : "light");
      if (theme.lang) url.searchParams.set("lang", theme.lang);
    }
    if (localFallback) {
      setTimeout(() => {
        status.textContent = text.fallback;
        const field = document.getElementById("service-url");
        field.value = localFallback;
        field.onclick = () => field.select();
        document.getElementById("fallback").hidden = false;
      }, 4000);
    }
    location.replace(url.href);
  })().catch((error) => {
    status.textContent = `${text.failed}: ${String(error?.message || error)}`;
  });
})();
