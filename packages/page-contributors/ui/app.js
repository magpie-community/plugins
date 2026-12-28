"use strict";

// Synchronously apply Magpie window theme, language, wallpaper state and
// design tokens from query params BEFORE contributors-replay.js and wall.js
// run, and listen for live postMessage updates from the Magpie host window.
(function initContributorsWall() {
  const root = document.documentElement;
  let params = null;
  try { params = new URLSearchParams(location.search); } catch { params = null; }

  const COPY = {
    zh: {
      title: "贡献墙",
      sub: "反馈、建议和代码进入 magpie 与社区插件的每一个人，按版本生长成一只喜鹊。",
      site: "官网",
      cards: "贡献卡组",
      sort: "排序",
      sorts: { count: "贡献数量", time: "贡献时间", name: "A~Z" },
      refresh: "刷新",
      refreshing: "刷新中…",
      search: "按名字搜索贡献者…",
      thName: "贡献者",
      thChanges: "版本与改动",
      loading: "正在加载贡献墙…",
      one: "1 位贡献者",
      many: "{n} 位贡献者",
      cardsLang: "zh",
    },
    "zh-TW": {
      title: "貢獻牆",
      sub: "回饋、建議與程式碼進入 magpie 與社群外掛的每一個人，按版本長成一隻喜鵲。",
      site: "官網",
      cards: "貢獻卡組",
      sort: "排序",
      sorts: { count: "貢獻數量", time: "貢獻時間", name: "A~Z" },
      refresh: "重新整理",
      refreshing: "重新整理中…",
      search: "依名字搜尋貢獻者…",
      thName: "貢獻者",
      thChanges: "版本與改動",
      loading: "正在載入貢獻牆…",
      one: "1 位貢獻者",
      many: "{n} 位貢獻者",
      cardsLang: "zh",
    },
    ja: {
      title: "コントリビューター",
      sub: "フィードバックや提案、コードで magpie を形づくったすべての人。",
      site: "公式サイト",
      cards: "カード一覧",
      sort: "並べ替え",
      sorts: { count: "貢献の多い順", time: "新しい順", name: "A–Z" },
      refresh: "更新",
      refreshing: "更新中…",
      search: "名前で検索…",
      thName: "名前",
      thChanges: "リリースと変更",
      loading: "読み込み中…",
      one: "1 人",
      many: "{n} 人",
      cardsLang: "ja",
    },
    en: {
      title: "Contributors wall",
      sub: "Everyone whose feedback, ideas, or code went into magpie and its community plugins, release by release.",
      site: "Website",
      cards: "Browse cards",
      sort: "Sort",
      sorts: { count: "Most contributions", time: "Newest first", name: "A–Z" },
      refresh: "Refresh",
      refreshing: "Refreshing…",
      search: "Find a contributor…",
      thName: "Contributor",
      thChanges: "Releases & changes",
      loading: "Loading contributors wall…",
      one: "1 contributor",
      many: "{n} contributors",
      cardsLang: "en",
    },
  };

  function pickCopy(lang) {
    const l = String(lang || "").trim();
    if (COPY[l]) return { key: l, c: COPY[l] };
    if (/^zh[-_]?(tw|hk|mo)/i.test(l)) return { key: "zh-TW", c: COPY["zh-TW"] };
    if (/^zh/i.test(l)) return { key: "zh", c: COPY.zh };
    if (/^ja/i.test(l)) return { key: "ja", c: COPY.ja };
    return { key: "en", c: COPY.en };
  }

  function applyTokens(tokens) {
    if (!tokens || typeof tokens !== "object") return;
    for (const [key, value] of Object.entries(tokens)) {
      if (typeof value !== "string" || !value.trim()) continue;
      const name = String(key).replace(/^--/, "").trim();
      if (!/^[A-Za-z0-9-]+$/.test(name)) continue;
      try { root.style.setProperty("--" + name, value.trim()); } catch { /* ignore */ }
    }
  }

  const theme = String((params && params.get("theme")) || "").trim().toLowerCase();
  if (theme === "dark" || theme === "light") root.dataset.theme = theme;
  if (params && params.get("wall") === "1") root.setAttribute("data-magpie-wall", "");
  if (/Linux/.test(navigator.userAgent) && !/Chrom|Gecko\/\d/.test(navigator.userAgent)) root.setAttribute("data-no-frost", "");

  const rawLang = (params && params.get("lang")) || navigator.language || "zh";
  const picked = pickCopy(rawLang);
  root.lang = picked.key === "zh" ? "zh-CN" : picked.key;

  const rawTokens = (params && params.get("tokens")) || "";
  if (rawTokens) {
    try { applyTokens(JSON.parse(decodeURIComponent(escape(atob(rawTokens))))); } catch { /* ignore */ }
  }

  function paintCopy(langStr) {
    const { key, c } = pickCopy(langStr);
    root.lang = key === "zh" ? "zh-CN" : key;
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set("pageTitle", c.title);
    set("pageSub", c.sub);
    set("siteLink", c.site);
    set("cardsLink", c.cards);
    set("refreshLabel", c.refresh);
    set("thName", c.thName);
    set("thChanges", c.thChanges);
    set("loadingText", c.loading);
    const cardsLink = document.getElementById("cardsLink");
    if (cardsLink) cardsLink.href = `https://usemagpie.ai/cards?lang=${c.cardsLang}`;
    const siteLink = document.getElementById("siteLink");
    if (siteLink) siteLink.href = `https://usemagpie.ai/docs/${c.cardsLang === "en" ? "" : c.cardsLang + "/"}contributors`;
    const find = document.getElementById("wallFind");
    if (find) { find.dataset.one = c.one; find.dataset.many = c.many; }
    const search = document.getElementById("wallSearch");
    if (search) { search.placeholder = c.search; search.setAttribute("aria-label", c.search); }
    const wrap = document.getElementById("wallWrap");
    if (wrap) {
      wrap.dataset.lang = key.slice(0, 2);
      const ths = wrap.querySelectorAll(".cw-head thead th");
      if (ths[0]) (ths[0].querySelector(".cw-th-t") || ths[0]).textContent = c.thName;
      if (ths[1]) ths[1].textContent = c.thChanges;
    }
    // wall.js's sort button and its menu read their words here
    window.__magpieWallCopy = c;
    if (window.__magpieWallSortPaint) window.__magpieWallSortPaint();
  }

  let bodyBound = false;
  function initBody() {
    if (bodyBound) return;
    bodyBound = true;
    paintCopy(rawLang);
    // Open the Contributor Cards deck inside the plugin iframe so it works
    // inside Magpie's sandbox="allow-scripts" frame (chen 2026-12-21-B11),
    // while keeping href="https://usemagpie.ai/cards?..." for right-click copy.
    const cardsLink = document.getElementById("cardsLink");
    if (cardsLink) {
      cardsLink.addEventListener("click", (ev) => {
        if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        ev.preventDefault();
        location.assign(new URL("cards/" + (location.search || ""), location.href).href);
      });
    }
    // External links (<a target="_blank">) are blocked inside Magpie's
    // sandbox="allow-scripts" iframe (chen 2026-12-21-B17). Forward plain
    // left-clicks on http(s) links to Magpie's url.open bridge when framed;
    // standalone tabs keep native navigation.
    let openSeq = 0;
    document.addEventListener("click", (ev) => {
      if (window.parent === window) return;
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const a = ev.target && ev.target.closest && ev.target.closest("a[href]");
      if (!a || String(a.target || "").toLowerCase() !== "_blank") return;
      const raw = (a.getAttribute("href") || "").trim();
      if (!/^https?:\/\//i.test(raw)) return;
      ev.preventDefault();
      try {
        window.parent.postMessage({ magpie: 1, id: "open-" + (++openSeq), method: "url.open", params: { url: a.href } }, "*");
      } catch { /* standalone */ }
    });
    const btn = document.getElementById("refreshBtn");
    const lbl = document.getElementById("refreshLabel");
    if (btn) {
      btn.addEventListener("click", async () => {
        if (btn.disabled) return;
        const { c } = pickCopy(root.lang);
        btn.disabled = true;
        btn.classList.add("busy");
        if (lbl) lbl.textContent = c.refreshing;
        try {
          const res = await fetch("api/refresh", { method: "POST" });
          if (res.ok) location.reload();
        } catch { /* ignore */ } finally {
          btn.disabled = false;
          btn.classList.remove("busy");
          if (lbl) lbl.textContent = c.refresh;
        }
      });
    }
  }

  window.__magpieContribInitBody = initBody;
  document.addEventListener("DOMContentLoaded", initBody);

  window.addEventListener("message", (ev) => {
    if (ev.source !== window.parent) return;
    const m = ev.data;
    if (!m || m.magpie !== 1) return;
    const data = m.event === "theme" ? m.data : (m.id === 0 || m.method === "theme") ? m.result : null;
    if (!data || typeof data !== "object") return;
    if (typeof data.dark === "boolean") root.dataset.theme = data.dark ? "dark" : "light";
    if (typeof data.wall === "boolean") root.toggleAttribute("data-magpie-wall", data.wall);
    if (data.tokens) applyTokens(data.tokens);
    if (typeof data.lang === "string" && data.lang) paintCopy(data.lang);
  });
  try { window.parent.postMessage({ magpie: 1, id: 0, method: "theme" }, "*"); } catch { /* standalone */ }
})();
