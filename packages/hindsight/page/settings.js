const find = id => document.getElementById(id);
let current = {};
let service = "";
let connecting = false;
let restricted = false;
window.addEventListener?.("securitypolicyviolation", event => {
  if (event.effectiveDirective === "connect-src") restricted = true;
});
async function launch() {
  if (connecting) return;
  const port = current.port ?? 3482;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    find("status").textContent = "已保存的工作台端口无效，请更换端口。";
    find("recovery").open = true;
    return;
  }
  connecting = true;
  find("save-port").disabled = find("open").disabled = true;
  const base = (service || "http://127.0.0.1:" + port).replace(/\/+$/, "");
  find("status").textContent = "正在等待本地工作台 " + base + " …";
  try {
    for (let attempt = 0; attempt < 36; attempt++) {
      try {
        const response = await fetch(base + "/ready", {
          credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(800)
        });
        if (response.status === 204 && response.headers.get("x-hindsight-workbench") === "ready") {
          location.assign(base + "/workbench");
          return;
        }
      } catch { /* Magpie restarts the plugin host after a settings change. */ }
      await new Promise(resolve => setTimeout(resolve, attempt < 5 ? 400 : 1000));
      // Some Magpie launchers have connect-src 'none'. Navigation to the
      // declared service still works there. Let plugin handoff settle first.
      if (restricted && attempt >= 4) {
        location.assign(base + "/workbench");
        return;
      }
    }
    find("status").textContent = "工作台 " + base + " 未就绪。请重试，或更换工作台端口。此处不需要填写 API 或 Web 端口。";
    find("recovery").open = true;
    find("direct").hidden = false;
    find("open").textContent = "重试连接";
  } finally {
    connecting = false;
    find("save-port").disabled = find("open").disabled = false;
  }
}

find("open").addEventListener("click", launch);
find("direct").addEventListener("click", () => {
  const port = current.port ?? 3482;
  if (Number.isInteger(port) && port >= 1024 && port <= 65535)
    location.assign((service || "http://127.0.0.1:" + port).replace(/\/+$/, "") + "/workbench");
});
find("save-port").addEventListener("click", async () => {
  const port = find("port").valueAsNumber;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    find("status").textContent = "请输入 1024–65535 之间的整数。";
    return;
  }
  find("save-port").disabled = find("open").disabled = true;
  try {
    current = await magpie.options.get() || {};
    const next = { ...current, port };
    if (current.api_key) {
      find("legacy-auth").hidden = false;
      if (!find("migrate-auth").checked) {
        find("status").textContent = "旧密钥不会写回。请先迁移密钥再保存端口。";
        return;
      }
      next.api_key_env = "MAGPIE_HINDSIGHT_API_KEY";
    }
    delete next.api_key;
    try { await magpie.options.set(next); }
    catch {
      // The bridge can disappear while the plugin is being restarted.
      const actual = await magpie.options.get().catch(() => null);
      if (!actual || actual.port !== port || actual.api_key || actual.api_key_env !== next.api_key_env) {
        find("status").textContent = actual ? "端口更改未生效，请检查当前配置。" :
          "暂时无法确认保存结果，请重新打开插件核对端口。";
        return;
      }
    }
    current = next;
    find("legacy-auth").hidden = true;
    find("migrate-auth").checked = false;
    // A Magpie proxy has its own origin and forwards to the new plugin port.
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/*$/i.test(service)) {
      const direct = new URL(service);
      direct.port = port;
      service = direct.origin;
    }
    find("status").textContent = "端口已保存。";
    await launch();
  } catch {
    find("status").textContent = "保存端口失败，请从 Magpie 重新打开插件。";
  } finally {
    find("save-port").disabled = find("open").disabled = false;
  }
});

window.magpie?.ready.then(async () => {
  service = magpie.service;
  current = await magpie.options.get() || {};
  find("legacy-auth").hidden = !current.api_key;
  find("port").value = current.port ?? 3482;
  find("save-port").disabled = false;
  find("open").disabled = false;
  find("status").textContent = "配置已读取。";
  const returning = globalThis.performance?.getEntriesByType("navigation")[0]?.type === "back_forward";
  if (!returning && !new URLSearchParams(location.search).has("recovery")) launch();
}).catch(() => { find("status").textContent = "无法读取插件配置，请从 Magpie 重新打开。"; });
