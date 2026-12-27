const find = id => document.getElementById(id);
let current = {};
let service = "";
let connecting = false;
let restricted = false;
let directUrl = "";
let configured = false;
let initializing = false;
window.addEventListener?.("securitypolicyviolation", event => {
  if (event.effectiveDirective === "connect-src") restricted = true;
});
async function launch() {
  if (!configured) return initialize();
  if (connecting) return;
  directUrl = "";
  restricted = false;
  find("direct").hidden = true;
  const port = current.port ?? 3482;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    find("status").textContent = "已保存的工作台端口无效，请更换端口。";
    find("recovery").open = true;
    return;
  }
  connecting = true;
  find("save-port").disabled = find("open").disabled = true;
  const base = (service || "http://127.0.0.1:" + port).replace(/\/+$/, "");
  find("status").textContent = "正在等待工作台启动，重载插件可能需要几十秒…";
  let wrongService = false;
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
        // A generic 204 or an HTML success page can belong to another app.
        if (response.ok) { wrongService = true; break; }
      } catch { /* Magpie restarts the plugin host after a settings change. */ }
      await new Promise(resolve => setTimeout(resolve, attempt < 5 ? 400 : 1000));
      if (restricted) break;
    }
    if (restricted && service && !wrongService) {
      directUrl = base + "/workbench";
      find("status").textContent = "Magpie 限制了连接检查。请等插件重载完成，再手动打开工作台。";
      find("direct").hidden = false;
    } else {
      find("status").textContent = wrongService
        ? "当前地址返回了其他服务的响应。请检查工作台端口是否被占用。"
        : "暂时连不上工作台。请重试或检查工作台端口。这里不需要填写 API 或 Web 端口。";
      find("recovery").open = true;
    }
    find("open").textContent = "重试连接";
  } finally {
    connecting = false;
    find("save-port").disabled = find("open").disabled = false;
  }
}

find("open").addEventListener("click", launch);
find("direct").addEventListener("click", () => {
  if (directUrl && !connecting && !find("direct").hidden) location.assign(directUrl);
});
find("save-port").addEventListener("click", async () => {
  if (!configured || connecting || find("save-port").disabled) return;
  directUrl = "";
  find("direct").hidden = true;
  const port = find("port").valueAsNumber;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    find("status").textContent = "请输入 1024–65535 之间的整数。";
    return;
  }
  find("save-port").disabled = find("open").disabled = true;
  try {
    current = await window.magpie.options.get() || {};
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
    try { await window.magpie.options.set(next); }
    catch {
      // The bridge can disappear while the plugin is being restarted.
      const actual = await window.magpie.options.get().catch(() => null);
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

async function initialize() {
  if (initializing) return;
  initializing = true;
  const bridge = window.magpie;
  find("open").disabled = true;
  find("save-port").disabled = true;
  find("status").textContent = "正在读取 Magpie 插件配置…";
  let timer;
  try {
    if (!bridge?.ready) throw Error("bridge");
    const read = Promise.resolve(bridge.ready).then(() => bridge.options.get());
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("timeout")), 12000);
    });
    current = await Promise.race([read, timeout]) || {};
    service = typeof bridge.service === "string" ? bridge.service : "";
    configured = true;
    find("legacy-auth").hidden = !current.api_key;
    find("port").value = current.port ?? 3482;
    find("save-port").disabled = false;
    find("open").textContent = "打开工作台";
    find("status").textContent = "配置已读取。";
  } catch {
    find("open").textContent = "重新读取配置";
    find("status").textContent = bridge?.ready ? "暂时无法读取配置。请重试，或从 Magpie 重新打开插件。"
      : "未连接到 Magpie。请从 Magpie 的插件页面打开，或重试连接。";
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    initializing = false;
    find("open").disabled = false;
  }
  const returning = globalThis.performance?.getEntriesByType("navigation")[0]?.type === "back_forward";
  if (configured && !returning && !new URLSearchParams(location.search).has("recovery")) await launch();
}

void initialize();
