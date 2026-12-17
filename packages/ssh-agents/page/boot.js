(() => {
  const messages = {
    en: {
      title: "SSH Agents",
      connecting: "Connecting to SSH Agents…",
      remote: "Open this page from Magpie on the computer running the plugin (or use Magpie web there).",
      initializing: "Initializing SSH Agents…",
      needKey: "Could not initialize SSH Agents. Reopen this page; if it still fails, set gatewayKey in Plugins → SSH Agents → Options.",
      invalidPort: "Invalid SSH Agents service port.",
      failed: "Could not connect",
      fallback: "If the page does not open, copy this address into a browser on this computer:",
    },
    zhHans: {
      title: "SSH 远端 Agent",
      connecting: "正在连接 SSH 远端 Agent…",
      remote: "请在运行插件的电脑上通过 Magpie 打开此页面。",
      initializing: "正在初始化 SSH Agents…",
      needKey: "无法初始化 SSH Agents；请重新打开此页面，若仍失败，可在 Plugins → SSH Agents → Options 中手动设置 gatewayKey。",
      invalidPort: "SSH Agents 服务端口无效。",
      failed: "连接失败",
      fallback: "如果页面没有打开，请把下面的地址复制到本机浏览器：",
    },
    zhHant: {
      title: "SSH 遠端 Agent",
      connecting: "正在連線到 SSH 遠端 Agent…",
      remote: "請在執行外掛的電腦上透過 Magpie 開啟此頁面。",
      initializing: "正在初始化 SSH Agents…",
      needKey: "無法初始化 SSH Agents；請重新開啟此頁面，若仍失敗，可在 Plugins → SSH Agents → Options 中手動設定 gatewayKey。",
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

  // SHA-256 in the page, so the UI capability does not depend on Web Crypto
  // (magpie web may be opened over plain http on a LAN, where crypto.subtle
  // is unavailable). The host service computes the same value from the
  // gatewayKey option.
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  function sha256Hex(value) {
    const data = new TextEncoder().encode(String(value));
    const bitLength = data.length * 8;
    const length = (((data.length + 9) + 63) >> 6) << 6;
    const bytes = new Uint8Array(length);
    bytes.set(data);
    bytes[data.length] = 0x80;
    const view = new DataView(bytes.buffer);
    view.setUint32(length - 8, Math.floor(bitLength / 0x100000000), false);
    view.setUint32(length - 4, bitLength >>> 0, false);
    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let offset = 0; offset < length; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
  }

  function randomHex(bytes) {
    const out = new Uint8Array(bytes);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(out);
    else for (let i = 0; i < bytes; i++) out[i] = Math.floor(Math.random() * 256);
    return [...out].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  return (async () => {
    const theme = await window.magpie?.ready;
    followLanguage(theme);
    window.magpie?.onTheme?.(followLanguage);
    const config = (await window.magpie?.options?.get?.()) || {};
    let capability = String(config.pageKey || config.gatewayKey || "").trim();
    if (!capability) {
      if (!window.magpie?.options?.set) {
        status.textContent = text.needKey;
        return;
      }
      status.textContent = text.initializing;
      const pageKey = randomHex(24);
      try {
        await window.magpie.options.set({ ...config, pageKey });
      } catch (error) {
        status.textContent = `${text.failed}: ${String(error?.message || error)}`;
        return;
      }
      // Saving options restarts the plugin host. Reload this Magpie-hosted
      // page so Magpie starts the restarted host with the new options; the
      // next run finds pageKey and goes on to the setup page.
      location.reload();
      return;
    }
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
    const serviceUrl = new URL(service, location.href);
    const base = serviceUrl.href.endsWith("/") ? serviceUrl.href : serviceUrl.href + "/";
    const url = new URL("setup", base);
    url.searchParams.set("t", sha256Hex(`ssh-agents-page:${capability}`));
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
