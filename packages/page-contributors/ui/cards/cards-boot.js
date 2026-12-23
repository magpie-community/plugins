"use strict";

// Synchronously localizes the embedded Contributor Cards deck and preserves
// Magpie's query params (theme, lang, wall, tokens) on the Back link before
// deck.js initializes.
(function initCardsBoot() {
  const root = document.documentElement;
  let params = null;
  try { params = new URLSearchParams(location.search); } catch { params = null; }

  const COPY = {
    zh: {
      html: "zh-CN",
      lang: "zh",
      title: "magpie 贡献者卡组",
      back: "返回贡献墙",
      book: "翻阅",
      wheel: "卡夹",
      spread: "铺开",
      sky: "星河",
      find: "找一个人",
      sound: "卡片音效",
      volume: "音量",
      turn: "翻面",
      open: "在贡献墙中查看",
      down: "放回",
      contributor: "贡献者",
      built: "我为 magpie 做的",
      since: "始于",
      releases: "版本",
      more: "还有 {n} 项",
      builds: ["1 个版本", "{n} 个版本"],
      none: "这个页面需要 WebGL，或贡献卡组暂未加载成功。点此返回贡献墙。",
    },
    "zh-TW": {
      html: "zh-TW",
      lang: "zh",
      title: "magpie 貢獻者卡組",
      back: "返回貢獻牆",
      book: "翻閱",
      wheel: "卡夾",
      spread: "鋪開",
      sky: "星河",
      find: "找一個人",
      sound: "卡片音效",
      volume: "音量",
      turn: "翻面",
      open: "在貢獻牆中查看",
      down: "放回",
      contributor: "貢獻者",
      built: "我為 magpie 做的",
      since: "始於",
      releases: "版本",
      more: "還有 {n} 項",
      builds: ["1 個版本", "{n} 個版本"],
      none: "這個頁面需要 WebGL，或貢獻卡組暫未載入成功。點此返回貢獻牆。",
    },
    ja: {
      html: "ja",
      lang: "ja",
      title: "magpie コントリビューターのデッキ",
      back: "コントリビューターに戻る",
      book: "めくる",
      wheel: "ファイル",
      spread: "広げる",
      sky: "星空",
      find: "人を探す",
      sound: "カード効果音",
      volume: "音量",
      turn: "裏返す",
      open: "一覧で見る",
      down: "戻す",
      contributor: "コントリビューター",
      built: "magpie で作ったもの",
      since: "Since",
      releases: "リリース",
      more: "ほか {n} 件",
      builds: ["1 リリース", "{n} リリース"],
      none: "WebGL が無効か、デッキを読み込めませんでした。クリックして一覧へ戻ります。",
    },
    en: {
      html: "en",
      lang: "en",
      title: "magpie's contributor deck",
      back: "Back to wall",
      book: "Leaf",
      wheel: "File",
      spread: "Spread",
      sky: "Sky",
      find: "Find someone",
      sound: "Card sound",
      volume: "Volume",
      turn: "Turn over",
      open: "View in wall",
      down: "Put back",
      contributor: "Contributor",
      built: "What I built for magpie",
      since: "Since",
      releases: "Releases",
      more: "+ {n} more",
      builds: ["1 release", "{n} releases"],
      none: "This page needs WebGL, or the deck could not be loaded. Click here to go back to the Contributors wall.",
    },
  };

  function pickCopy(lang) {
    const l = String(lang || "").trim();
    if (COPY[l]) return COPY[l];
    if (/^zh[-_]?(tw|hk|mo)/i.test(l)) return COPY["zh-TW"];
    if (/^zh/i.test(l)) return COPY.zh;
    if (/^ja/i.test(l)) return COPY.ja;
    return COPY.en;
  }

  const rawLang = (params && params.get("lang")) || navigator.language || "zh";
  const c = pickCopy(rawLang);
  root.lang = c.html;
  if (params && params.get("wall") === "1") root.setAttribute("data-magpie-wall", "");

  function apply() {
    const backHref = "../" + (location.search || "");
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    document.title = c.title;
    set("dkTitle", c.title);
    set("dkBackLabel", c.back);
    set("dkNoneLink", c.none);
    set("dkTurn", c.turn);
    set("dkOpen", c.open);
    set("dkDown", c.down);

    const backEl = document.getElementById("dkBack");
    if (backEl) backEl.setAttribute("href", backHref);
    const noneLink = document.getElementById("dkNoneLink");
    if (noneLink) noneLink.setAttribute("href", backHref);
    const openEl = document.getElementById("dkOpen");
    if (openEl) openEl.setAttribute("href", backHref);

    const modes = document.querySelector(".dk-modes");
    if (modes) {
      modes.setAttribute("aria-label", c.title);
      for (const m of ["book", "wheel", "spread", "sky"]) {
        const b = modes.querySelector(`button[data-m="${m}"]`);
        if (b) b.textContent = c[m];
      }
    }
    const find = document.getElementById("dkFind");
    if (find) {
      find.placeholder = c.find;
      find.setAttribute("aria-label", c.find);
    }
    const snd = document.getElementById("dkSound");
    if (snd) {
      snd.setAttribute("aria-label", c.sound);
      snd.title = c.sound;
    }
    const vol = document.getElementById("dkVolume");
    if (vol) vol.setAttribute("aria-label", c.volume);

    const dataEl = document.getElementById("dk-data");
    if (dataEl) {
      dataEl.textContent = JSON.stringify({
        lang: c.lang,
        contributor: c.contributor,
        built: c.built,
        since: c.since,
        releases: c.releases,
        more: c.more,
        builds: c.builds,
        none: c.none,
        deckUrl: "../contributors/deck.json",
        birdUrl: "../magpie-small.svg",
        cardPrefix: backHref + "#",
        prefsUrl: "../api/prefs",
      });
    }
  }

  window.__magpieCardsInit = apply;
})();
