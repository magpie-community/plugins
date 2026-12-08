// HowToFix aggregate usage page. Text follows the window language (zh/en).
(() => {
  const root = document.getElementById("root");
  const esc = (s) =>
    String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c]));

  const TEXT = {
    zh: {
      hint: "额度每 10 分钟刷新 · 多账号卡片见 Providers",
      loading: "加载中…",
      bridge: "未检测到 magpie 页面桥接（bridge.js）。",
      today: "今日用量",
      calls: "调用",
      errors: "错误",
      tokens: "Token",
      cost: "花费",
      readFail: "用量读取失败：",
      provider: "HowToFix 供应商",
      see: "账号卡与额度见 Providers 页",
      join: "、",
      failed: "读取失败：",
    },
    en: {
      hint: "Usage refreshes every 10 min · per-account cards are on Providers",
      loading: "Loading…",
      bridge: "magpie page bridge (bridge.js) not found.",
      today: "Today",
      calls: "calls",
      errors: "errors",
      tokens: "tokens",
      cost: "cost",
      readFail: "Usage read failed: ",
      provider: "HowToFix provider",
      see: "See Providers for account cards and credit",
      join: ", ",
      failed: "Read failed: ",
    },
  };
  const langOf = () => {
    try {
      const l = String(document.documentElement.lang || navigator.language || "en").toLowerCase();
      return l.startsWith("zh") ? "zh" : "en";
    } catch {
      return "en";
    }
  };
  const T = () => TEXT[langOf()] || TEXT.en;

  async function main() {
    root.textContent = T().loading;
    if (!window.magpie) {
      root.textContent = T().bridge;
      return;
    }
    try {
      if (typeof magpie.ready === "function") await magpie.ready();
      const hint = document.getElementById("hint");
      if (hint) hint.textContent = T().hint;

      const [sum, provs] = await Promise.all([
        magpie.read("usage:summary", { period: "today" }).catch((e) => ({ error: String(e) })),
        magpie.read("providers:list", {}).catch((e) => ({ error: String(e) })),
      ]);
      const t = T();
      const cards = [];
      const s = sum || {};
      if (s.error) {
        cards.push(`<div class="card err">${esc(t.readFail)}${esc(s.error)}</div>`);
      } else {
        cards.push(`
          <div class="card">
            <div class="title">${esc(t.today)}</div>
            <div class="metric"><b>${esc(s.calls ?? 0)}</b><span>${esc(t.calls)}</span></div>
            <div class="row">${esc(t.errors)} ${esc(s.errors ?? 0)} · ${esc(t.tokens)} ${esc(s.tokens ?? 0)}</div>
            <div class="row">${esc(t.cost)} ${esc(s.cost ?? "-")}</div>
          </div>`);
      }

      const list = Array.isArray(provs) ? provs : Array.isArray(provs?.providers) ? provs.providers : [];
      const hf = list.filter((p) => (p?.id || p?.name || "").toLowerCase().includes("howtofix"));
      if (hf.length) {
        cards.push(`
          <div class="card">
            <div class="title">${esc(t.provider)}</div>
            <div class="row">${hf.map((p) => esc(p.name || p.id)).join(t.join)}</div>
            <div class="row hint">${esc(t.see)}</div>
          </div>`);
      }

      root.innerHTML = cards.join("");
    } catch (e) {
      root.textContent = T().failed + e;
    }
  }

  main();
})();
