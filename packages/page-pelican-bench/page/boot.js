// The native Magpie page has connect-src 'none'. Do not probe with fetch:
// navigation to the declared service is the supported transport.
(async () => {
  const message = document.getElementById("boot-message");
  const detail = document.getElementById("boot-detail");
  const retry = document.getElementById("boot-retry");
  retry.addEventListener("click", () => location.reload());
  function failure(text, extra = "") {
    message.textContent = text;
    detail.textContent = extra;
    retry.hidden = false;
  }
  let theme = "";
  let service = "";
  let port = 3490;
  try {
    const ready = await window.magpie?.ready;
    if (typeof ready?.dark === "boolean") theme = ready.dark ? "dark" : "light";
  } catch { /* Retain the system theme if the native bridge cannot provide one. */ }
  try {
    const value = window.magpie?.service;
    if (typeof value === "string" && /^https?:\/\//i.test(value)) service = value;
  } catch { /* Older Magpie builds may not expose a forwarded service URL. */ }
  try {
    const options = await window.magpie?.options?.get?.();
    const candidate = Number(options?.port);
    if (Number.isInteger(candidate) && candidate >= 1 && candidate <= 65535) port = candidate;
  } catch { /* Keep the same default port as the plugin host. */ }
  let target;
  if (service) {
    target = new URL(service);
    // Relative assets/API must stay under Magpie's remote service prefix.
    if (!target.pathname.endsWith("/")) target.pathname += "/";
  } else {
    const host = String(location.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
    const local = host === "" || host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host);
    if (!local) {
      failure("当前远程 Magpie 没有提供插件服务转发，无法打开此页面。", "为避免错误连接到浏览器所在电脑，本插件不会回退到本机地址。请使用支持 page.service 的 Magpie 版本或本机桌面版。");
      return;
    }
    target = new URL(`http://127.0.0.1:${port}/`);
  }
  if (theme) target.searchParams.set("theme", theme);
  const timer = setTimeout(() => failure("插件服务未能打开，请确认插件宿主正在运行。", "可以重新打开页面；本操作只连接插件界面，不会自动调用模型。"), 6000);
  window.addEventListener("pagehide", () => clearTimeout(timer), { once: true });
  location.replace(target.href);
})().catch(() => {
  document.getElementById("boot-message").textContent = "无法读取 Magpie 插件环境，请重新打开页面。";
  document.getElementById("boot-retry").hidden = false;
});
