// The contributors page's virtualized table, finder and row links.
// credits.mjs renderWallHead puts the finder (hidden) and the first 30 rows
// in the page's HTML; this shows the finder, fetches /contributors/wall.json
// and upgrades .cw-wrap into an O(1)-DOM windowed table (~25 visible rows
// mounted at a time instead of ~82,000 DOM nodes) with Fenwick-tree variable
// row heights, zero-jump upward scroll anchoring, <2ms filtering and lazy
// <details> expansion via /contributors/c/<id>.json.
//
// When the page carries the full static table (?all=1, or without wall.json),
// the same finder and hash rules run against the static rows.
//
// A link to a row (#lijiho96940561) lands on it; one written in another
// case or to an X/Discord account of a row filed under its GitHub login is
// sent to that row's own id.
(function () {
  function norm(s) {
    return String(s == null ? "" : s).normalize("NFKC").trim().replace(/^@+/, "").trim().toLowerCase();
  }
  // keys are what a row is found by, normalised; q as typed
  function matches(keys, q) {
    q = norm(q);
    if (!q) return true;
    for (const k of keys) if (k.includes(q)) return true;
    return false;
  }
  function rowKeys(name, also) {
    return [norm(name)].concat(String(also || "").split(/\s+/).filter(Boolean).map(norm));
  }
  if (typeof module === "object" && module.exports) module.exports = { norm, matches, rowKeys };
  if (typeof document === "undefined") return;

  const box = document.querySelector(".cw-find");
  const wrap = document.querySelector(".cw-wrap");
  if (!box || !wrap) return;
  const input = box.querySelector("input");
  const count = box.querySelector(".cw-n");

  const LANG = (wrap.dataset.lang || document.documentElement.lang || "en").slice(0, 2);
  const CARD = { zh: "贡献卡", ja: "カード" }[LANG] || "Card";
  const BIRD = { zh: "鸟里的位置", ja: "鳥の中の位置" }[LANG] || "In the bird";
  const LOAD_FAIL = { zh: "加载贡献墙失败，请检查网络连接后重试。", ja: "コントリビューター一覧を読み込めませんでした。" }[LANG] || "Failed to load Contributors Wall.";
  const RETRY_LBL = { zh: "重试", ja: "再試行" }[LANG] || "Retry";
  const LOADING_MORE = { zh: "正在加载更多…", ja: "読み込み中…" }[LANG] || "Loading…";
  const MORE_TPL = wrap.dataset.more || ({ zh: "还有 {n} 项", ja: "ほか {n} 件" }[LANG] || "{n} more");
  const COUNT_ONE = wrap.dataset.c1 || ({ zh: "1 项改动", ja: "1 件の変更" }[LANG] || "1 change");
  const COUNT_MANY = wrap.dataset.cm || ({ zh: "{n} 项改动", ja: "{n} 件の変更" }[LANG] || "{n} changes");
  const NPM_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
  const initial = (name) => (String(name).match(/[\p{L}\p{N}]/u) || ["?"])[0].toUpperCase();
  const scrollPad = () => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 84;

  // Remember broken avatar URLs so scrolling back never re-fetches 404s.
  const badPics = new Set();
  document.addEventListener("error", (e) => {
    const t = e.target;
    if (t instanceof HTMLImageElement && t.classList.contains("cw-av") && t.src) badPics.add(t.src);
  }, true);

  // withBird: a row a search narrowed to or a link landed on, which gets
  // "In the bird" too (a row pointed at gets the card only, so it keeps its height)
  function card(tr, withBird) {
    if (!tr || !tr.id) return;
    const via = tr.querySelector(".cw-via");
    if (via && !tr.dataset.card) {
      tr.dataset.card = "1";
      const a = document.createElement("a");
      a.className = "cw-card";
      a.href = "https://usemagpie.ai/c/" + encodeURIComponent(tr.id);
      a.dataset.cardId = tr.id;
      a.textContent = CARD;
      via.after(a);
    }
    if (withBird) { tr.dataset.bird = "1"; inBird(tr); }
  }
  // "In the bird": the replay beside the list (contributors-replay.js,
  // window.magpieBird) jumps to its end and makes the row's face glow;
  // clicking any contributor row's empty space highlights them in the bird.
  const bird = () => window.magpieBird;
  let onSelectRow = null;
  function inBird(tr) {
    if (tr.querySelector(".cw-bird") || !bird() || !bird().has(tr.id)) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cw-bird";
    b.textContent = BIRD;
    const a = tr.querySelector(".cw-card") || tr.querySelector(".cw-via");
    if (a) { a.after(b); return; }
    // a row with no platform line has no card link either: place flush-left under avatar (B19-3)
    const who = tr.querySelector(".cw-who");
    if (!who) return;
    let meta = who.querySelector(".cw-who-meta");
    if (!meta) {
      meta = document.createElement("div");
      meta.className = "cw-who-meta";
      who.append(meta);
    }
    let mr = meta.querySelector(".cw-meta-row");
    if (!mr) {
      mr = document.createElement("div");
      mr.className = "cw-meta-row";
      meta.append(mr);
    }
    b.classList.add("cw-alone");
    mr.append(b);
  }
  // the replay can be ready after the rows that want it were drawn
  document.addEventListener("magpie:bird", () => wrap.querySelectorAll("tr[data-bird]").forEach((tr) => {
    inBird(tr);
    if (onRowHeightChange) onRowHeightChange(tr);
  }));
  wrap.addEventListener("click", (e) => {
    const cardA = e.target && e.target.closest && e.target.closest("a.cw-card");
    if (cardA && cardA.dataset.cardId && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      location.assign(new URL("cards/" + (location.search || "") + "#" + encodeURIComponent(cardA.dataset.cardId), location.href).href);
      return;
    }
    const tr = rowOf(e);
    if (!tr || !tr.id) return;
    if (e.target.closest(".cw-bird")) {
      if (onSelectRow) onSelectRow(tr.id);
      if (bird()) bird().show(tr.id);
      return;
    }
    if (e.target.closest("a, button, summary, details, input")) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    if (onSelectRow) onSelectRow(tr.id);
    if (bird() && bird().has(tr.id)) bird().show(tr.id);
  });
  const rowOf = (e) => e.target && e.target.closest && e.target.closest(".cw-wrap tbody tr");
  wrap.addEventListener("pointerover", (e) => card(rowOf(e)));
  wrap.addEventListener("focusin", (e) => card(rowOf(e)));

  // Lazy-load collapsed <details> items from inline wall.json / contributors/c/<id>.json on toggle.
  const moreCache = new Map();
  const expanded = new Set();
  let onRowHeightChange = null;
  let getInlineMore = null;

  function buildLineLi(href, codeText, text) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = href; a.target = "_blank"; a.rel = "noopener";
    const code = document.createElement("code");
    code.textContent = codeText;
    a.append(code);
    li.append(a, " " + text);
    return li;
  }

  function populateDetails(details, id, lines, loadingMore) {
    const ns = details.querySelector("noscript");
    if (ns) ns.remove();
    for (const old of details.querySelectorAll("ul, .cw-more-link, .cw-loading-more")) old.remove();
    if (lines && lines.length) {
      const ul = document.createElement("ul");
      const frag = document.createDocumentFragment();
      for (const l of lines) frag.append(buildLineLi(l.href, l.v, l.t));
      ul.append(frag);
      details.append(ul);
    }
    if (loadingMore) {
      const p = document.createElement("p");
      p.className = "cw-loading-more";
      p.textContent = LOADING_MORE;
      details.append(p);
      return;
    }
    if (!lines || !lines.length) {
      const p = document.createElement("p");
      p.className = "cw-more-link";
      const a = document.createElement("a");
      a.className = "cw-card";
      a.href = "https://usemagpie.ai/c/" + encodeURIComponent(id);
      a.dataset.cardId = id;
      a.textContent = CARD + " →";
      p.append(a);
      details.append(p);
    }
    details.dataset.loaded = "1";
  }

  function loadMore(details, tr) {
    const id = tr && tr.id;
    if (!id || details.dataset.loaded || details.dataset.loading) return;
    const cached = moreCache.get(id);
    if (Array.isArray(cached)) {
      populateDetails(details, id, cached, false);
      if (onRowHeightChange) onRowHeightChange(tr);
      return;
    }
    // B19-2 + B19-5: only the latest 2 items are shown by default; remaining items
    // already in wall.json (items[2..]) render synchronously on click without a
    // network round-trip, and contributors with >items.length entries fetch the
    // full c/<id>.json (slicing from index 2 instead of 3).
    const inline = getInlineMore ? getInlineMore(id) : null;
    if (inline && !inline.needsFetch) {
      moreCache.set(id, inline.lines);
      populateDetails(details, id, inline.lines, false);
      if (onRowHeightChange) onRowHeightChange(tr);
      return;
    }
    if (inline && inline.lines.length) {
      populateDetails(details, id, inline.lines, true);
      if (onRowHeightChange) onRowHeightChange(tr);
    } else {
      populateDetails(details, id, null, true);
    }
    details.dataset.loading = "1";
    const req = cached || fetch("contributors/c/" + encodeURIComponent(id) + ".json")
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => (c && Array.isArray(c.lines) ? c.lines.slice(2) : null))
      .catch(() => null);
    moreCache.set(id, req);
    req.then((lines) => {
      const resolved = lines && lines.length ? lines : (inline && inline.lines.length ? inline.lines : null);
      if (lines && lines.length) moreCache.set(id, lines);
      else moreCache.delete(id);
      delete details.dataset.loading;
      if (!details.isConnected) return;
      populateDetails(details, id, resolved, false);
      if (onRowHeightChange) onRowHeightChange(tr);
    });
  }

  wrap.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement)) return;
    const tr = d.closest("tr");
    if (!tr || !tr.id) return;
    if (d.open) {
      expanded.add(tr.id);
      if (d.dataset.more) loadMore(d, tr);
    } else {
      expanded.delete(tr.id);
    }
    if (onRowHeightChange) onRowHeightChange(tr);
  }, true);

  function avatar48(gh, xpic) {
    if (gh) return "https://avatars.githubusercontent.com/" + encodeURIComponent(gh) + "?s=48";
    if (xpic) return "https://pbs.twimg.com/profile_images/" + xpic.split("/").map(encodeURIComponent).join("/");
    return "";
  }

  function markRelease(v, plugins) {
    const m = String(v).match(/^([A-Za-z0-9][\w.-]*)@(\d[\w.+-]*)$/);
    if (!m) return { href: "https://github.com/yetone/magpie-releases/releases/tag/v" + encodeURIComponent(v), text: "v" + v };
    const p = m[1], ver = m[2];
    const npm = plugins && Object.prototype.hasOwnProperty.call(plugins, p) && NPM_NAME.test(plugins[p]) ? plugins[p] : "";
    const href = npm
      ? "https://www.npmjs.com/package/" + npm + "/v/" + encodeURIComponent(ver)
      : "https://github.com/magpie-community/plugins/tree/main/packages/" + encodeURIComponent(p);
    return { href, text: p + " " + ver };
  }

  // --- Virtualized mode (default, backed by /contributors/wall.json) ---
  function startVirtual(data) {
    const rows = data.r || [];
    const N = rows.length;
    if (!N) return false;
    const plugins = data.p || {};
    const vias = data.v || [""];
    const langIdx = LANG === "zh" ? 1 : LANG === "ja" ? 2 : 0;
    const titles = (data.t && (data.t[langIdx] || data.t[0])) || [];

    const idToIdx = new Map();
    const exactKeyToIdx = new Map();
    const keyList = new Array(N);
    const allIndices = new Int32Array(N);
    for (let i = 0; i < N; i++) {
      const r = rows[i];
      const id = r[0];
      allIndices[i] = i;
      idToIdx.set(id, i);
      const ks = rowKeys(r[1], r[8]);
      keyList[i] = ks;
      for (const k of ks) if (k && !exactKeyToIdx.has(k)) exactKeyToIdx.set(k, i);
      if (!exactKeyToIdx.has(id)) exactKeyToIdx.set(id, i);
    }

    // Grab the existing header cells before replacing .cw-wrap's contents
    const origThs = wrap.querySelectorAll("thead th");
    const th0 = origThs[0] ? origThs[0].textContent : "";
    const th1 = origThs[1] ? origThs[1].textContent : "";

    getInlineMore = (id) => {
      const ri = idToIdx.get(id);
      if (ri === undefined) return null;
      const r = rows[ri];
      const n = r[6] || 0;
      const items = r[9] || [];
      const lines = items.slice(2).map((it) => {
        const mk = markRelease(it[0], plugins);
        return { href: mk.href, v: mk.text, t: it[1] };
      });
      return { lines, needsFetch: n > items.length };
    };

    wrap.classList.add("cw-virt");
    wrap.textContent = "";

    // B19-4: separate fixed header bar from the scrollable body so the scrollbar
    // track begins strictly below the column headers, never over them.
    const headWrap = document.createElement("div");
    headWrap.className = "cw-head-wrap";
    const headTable = document.createElement("table");
    headTable.className = "cw cw-head";
    headTable.innerHTML = '<colgroup><col class="cw-c1"><col></colgroup><thead><tr><th></th><th></th></tr></thead>';
    headTable.querySelectorAll("th")[0].textContent = th0;
    headTable.querySelectorAll("th")[1].textContent = th1;
    headWrap.append(headTable);

    const bodyBox = document.createElement("div");
    bodyBox.className = "cw-body";

    const scrollEl = document.createElement("div");
    scrollEl.className = "cw-scroll";

    const stage = document.createElement("div");
    stage.className = "cw-stage";

    const listTable = document.createElement("table");
    listTable.className = "cw cw-list";
    listTable.innerHTML = '<colgroup><col class="cw-c1"><col></colgroup><tbody></tbody>';
    const tbody = listTable.tBodies[0];

    stage.append(listTable);
    scrollEl.append(stage);

    const rail = document.createElement("div");
    rail.className = "cw-rail";
    rail.setAttribute("role", "scrollbar");
    rail.setAttribute("aria-orientation", "vertical");
    rail.hidden = true;
    const thumb = document.createElement("div");
    thumb.className = "cw-thumb";
    rail.append(thumb);

    bodyBox.append(scrollEl, rail);
    wrap.append(headWrap, bodyBox);

    let view = allIndices;
    let M = N;
    let narrow = wrap.clientWidth > 0 && wrap.clientWidth <= 600;
    let curW = scrollEl.clientWidth || wrap.clientWidth || 0;
    let headH = headWrap.offsetHeight || 36;
    const heights = new Float32Array(N); // 0 = unmeasured at curW
    const dirtyRows = new Set();

    // Visual width in approximate ASCII columns (CJK/wide glyphs count ~1.8x)
    const visCols = (s) => {
      let w = 0;
      for (let i = 0; i < s.length; i++) w += s.charCodeAt(i) > 0x2e7f ? 1.8 : 1;
      return w;
    };
    // Calibrated to B19 layout: 2 shown items by default (+ collapsed <details> when n > 2),
    // flush-left title/via under avatar, 10.2em col1, 8px 11px cell padding.
    const estH = (rowIdx) => {
      const r = rows[rowIdx];
      const name = r[1] || "", viaIdx = r[5], n = r[6], ti = r[7], items = r[9] || [];
      const title = ti >= 0 ? (titles[ti] || "") : "";
      const w = curW || (narrow ? 360 : 620);
      const c1Px = narrow ? 110 : 133;
      const nameCols = Math.max(6, (c1Px - 52) / 7.4);
      const metaCols = Math.max(9, (c1Px - 22) / 7.0);
      const nameLines = Math.max(1, Math.ceil((visCols(name) + (n ? String(n).length + 2 : 0)) / nameCols));
      let leftH = Math.max(24, nameLines * 18);
      if (title) leftH += 3 + Math.max(1, Math.ceil(visCols(title) / metaCols)) * 18;
      if (viaIdx > 0) leftH += 18;
      const rightPx = Math.max(140, w - c1Px - 26);
      const rightCols = Math.max(18, rightPx / 7.4);
      let rightH = 0;
      const shown = Math.min(2, items.length);
      for (let j = 0; j < shown; j++) {
        const ver = items[j][0] || "", txt = items[j][1] || "";
        const lines = Math.max(1, Math.ceil((ver.length + 3 + visCols(txt)) / rightCols));
        rightH += lines * 20 + (j ? 4 : 0);
      }
      if (Math.max(n, items.length) > 2) rightH += 22;
      return Math.round(17 + Math.max(leftH, rightH));
    };
    const rowH = (rowIdx) => heights[rowIdx] || estH(rowIdx);

    // Fenwick tree over view[0..M-1]
    let bit = new Float64Array(N + 1);
    let totalH = 0;
    function rebuildBit() {
      if (bit.length < M + 1) bit = new Float64Array(M + 1);
      else bit.fill(0, 0, M + 1);
      totalH = 0;
      for (let i = 1; i <= M; i++) {
        const h = rowH(view[i - 1]);
        totalH += h;
        bit[i] += h;
        const j = i + (i & -i);
        if (j <= M) bit[j] += bit[i];
      }
    }
    function addBit(idx0, delta) {
      totalH += delta;
      for (let i = idx0 + 1; i <= M; i += i & -i) bit[i] += delta;
    }
    function prefixBit(cnt) {
      let s = 0;
      for (let i = Math.min(cnt, M); i > 0; i -= i & -i) s += bit[i];
      return s;
    }
    function findBit(y) {
      if (y <= 0 || M === 0) return 0;
      let idx = 0, acc = 0;
      let step = 1;
      while ((step << 1) <= M) step <<= 1;
      for (; step > 0; step >>= 1) {
        const next = idx + step;
        if (next <= M && acc + bit[next] <= y) {
          idx = next;
          acc += bit[next];
        }
      }
      return idx;
    }

    let targetId = "";
    let mounted = new Map(); // viewPos -> tr
    let curStart = 0, curEnd = 0;
    let mountedTop = 0, mountedBot = 0;
    let stageHPx = -1, listTopPx = -1;
    let lastEl = null;

    const isPaneScroll = () => {
      const ov = getComputedStyle(scrollEl).overflowY;
      return (ov === "auto" || ov === "scroll") && scrollEl.clientHeight > 0 && scrollEl.clientHeight < (window.innerHeight || 800) - 8;
    };

    // Exact-pixel stage sizing: scrollHeight equals stageH regardless of whether
    // currently mounted rows differ from estimates (zero drift during drag).
    function setStage(stageH, topH) {
      const h = Math.max(0, Math.round(stageH));
      const t = Math.max(0, Math.round(topH));
      if (h !== stageHPx) { stageHPx = h; stage.style.height = h + "px"; }
      if (t !== listTopPx) { listTopPx = t; listTable.style.top = t + "px"; }
    }

    function buildTr(rowIdx, isLast, showCard) {
      const r = rows[rowIdx];
      const id = r[0], name = r[1], gh = r[2], x = r[3], xpic = r[4], viaIdx = r[5], n = r[6], ti = r[7], keys = r[8], items = r[9] || [];
      const tr = document.createElement("tr");
      tr.id = id;
      if (keys) tr.dataset.k = keys;
      if (isLast) tr.classList.add("cw-last");
      if (id === targetId) tr.classList.add("cw-target");

      const td0 = document.createElement("td");
      const who = document.createElement("div");
      who.className = "cw-who";
      const topRow = document.createElement("div");
      topRow.className = "cw-who-top";
      const src = avatar48(gh, xpic);
      let pic;
      if (src && !badPics.has(src)) {
        pic = document.createElement("img");
        pic.className = "cw-av";
        pic.src = src;
        pic.alt = "";
        pic.width = 24;
        pic.height = 24;
        pic.loading = "lazy";
        pic.decoding = "async";
        pic.referrerPolicy = "no-referrer";
        pic.dataset.i = initial(name);
      } else {
        pic = document.createElement("span");
        pic.className = "cw-av";
        pic.setAttribute("aria-hidden", "true");
        pic.textContent = initial(name);
      }

      const nameBox = document.createElement("div");
      nameBox.className = "cw-who-name";
      const b = document.createElement("b");
      if (gh || x) {
        const a = document.createElement("a");
        a.href = gh ? "https://github.com/" + encodeURIComponent(gh) : "https://x.com/" + encodeURIComponent(x); a.target = "_blank"; a.rel = "noopener";
        a.textContent = name;
        b.append(a);
      } else {
        b.textContent = name;
      }
      nameBox.append(b);
      if (n) {
        const sp = document.createElement("span");
        sp.className = "cw-count";
        sp.title = n === 1 ? COUNT_ONE : COUNT_MANY.replace("{n}", String(n));
        sp.textContent = String(n);
        nameBox.append(" ", sp);
      }
      topRow.append(pic, nameBox);
      who.append(topRow);

      // B19-3: title & source flush-left aligned with avatar left edge
      const title = ti >= 0 ? titles[ti] : "";
      const viaText = vias[viaIdx] || "";
      if (title || viaText) {
        const meta = document.createElement("div");
        meta.className = "cw-who-meta";
        if (title) {
          const st = document.createElement("span");
          st.className = "cw-t";
          st.textContent = title;
          meta.append(st);
        }
        if (viaText) {
          const mr = document.createElement("div");
          mr.className = "cw-meta-row";
          const sv = document.createElement("span");
          sv.className = "cw-via";
          sv.textContent = viaText;
          mr.append(sv);
          meta.append(mr);
        }
        who.append(meta);
      }
      td0.append(who);

      // B19-2: show only the latest 2 contributions by default; collapse the rest
      const td1 = document.createElement("td");
      const ul = document.createElement("ul");
      const shownCount = Math.min(2, items.length);
      for (let j = 0; j < shownCount; j++) {
        const mk = markRelease(items[j][0], plugins);
        ul.append(buildLineLi(mk.href, mk.text, items[j][1]));
      }
      td1.append(ul);
      const totalCount = Math.max(n, items.length);
      if (totalCount > shownCount) {
        const restN = totalCount - shownCount;
        const det = document.createElement("details");
        det.dataset.more = String(restN);
        const sum = document.createElement("summary");
        sum.textContent = MORE_TPL.replace("{n}", String(restN));
        det.append(sum);
        if (expanded.has(id)) {
          det.open = true;
          const cached = moreCache.get(id);
          if (Array.isArray(cached)) populateDetails(det, id, cached, false);
          else loadMore(det, tr);
        }
        td1.append(det);
      }

      tr.append(td0, td1);
      if (showCard || id === targetId) card(tr, true);
      return tr;
    }

    function clearMounted() {
      tbody.textContent = "";
      mounted.clear();
      curStart = 0;
      curEnd = 0;
      mountedTop = 0;
      mountedBot = 0;
      lastEl = null;
    }

    // Zero-drift virtual scrollbar & height lock (chen B19-4):
    // While dragging the rail thumb (or native window scrollbar on narrow
    // viewports), stageH stays strictly frozen at `held` and row offsetHeight
    // reflows are skipped so scrubbing across thousands of rows stays 120fps
    // and 1:1 locked to the pointer. Releasing measures mounted rows once and
    // keeps the top visible row anchored to the exact pixel.
    let held = null;
    let railDragging = false;
    let railGrabOffset = 0;
    let railThumbY = 0;
    let railThumbH = 32;
    let lastWheelAt = -1e9, lastWheelDelta = 0, lastScrollPos = 0;
    let ownAt = -1e9, pressed = false;
    const doc = document.documentElement;

    const curStageH = () => (held === null ? totalH : held);

    function updateThumb(forceThumbY) {
      if (wrap.hidden || M === 0 || !isPaneScroll()) {
        rail.hidden = true;
        return;
      }
      const vh = scrollEl.clientHeight;
      const sh = curStageH();
      if (sh <= vh + 1) {
        rail.hidden = true;
        return;
      }
      rail.hidden = false;
      const railH = rail.clientHeight || Math.max(1, vh - 8);
      railThumbH = Math.max(32, Math.min(Math.round(railH * 0.8), Math.round((vh / sh) * railH)));
      const travel = Math.max(1, railH - railThumbH);
      if (typeof forceThumbY === "number") {
        railThumbY = Math.max(0, Math.min(travel, forceThumbY));
      } else {
        const maxScroll = Math.max(1, sh - vh);
        const ratio = Math.max(0, Math.min(1, scrollEl.scrollTop / maxScroll));
        railThumbY = ratio * travel;
      }
      thumb.style.height = railThumbH + "px";
      thumb.style.transform = "translate3d(0," + railThumbY.toFixed(2) + "px,0)";
      rail.setAttribute("aria-valuenow", String(Math.round((railThumbY / travel) * 100)));
    }

    const take = () => {
      if (held === null) {
        held = totalH;
        stage.classList.add("cw-dragging");
      }
    };
    const letGo = () => {
      if (held === null) return;
      const pane = isPaneScroll();
      const y0 = pane ? scrollEl.getBoundingClientRect().top : scrollPad();
      let anchorTr = null, anchorBefore = 0;
      for (let k = curStart; k < curEnd; k++) {
        const tr = mounted.get(k);
        if (!tr) continue;
        const r = tr.getBoundingClientRect();
        if (r.bottom > y0) { anchorTr = tr; anchorBefore = r.top; break; }
      }
      held = null;
      stage.classList.remove("cw-dragging");
      sync(false);
      if (anchorTr && anchorTr.isConnected) {
        const delta = anchorTr.getBoundingClientRect().top - anchorBefore;
        if (Math.abs(delta) >= 0.5) {
          const step = Math.round(delta);
          ownAt = performance.now();
          if (pane) scrollEl.scrollTop += step;
          else window.scrollBy(0, step);
          lastScrollPos = pane ? scrollEl.scrollTop : window.scrollY;
        }
      }
      updateThumb();
    };

    // High-precision pointer-captured drag on .cw-rail / .cw-thumb (B19-4)
    const scrubRailTo = (clientY) => {
      const rr = rail.getBoundingClientRect();
      const vh = scrollEl.clientHeight;
      const sh = curStageH();
      const railH = rr.height || Math.max(1, vh - 8);
      railThumbH = Math.max(32, Math.min(Math.round(railH * 0.8), Math.round((vh / Math.max(sh, vh)) * railH)));
      const travel = Math.max(1, railH - railThumbH);
      const y = Math.max(0, Math.min(travel, clientY - rr.top - railGrabOffset));
      updateThumb(y);
      const ratio = y / travel;
      const maxScroll = Math.max(0, sh - vh);
      ownAt = performance.now();
      scrollEl.scrollTop = Math.round(ratio * maxScroll);
      lastScrollPos = scrollEl.scrollTop;
      sync(false);
    };

    rail.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      cancelFocusAnim();
      railDragging = true;
      pressed = true;
      take();
      rail.classList.add("dragging");
      try { rail.setPointerCapture(e.pointerId); } catch {}
      const tr = thumb.getBoundingClientRect();
      if (e.target === thumb || (e.clientY >= tr.top && e.clientY <= tr.bottom)) {
        railGrabOffset = e.clientY - tr.top;
      } else {
        railGrabOffset = railThumbH / 2;
        scrubRailTo(e.clientY);
      }
    });
    rail.addEventListener("pointermove", (e) => {
      if (!railDragging) return;
      e.preventDefault();
      scrubRailTo(e.clientY);
    });
    const endRailDrag = (e) => {
      if (!railDragging) return;
      railDragging = false;
      pressed = false;
      rail.classList.remove("dragging");
      if (e && e.pointerId != null) {
        try { rail.releasePointerCapture(e.pointerId); } catch {}
      }
      letGo();
    };
    rail.addEventListener("pointerup", endRailDrag);
    rail.addEventListener("pointercancel", endRailDrag);

    // Native window scrollbar fallback (narrow viewports < 900px)
    addEventListener("pointerdown", (e) => {
      if (railDragging || isPaneScroll()) return;
      const bar = e.target === doc && (e.clientX >= doc.clientWidth || (window.innerWidth - e.clientX <= 20));
      if (bar) { pressed = true; take(); }
    }, { capture: true, passive: true });
    for (const ev of ["pointerup", "mouseup", "pointercancel", "blur"]) addEventListener(ev, () => {
      if (railDragging) return;
      if (pressed || held !== null) { pressed = false; letGo(); }
    }, { capture: true, passive: true });
    let lastPtrX = NaN, lastPtrY = NaN;
    addEventListener("pointermove", (e) => {
      const moved = !Number.isNaN(lastPtrX) && (e.clientX !== lastPtrX || e.clientY !== lastPtrY);
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
      if (!railDragging && !pressed && held !== null && (e.buttons & 1) === 0 && moved && e.clientX < doc.clientWidth - 20) letGo();
    }, { capture: true, passive: true });

    function sync(allowAnchor, forceCenterIdx) {
      if (wrap.hidden || M === 0) {
        clearMounted();
        setStage(0, 0);
        updateThumb();
        return;
      }
      const pane = isPaneScroll();
      const stageRect = stage.getBoundingClientRect();
      const vh = pane ? scrollEl.clientHeight : (window.innerHeight || 800);
      const y0 = pane ? scrollEl.getBoundingClientRect().top : scrollPad();
      const overscan = held !== null ? Math.max(400, Math.round(vh * 0.6)) : Math.max(900, Math.round(vh * 1.1));
      const stageH = curStageH();
      let start, end;
      let atDragBottom = false;
      if (forceCenterIdx != null) {
        start = Math.max(0, forceCenterIdx - 8);
        end = Math.min(M, forceCenterIdx + 18);
      } else {
        const relTop = pane ? scrollEl.scrollTop : -stageRect.top;
        const relBot = relTop + vh;
        // During a frozen drag, map scroll ratio proportionally across totalH so
        // 0% always shows row 0 and 100% always lands cleanly on the last row.
        const mapTop = held !== null && stageH > vh && totalH > vh
          ? Math.max(0, Math.min(1, relTop / (stageH - vh))) * (totalH - vh)
          : relTop;
        const mapBot = mapTop + vh;
        atDragBottom = held !== null && relBot >= stageH - 2;
        start = Math.max(0, Math.min(M - 1, findBit(Math.max(0, mapTop - overscan))));
        end = Math.min(M, findBit(Math.max(0, mapBot + overscan)) + 1);
        if (mapBot + overscan >= totalH || atDragBottom) {
          end = M;
          if (start > M - 12) start = Math.max(0, M - 12);
        }
        if (end <= start) end = Math.min(M, start + 1);
      }

      // Capture an already-mounted visible row before mutating DOM so upward
      // wheel scroll height refinements keep the exact pixel on screen.
      let anchorTr = null, anchorBefore = 0;
      if (allowAnchor && !window.__magpieScrollingTop && !focusAnimRaf && held === null && curEnd > curStart) {
        const lo = Math.max(start, curStart), hi = Math.min(end, curEnd);
        for (let k = lo; k < hi; k++) {
          const tr = mounted.get(k);
          if (!tr) continue;
          const r = tr.getBoundingClientRect();
          if (r.bottom > y0) { anchorTr = tr; anchorBefore = r.top; break; }
        }
      }

      const showCards = M <= 50 && !!norm(input.value);
      if (curEnd <= curStart || curEnd <= start || curStart >= end) {
        clearMounted();
        const frag = document.createDocumentFragment();
        for (let k = start; k < end; k++) {
          const tr = buildTr(view[k], k === M - 1, showCards);
          mounted.set(k, tr);
          frag.append(tr);
        }
        tbody.append(frag);
      } else {
        for (let k = curStart; k < start; k++) {
          const tr = mounted.get(k);
          if (tr) { tr.remove(); mounted.delete(k); }
        }
        for (let k = end; k < curEnd; k++) {
          const tr = mounted.get(k);
          if (tr) { tr.remove(); mounted.delete(k); }
        }
        if (start < curStart) {
          const frag = document.createDocumentFragment();
          for (let k = start; k < curStart; k++) {
            const tr = buildTr(view[k], k === M - 1, showCards);
            mounted.set(k, tr);
            frag.append(tr);
          }
          tbody.insertBefore(frag, tbody.firstChild);
        }
        if (end > curEnd) {
          const frag = document.createDocumentFragment();
          for (let k = curEnd; k < end; k++) {
            const tr = buildTr(view[k], k === M - 1, showCards);
            mounted.set(k, tr);
            frag.append(tr);
          }
          tbody.append(frag);
        }
      }
      curStart = start;
      curEnd = end;

      const wantLast = mounted.get(M - 1) || null;
      if (lastEl !== wantLast) {
        if (lastEl) lastEl.classList.remove("cw-last");
        if (wantLast) wantLast.classList.add("cw-last");
        lastEl = wantLast;
      }

      const rawTop = prefixBit(start);
      const rawEnd = prefixBit(end);
      if (held !== null) {
        // Frozen drag: position mounted rows proportionally inside fixed stageH
        // with zero forced offsetHeight reflows.
        const relTop = pane ? scrollEl.scrollTop : -stageRect.top;
        let topPx;
        if (atDragBottom) {
          topPx = Math.max(0, stageH - (rawEnd - rawTop));
        } else if (stageH > vh && totalH > vh) {
          const ratio = Math.max(0, Math.min(1, relTop / (stageH - vh)));
          const mapTop = ratio * (totalH - vh);
          topPx = Math.max(0, Math.min(Math.max(0, stageH - vh), relTop - (mapTop - rawTop)));
        } else {
          topPx = rawTop;
        }
        mountedTop = topPx;
        mountedBot = topPx + (rawEnd - rawTop);
        setStage(stageH, topPx);
        return;
      }

      mountedTop = rawTop;
      mountedBot = rawEnd;
      setStage(totalH, rawTop);

      // Single batched height read pass for newly mounted / dirty rows
      let changed = false;
      for (let k = start; k < end; k++) {
        const ri = view[k];
        if (heights[ri] && !dirtyRows.has(ri)) continue;
        const tr = mounted.get(k);
        if (!tr) continue;
        const measured = tr.offsetHeight;
        if (measured > 0) {
          const prev = heights[ri] || estH(ri);
          heights[ri] = measured;
          dirtyRows.delete(ri);
          const diff = measured - prev;
          if (Math.abs(diff) >= 0.5) {
            addBit(k, diff);
            changed = true;
          }
        }
      }
      if (changed) {
        mountedTop = prefixBit(start);
        mountedBot = prefixBit(end);
        setStage(totalH, mountedTop);
      }
      if (anchorTr && anchorTr.isConnected) {
        const delta = anchorTr.getBoundingClientRect().top - anchorBefore;
        if (Math.abs(delta) >= 0.5) {
          window.__magpieAnchorDelta = (window.__magpieAnchorDelta || 0) + delta;
          ownAt = performance.now();
          if (pane) scrollEl.scrollTop += delta;
          else window.scrollBy(0, delta);
        }
      }
      if (!railDragging) updateThumb();
    }

    const applyRowHeight = (tr) => {
      if (!tr || !tr.id || !tr.isConnected) return;
      const ri = idToIdx.get(tr.id);
      if (ri === undefined) return;
      const vp = view === allIndices ? ri : view.indexOf(ri);
      if (vp < 0) return;
      const measured = tr.offsetHeight;
      if (measured > 0) {
        const prev = heights[ri] || estH(ri);
        heights[ri] = measured;
        dirtyRows.delete(ri);
        const diff = measured - prev;
        if (Math.abs(diff) >= 0.5) {
          addBit(vp, diff);
          mountedTop = prefixBit(curStart);
          mountedBot = prefixBit(curEnd);
          setStage(curStageH(), mountedTop);
        }
      }
    };

    // B19-5: immediately re-sync visible rows & scrollbar thumb when <details>
    // expands or collapses so rows below appear/reposition without needing a scroll.
    onRowHeightChange = (tr) => {
      if (!tr || !tr.id) return;
      const ri = idToIdx.get(tr.id);
      if (ri === undefined) return;
      dirtyRows.add(ri);
      applyRowHeight(tr);
      sync(false);
      updateThumb();
      requestAnimationFrame(() => {
        if (tr.isConnected) {
          applyRowHeight(tr);
          sync(false);
          updateThumb();
        } else if (dirtyRows.has(ri)) {
          const prev = heights[ri] || estH(ri);
          const next = estH(ri);
          heights[ri] = 0;
          dirtyRows.delete(ri);
          const vp = view === allIndices ? ri : view.indexOf(ri);
          if (vp >= 0 && Math.abs(next - prev) >= 0.5) {
            addBit(vp, next - prev);
            mountedTop = prefixBit(curStart);
            mountedBot = prefixBit(curEnd);
            setStage(curStageH(), mountedTop);
            sync(false);
            updateThumb();
          }
        }
      });
    };

    function run() {
      const q = norm(input.value);
      if (!q) {
        view = allIndices;
      } else {
        const out = [];
        for (let i = 0; i < N; i++) if (matches(keyList[i], q)) out.push(i);
        view = out;
      }
      M = view.length;
      wrap.hidden = M === 0;
      count.textContent = q ? (M === 1 ? box.dataset.one : box.dataset.many.replace("{n}", String(M))) : "";
      held = null;
      stage.classList.remove("cw-dragging");
      clearMounted();
      rebuildBit();
      if (isPaneScroll()) scrollEl.scrollTop = 0;
      sync(false);
      updateThumb();
    }

    let focusAnimRaf = 0;
    const cancelFocusAnim = () => {
      if (focusAnimRaf) { cancelAnimationFrame(focusAnimRaf); focusAnimRaf = 0; }
      window.__magpieWallFocusing = false;
    };

    const markGesture = (delta) => {
      lastWheelAt = performance.now();
      lastWheelDelta = Math.max(0, Math.abs(delta || 0));
      cancelFocusAnim();
      if (!railDragging && held !== null) letGo();
    };
    addEventListener("wheel", (e) => markGesture(e.deltaY), { passive: true });
    addEventListener("touchstart", () => markGesture(120), { passive: true });
    addEventListener("touchmove", () => markGesture(120), { passive: true });
    wrap.addEventListener("pointerdown", cancelFocusAnim, { passive: true });
    addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "PageUp" || e.key === "PageDown" || e.key === "Home" || e.key === "End" || e.key === " ") {
        markGesture(300);
      }
    }, { passive: true });

    let raf = 0;
    const flushScroll = (allowAnchor) => {
      raf = 0;
      sync(allowAnchor);
    };
    const onScroll = () => {
      if (railDragging || wrap.hidden || M === 0) return;
      const pane = isPaneScroll();
      const now = performance.now();
      const pos = pane ? scrollEl.scrollTop : window.scrollY;
      const deltaPos = Math.abs(pos - lastScrollPos);
      lastScrollPos = pos;
      const isWheelGesture = now - lastWheelAt < 140 && deltaPos <= Math.max(360, lastWheelDelta * 3);
      if (!pane && !pressed && !focusAnimRaf && !window.__magpieScrollingTop && now - ownAt >= 100 && !isWheelGesture) {
        take();
      }
      const vh = pane ? scrollEl.clientHeight : (window.innerHeight || 800);
      const relTop = pane ? scrollEl.scrollTop : -stage.getBoundingClientRect().top;
      const relBot = relTop + vh;
      if (pane) updateThumb();
      if (curEnd <= curStart || relTop < mountedTop || relBot > mountedBot) {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        flushScroll(!focusAnimRaf && isWheelGesture && held === null);
        return;
      }
      if (!raf) raf = requestAnimationFrame(() => flushScroll(!focusAnimRaf && isWheelGesture && held === null));
    };
    addEventListener("scroll", onScroll, { passive: true });
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    if (window.ResizeObserver) {
      new ResizeObserver(() => {
        const w = scrollEl.clientWidth || wrap.clientWidth;
        if (!w) return;
        const widthChanged = Math.abs(w - curW) >= 1;
        headH = headWrap.offsetHeight || 36;
        if (widthChanged) {
          curW = w;
          narrow = w <= 600;
          heights.fill(0);
          rebuildBit();
          sync(true);
        }
        updateThumb();
      }).observe(wrap);
    }

    let prevTarget = null;
    function markTarget(id, flash) {
      targetId = id;
      if (prevTarget && prevTarget.isConnected) {
        prevTarget.classList.remove("cw-target", "cw-flash");
      }
      const el = id ? document.getElementById(id) : null;
      if (el && el.closest(".cw-wrap") === wrap) {
        el.classList.add("cw-target");
        if (flash) {
          el.classList.remove("cw-flash");
          void el.offsetWidth;
          el.classList.add("cw-flash");
        }
        card(el, true);
        prevTarget = el;
      } else {
        prevTarget = null;
      }
      return el;
    }

    onSelectRow = (id) => { markTarget(id, false); };

    // Smoothly scroll the left list (or window on narrow viewports) to contributor
    // `rawId` within <=2.2s using natural cubic ease-in-out (chen 2026-12-21-B10).
    function focusContributor(rawId, opts) {
      const smooth = !opts || opts.smooth !== false;
      const syncBird = !!(opts && opts.syncBird);
      let idx = idToIdx.get(rawId);
      if (idx === undefined) {
        const hit = exactKeyToIdx.get(norm(rawId));
        if (hit === undefined) return false;
        idx = hit;
      }
      cancelFocusAnim();
      let viewPos = view === allIndices ? idx : view.indexOf(idx);
      if (viewPos < 0) {
        input.value = "";
        if (document.activeElement === input) input.blur();
        run();
        viewPos = idx;
      }
      const id = rows[idx][0];
      targetId = id;
      if (held !== null) letGo();
      const pane = isPaneScroll();
      const vh = pane ? scrollEl.clientHeight : (window.innerHeight || 800);
      const stageTopDoc = pane ? 0 : (stage.getBoundingClientRect().top + window.scrollY);
      const desiredOffset = pane ? Math.max(16, Math.round(vh * 0.25)) : Math.max(headH + 16, Math.round(vh * 0.28));
      const computeTargetScroll = () => {
        const rowTop = prefixBit(viewPos);
        const maxScroll = pane
          ? Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
          : Math.max(0, document.documentElement.scrollHeight - (window.innerHeight || 800));
        return Math.max(0, Math.min(maxScroll, Math.round(stageTopDoc + rowTop - desiredOffset)));
      };

      const finish = () => {
        ownAt = performance.now();
        sync(false, viewPos);
        const el = markTarget(id, true);
        if (el) {
          if (pane) {
            const er = el.getBoundingClientRect();
            const sr = scrollEl.getBoundingClientRect();
            const d = er.top - (sr.top + desiredOffset);
            if (Math.abs(d) >= 2) scrollEl.scrollTop += d;
          } else {
            const d = el.getBoundingClientRect().top - scrollPad();
            if (Math.abs(d) >= 2) window.scrollBy(0, d);
          }
        }
        updateThumb();
        if (syncBird) {
          if (bird() && bird().has(id)) bird().show(id);
          else document.addEventListener("magpie:bird", () => { if (bird() && bird().has(id)) bird().show(id); }, { once: true });
        }
      };

      const startY = pane ? scrollEl.scrollTop : window.scrollY;
      const endY0 = computeTargetScroll();
      const dist = Math.abs(endY0 - startY);
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!smooth || reduced || dist < 12) {
        ownAt = performance.now();
        if (pane) scrollEl.scrollTop = endY0;
        else window.scrollTo({ top: endY0, behavior: "instant" });
        finish();
        return true;
      }

      // Natural ease-in-out cubic bounded strictly under 3s (0.36s – 2.2s)
      const dur = Math.min(2200, Math.max(360, Math.round(Math.sqrt(dist) * 5.5)));
      const t0 = performance.now();
      const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

      window.__magpieWallFocusing = true;
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        const targetY = computeTargetScroll();
        const curY = startY + (targetY - startY) * easeInOutCubic(p);
        ownAt = performance.now();
        if (pane) scrollEl.scrollTop = curY;
        else window.scrollTo({ top: curY, behavior: "instant" });
        if (p < 1) {
          sync(false);
          updateThumb();
          focusAnimRaf = requestAnimationFrame(step);
        } else {
          focusAnimRaf = 0;
          window.__magpieWallFocusing = false;
          finish();
        }
      };
      focusAnimRaf = requestAnimationFrame(step);
      return true;
    }
    window.__magpieWallFocus = focusContributor;

    function land() {
      let h;
      try { h = decodeURIComponent(location.hash.slice(1)); } catch { return; }
      if (h === "_cw_") return;
      if (!h) { markTarget("", false); return; }
      focusContributor(h, { smooth: true, syncBird: true });
    }

    input.oninput = run;
    input.onkeydown = (e) => {
      if (e.key === "Escape" && input.value) { e.preventDefault(); input.value = ""; run(); }
    };
    addEventListener("hashchange", land);
    rebuildBit();
    if (input.value) run();
    else sync(false);
    if (location.hash) land();
    return true;
  }

  // --- Static fallback mode (?all=1 or when wall.json isn't available) ---
  function startStatic() {
    const partEls = wrap.querySelectorAll(".cw-part");
    const parts = partEls.length
      ? Array.from(partEls, (el) => ({ el, n: 0, all: 0 }))
      : [{ el: wrap, n: 0, all: 0 }];
    const rows = [];
    for (const part of parts) {
      const tb = part.el.querySelector("table") && part.el.querySelector("table").tBodies[0];
      if (!tb) continue;
      for (const el of tb.rows) {
        const b = el.cells[0] && el.cells[0].querySelector("b");
        rows.push({ el, part, keys: rowKeys(b ? b.textContent : "", el.dataset.k) });
        part.all++;
      }
    }
    let lastRow = null;
    function run() {
      const q = input.value;
      const qn = norm(q);
      let n = 0, last = null;
      for (const p of parts) p.n = 0;
      for (const r of rows) {
        const on = matches(r.keys, q);
        if (r.el.hidden === on) r.el.hidden = !on;
        if (on) { n++; last = r.el; r.part.n++; }
      }
      if (partEls.length) {
        for (const p of parts) {
          if (p.el.hidden === p.n > 0) p.el.hidden = !p.n;
          // Only drop content-visibility when narrowed to a few matches so
          // broad queries ("a") don't force layout of all 88 tables at once.
          p.el.classList.toggle("cw-drawn", n > 0 && n <= 50 && p.n > 0 && p.n < p.all);
        }
      }
      if (lastRow !== last) {
        if (lastRow) lastRow.classList.remove("cw-last");
        if (last) last.classList.add("cw-last");
        lastRow = last;
      }
      wrap.hidden = n === 0;
      count.textContent = qn ? (n === 1 ? box.dataset.one : box.dataset.many.replace("{n}", String(n))) : "";
      if (qn && n > 0 && n <= 50) {
        for (const r of rows) if (!r.el.hidden) card(r.el, true);
      }
    }
    input.oninput = run;
    input.onkeydown = (e) => {
      if (e.key === "Escape" && input.value) { e.preventDefault(); input.value = ""; run(); }
    };
    if (input.value) run();

    function land() {
      let h;
      try { h = decodeURIComponent(location.hash.slice(1)); } catch { return; }
      if (!h) return;
      const el = document.getElementById(h);
      if (el) {
        if (el.closest(".cw-wrap") === wrap) {
          if (el.hidden) { input.value = ""; run(); }
          card(el, true);
          el.scrollIntoView();
        }
        return;
      }
      const want = norm(h);
      const hit = rows.find((r) => r.keys.includes(want)) || rows.find((r) => r.el.id === want);
      if (hit) location.replace("#" + encodeURIComponent(hit.el.id));
    }
    addEventListener("hashchange", land);
    land();
  }

  function showLoadError() {
    const td = wrap.querySelector("#loadingText, td.loading");
    if (!td) return false;
    td.textContent = LOAD_FAIL;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cw-err-retry";
    btn.textContent = RETRY_LBL;
    btn.addEventListener("click", () => location.reload());
    td.append(btn);
    return true;
  }

  // Show the finder immediately; fetch wall.json when in lean head mode.
  box.hidden = false;
  const wallUrl = wrap.dataset.wall;
  if (wallUrl && window.fetch) {
    // Handle Escape / initial hash gracefully while wall.json is in flight
    let upgraded = false;
    input.onkeydown = (e) => { if (e.key === "Escape" && input.value) { e.preventDefault(); input.value = ""; } };
    fetch(wallUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.r) && d.r.length) {
          upgraded = startVirtual(d);
        }
        if (!upgraded && !showLoadError()) startStatic();
      })
      .catch(() => { if (!upgraded && !showLoadError()) startStatic(); });
  } else {
    startStatic();
  }
})();
