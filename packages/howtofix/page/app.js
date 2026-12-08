// HowToFix 用量总览页。
// 说明：Magpie 页面只能读 usage:summary / providers:list，读不到账号级余额；
// 因此这里只做“总体用量”概览，账号级额度展示在 Magpie 原生 Providers 账号卡。
(() => {
  const root = document.getElementById("root");
  const esc = (s) =>
    String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c]));

  async function main() {
    if (!window.magpie) {
      root.textContent = "未检测到 magpie 页面桥接（bridge.js）。";
      return;
    }
    try {
      if (typeof magpie.ready === "function") await magpie.ready();

      const [sum, provs] = await Promise.all([
        magpie.read("usage:summary", { period: "today" }).catch((e) => ({ error: String(e) })),
        magpie.read("providers:list", {}).catch((e) => ({ error: String(e) })),
      ]);

      const cards = [];
      const s = sum || {};
      if (s.error) {
        cards.push(`<div class="card err">用量读取失败：${esc(s.error)}</div>`);
      } else {
        cards.push(`
          <div class="card">
            <div class="title">今日用量</div>
            <div class="metric"><b>${esc(s.calls ?? 0)}</b><span>调用</span></div>
            <div class="row">错误 ${esc(s.errors ?? 0)} · Token ${esc(s.tokens ?? 0)}</div>
            <div class="row">花费 ${esc(s.cost ?? "-")}</div>
          </div>`);
      }

      const list = Array.isArray(provs) ? provs : Array.isArray(provs?.providers) ? provs.providers : [];
      const hf = list.filter((p) => (p?.id || p?.name || "").toLowerCase().includes("howtofix"));
      if (hf.length) {
        cards.push(`
          <div class="card">
            <div class="title">HowToFix 供应商</div>
            <div class="row">${hf.map((p) => esc(p.name || p.id)).join("、")}</div>
            <div class="row hint">账号卡与额度见 Providers 页</div>
          </div>`);
      }

      root.innerHTML = cards.join("");
    } catch (e) {
      root.textContent = "读取失败：" + e;
    }
  }

  main();
})();
