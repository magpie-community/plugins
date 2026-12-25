// End-to-end verification of B9 (CORS in sandbox="allow-scripts" iframe),
// B10 (left contributors list + right centered bird canvas + smooth <=3s
// bidirectional navigation + fullscreen), and B11 (in-frame /cards/ deck +
// Back button returning to main page) in real Chromium & WebKit browsers.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

// Build realistic multi-hundred-row wall/replay/deck payloads (deterministic, offline)
const N = 420;
const rows = [];
const people = [];
const events = [];
const deck = [];
for (let i = 0; i < N; i++) {
  const id = `dev_${String(i).padStart(4, "0")}`;
  const name = i === 0 ? "Alice" : i === 320 ? "ZedTarget" : `Contributor ${i}`;
  const gh = i === 320 ? "zedtarget" : "";
  const count = i === 0 ? 32 : i === 1 ? 3 : 2 + (i % 4);
  const inlineItems = [
    ["0.1." + (1000 + i), `latest change for contributor ${i}`],
    ["0.1." + (999 + i), `older change 2 for contributor ${i}`],
  ];
  if (count >= 3) inlineItems.push(["0.1." + (998 + i), `older change 3 for contributor ${i}`]);
  rows.push([
    id, name, gh, "", "", 1, count, 0, id,
    inlineItems,
  ]);
  people.push([name, "", id]);
  events.push([i % 12, i]);
  deck.push({
    id, no: i + 1, name, n: 3 + (i % 4),
    since: { v: "v0.1.1000", t: 1790221746 },
    lines: [{ v: "v0.1.1000", t: `built feature for ${i}` }],
    count: 3 + (i % 4),
    t: ["Builder", "贡献者", "貢献者"],
  });
}
const wallPayload = JSON.stringify({
  r: rows,
  v: ["", "Discord"],
  t: [["Builder"], ["贡献者"], ["貢献者"]],
  p: {},
});
const replayPayload = JSON.stringify({
  t0: 1750000000,
  v: Array.from({ length: 12 }, (_, k) => `0.1.${1000 + k}`),
  t: Array.from({ length: 12 }, (_, k) => k * 60),
  p: people,
  e: events,
});
const deckPayload = JSON.stringify(deck);

const fakeFetch = async (url) => {
  if (url.endsWith("/contributors/wall.json")) return new Response(wallPayload, { status: 200, headers: { "content-type": "application/json", etag: '"w"' } });
  if (url.endsWith("/contributors/replay.json")) return new Response(replayPayload, { status: 200, headers: { "content-type": "application/json", etag: '"r"' } });
  if (url.endsWith("/contributors/deck.json")) return new Response(deckPayload, { status: 200, headers: { "content-type": "application/json", etag: '"d"' } });
  if (url.includes("/contributors/c/")) {
    const lines = Array.from({ length: 32 }, (_, k) => ({
      v: "v0.1." + (1000 - k),
      href: "https://example.test",
      t: `change #${k + 1} for contributor 0 with enough description to span a line cleanly`,
    }));
    return new Response(JSON.stringify({ id: "dev_0000", lines }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response("not found", { status: 404 });
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-e2e-"));
const pluginSrv = await startServer({ cacheDir: tmp, options: { port: 0, siteUrl: "https://example.test" }, fetchImpl: fakeFetch });

// Simulate Magpie Web host with sandbox="allow-scripts" iframe and /_magpie/plugin/tok/_magpie/service/ reverse proxy.
// Include Magpie's real wallpaper tokens (notably `code` = monospace font stack,
// which previously clobbered --code and made letter avatars transparent: B13).
const HOST_TOKENS = Buffer.from(JSON.stringify({
  bg: "#1a1a1e",
  card: "#232327",
  pane: "color-mix(in srgb, rgb(35, 35, 39) 40%, transparent)",
  fg: "#ededf1",
  "fg-2": "#b9b9c1",
  muted: "#9c9ca6",
  faint: "#90909a",
  line: "rgba(255, 255, 255, 0.12)",
  accent: "#a5b4fc",
  "accent-soft": "#2b2c47",
  font: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
  code: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
})).toString("base64");
const PREFIX = "/_magpie/plugin/testtok/_magpie/service";
const hostSrv = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  if (u.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body style="margin:0;height:100vh;overflow:hidden">
      <iframe id="pf" sandbox="allow-scripts" referrerpolicy="no-referrer" style="border:0;width:100vw;height:100vh"
        src="${PREFIX}/?theme=dark&lang=zh&wall=1&tokens=${encodeURIComponent(HOST_TOKENS)}"></iframe>
    </body></html>`);
    return;
  }
  if (u.pathname.startsWith(PREFIX)) {
    const rest = u.pathname.slice(PREFIX.length) || "/";
    const prox = http.request({
      host: "127.0.0.1",
      port: pluginSrv.port,
      method: req.method,
      path: rest + u.search,
      headers: { ...req.headers, host: `127.0.0.1:${pluginSrv.port}` },
    }, (up) => {
      const hdrs = { ...up.headers, "content-security-policy": "sandbox allow-scripts; frame-ancestors 'self'" };
      res.writeHead(up.statusCode || 502, hdrs);
      up.pipe(res);
    });
    prox.on("error", (e) => { res.writeHead(502); res.end(e.message); });
    req.pipe(prox);
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
await new Promise((ok) => hostSrv.listen(0, "127.0.0.1", ok));
const hostBase = `http://127.0.0.1:${hostSrv.address().port}`;

try {
  for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
    const browser = await (ename === "webkit" ? engine.launch() : engine.launch({ channel: "chromium" }));
    try {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      const errors = [];
      const consoleErrors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
      const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      await ctx.route("https://avatars.githubusercontent.com/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG }));

      await page.goto(hostBase + "/", { waitUntil: "load" });
      const frame = page.frameLocator("#pf");

      // B9: sandbox iframe has opaque origin "null", yet wall.json & replay.json load cleanly via CORS
      await frame.locator(".cw-virt .cw-list tbody tr").first().waitFor({ timeout: 10000 });
      await frame.locator("#replay:not([hidden]) canvas.rp-fx").waitFor({ timeout: 10000 });

      const pf = page.frames().find((f) => f !== page.mainFrame());
      assert.ok(pf, `${ename}: plugin iframe not found`);
      const initInfo = await pf.evaluate(() => {
        const wall = document.querySelector(".wall-sec").getBoundingClientRect();
        const bird = document.querySelector(".bird-sec").getBoundingClientRect();
        const replay = document.querySelector("#replay").getBoundingClientRect();
        return {
          origin: window.origin,
          loadingGone: !document.getElementById("loadingText"),
          rows: document.querySelectorAll(".cw-list tbody tr").length,
          wall, bird, replay,
          hasBirdApi: !!window.magpieBird,
          hasFocusApi: typeof window.__magpieWallFocus === "function",
          birdBounds: window.magpieBird?.bounds?.() || null,
        };
      });
      assert.equal(initInfo.origin, "null", `${ename}: expected opaque sandbox origin`);
      assert.equal(initInfo.loadingGone, true, `${ename}: loadingText still present`);
      assert.ok(initInfo.rows > 0, `${ename}: no virtualized rows mounted`);
      assert.equal(initInfo.hasBirdApi, true, `${ename}: window.magpieBird missing`);
      assert.equal(initInfo.hasFocusApi, true, `${ename}: window.__magpieWallFocus missing`);
      assert.ok(initInfo.birdBounds && initInfo.birdBounds.h > 0, `${ename}: bird bounds missing`);
      const birdRatio = initInfo.birdBounds.w / initInfo.birdBounds.h;
      assert.ok(birdRatio >= 1.2 && birdRatio <= 1.4, `${ename}: bird silhouette aspect ratio distorted (${birdRatio.toFixed(3)}, expected ~1.295): ${JSON.stringify(initInfo.birdBounds)}`);

      // B13: letter avatars (span.cw-av) must stay opaque even under wallpaper mode with Magpie's --code font token
      const avInfo = await pf.evaluate(() => {
        const av = document.querySelector("span.cw-av");
        if (!av) return null;
        const st = getComputedStyle(av);
        const bg = st.backgroundColor;
        // Parse rgb()/rgba()/color(srgb r g b / a)
        let alpha = 1;
        const mRgba = bg.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/);
        const mSlash = bg.match(/\/\s*([\d.]+)\s*\)$/);
        if (mRgba) alpha = Number(mRgba[1]);
        else if (mSlash) alpha = Number(mSlash[1]);
        return { text: av.textContent.trim(), bg, alpha, color: st.color };
      });
      assert.ok(avInfo && avInfo.text.length > 0, `${ename}: letter avatar span.cw-av missing`);
      assert.equal(avInfo.alpha, 1, `${ename}: letter avatar background is transparent under wallpaper mode: ${JSON.stringify(avInfo)}`);
      assert.notEqual(avInfo.bg, "rgba(0, 0, 0, 0)", `${ename}: letter avatar background fell back to transparent`);

      // B10 + B19-1 layout: left list card and right bird card share exact top & bottom edges
      const alignInfo = await pf.evaluate(() => ({
        table: document.getElementById("wallWrap").getBoundingClientRect().toJSON(),
        replay: document.getElementById("replay").getBoundingClientRect().toJSON(),
        headWrap: document.querySelector(".cw-head-wrap").getBoundingClientRect().toJSON(),
        rail: document.querySelector(".cw-rail").getBoundingClientRect().toJSON(),
      }));
      assert.ok(initInfo.wall.right <= initInfo.bird.left + 2, `${ename}: list not left of bird: wall=${JSON.stringify(initInfo.wall)} bird=${JSON.stringify(initInfo.bird)}`);
      assert.ok(Math.abs(alignInfo.table.top - alignInfo.replay.top) <= 1.5, `${ename}: B19-1 top edges not aligned: table=${alignInfo.table.top} replay=${alignInfo.replay.top}`);
      assert.ok(Math.abs(alignInfo.table.bottom - alignInfo.replay.bottom) <= 1.5, `${ename}: B19-1 bottom edges not aligned: table=${alignInfo.table.bottom} replay=${alignInfo.replay.bottom}`);
      // B19-4: scrollbar rail begins strictly below the header bar
      assert.ok(alignInfo.rail.top >= alignInfo.headWrap.bottom - 0.5, `${ename}: B19-4 rail overlaps header: rail.top=${alignInfo.rail.top} head.bottom=${alignInfo.headWrap.bottom}`);

      // B19-2 & B19-3: default shows only latest 2 items + collapsed <details>; title & via align flush-left with avatar
      const rowLayout = await pf.evaluate(() => {
        const r0 = document.getElementById("dev_0000");
        const r1 = document.getElementById("dev_0001");
        const av = r0.querySelector(".cw-av").getBoundingClientRect();
        const nm = r0.querySelector(".cw-who-name").getBoundingClientRect();
        const title = r0.querySelector(".cw-t").getBoundingClientRect();
        const via = r0.querySelector(".cw-via").getBoundingClientRect();
        return {
          r0VisibleLis: r0.querySelectorAll("td:nth-child(2) > ul > li").length,
          r0More: r0.querySelector("details summary")?.textContent?.trim(),
          r1VisibleLis: r1.querySelectorAll("td:nth-child(2) > ul > li").length,
          r1More: r1.querySelector("details summary")?.textContent?.trim(),
          avLeft: av.left,
          nmLeft: nm.left,
          titleLeft: title.left,
          viaLeft: via.left,
        };
      });
      assert.equal(rowLayout.r0VisibleLis, 2, `${ename}: B19-2 expected 2 shown items for dev_0000`);
      assert.equal(rowLayout.r0More, "还有 30 项", `${ename}: B19-2 unexpected summary for dev_0000: ${rowLayout.r0More}`);
      assert.equal(rowLayout.r1VisibleLis, 2, `${ename}: B19-2 expected 2 shown items for dev_0001`);
      assert.equal(rowLayout.r1More, "还有 1 项", `${ename}: B19-2 unexpected summary for dev_0001: ${rowLayout.r1More}`);
      assert.ok(rowLayout.nmLeft > rowLayout.avLeft + 28, `${ename}: B19-3 name should stay beside 32px avatar`);
      assert.ok(Math.abs(rowLayout.titleLeft - rowLayout.avLeft) <= 1.5, `${ename}: B19-3 title not flush-left with avatar: ${JSON.stringify(rowLayout)}`);
      assert.ok(Math.abs(rowLayout.viaLeft - rowLayout.avLeft) <= 1.5, `${ename}: B19-3 via not flush-left with avatar: ${JSON.stringify(rowLayout)}`);

      // B20-6: contributor avatars in left list are 32x32 (+33% over 24px)
      const avBox = await frame.locator("#dev_0000 .cw-av").boundingBox();
      assert.ok(avBox && Math.abs(avBox.width - 32) <= 1 && Math.abs(avBox.height - 32) <= 1, `${ename}: B20-6 expected 32x32 avatar, got ${JSON.stringify(avBox)}`);

      // B20-5: <summary> click area is tightly scoped to the text, not the whole row
      const sum1Box = await frame.locator("#dev_0001 details > summary").boundingBox();
      const td1Box = await frame.locator("#dev_0001 td:nth-child(2)").boundingBox();
      assert.ok(sum1Box && td1Box && sum1Box.width < td1Box.width * 0.6, `${ename}: B20-5 summary spans too wide (${sum1Box?.width} vs td ${td1Box?.width})`);
      await page.mouse.click(sum1Box.x + sum1Box.width + 48, sum1Box.y + sum1Box.height / 2);
      await page.waitForTimeout(80);
      assert.equal(await pf.evaluate(() => !!document.querySelector("#dev_0001 details")?.open), false, `${ename}: B20-5 clicking empty space right of summary should not expand details`);

      // B19-5: clicking <details> summary text expands and collapses immediately (updating row & stage height without scrolling)
      const before1 = await pf.evaluate(() => ({ rowH: document.getElementById("dev_0001").offsetHeight, stageH: document.querySelector(".cw-stage").offsetHeight }));
      await frame.locator("#dev_0001 details summary").click();
      await pf.waitForFunction((b) => document.querySelectorAll("#dev_0001 details[open] ul li").length === 1 && document.getElementById("dev_0001").offsetHeight > b.rowH && document.querySelector(".cw-stage").offsetHeight > b.stageH, before1, { timeout: 3000 });
      const exp1 = await pf.evaluate(() => ({ rowH: document.getElementById("dev_0001").offsetHeight, stageH: document.querySelector(".cw-stage").offsetHeight }));
      await frame.locator("#dev_0001 details summary").click();
      await pf.waitForFunction((e) => !document.querySelector("#dev_0001 details")?.open && document.getElementById("dev_0001").offsetHeight < e.rowH && document.querySelector(".cw-stage").offsetHeight < e.stageH, exp1, { timeout: 3000 });

      // B20-2: expanding a long contributor list (30 extra items) and scrolling down keeps <summary> sticky below the header bar and clickable to collapse back to the row
      const before0 = await pf.evaluate(() => ({ rowH: document.getElementById("dev_0000").offsetHeight, stageH: document.querySelector(".cw-stage").offsetHeight }));
      await frame.locator("#dev_0000 details summary").click();
      await pf.waitForFunction((b) => document.querySelectorAll("#dev_0000 details[open] ul li").length === 30 && document.getElementById("dev_0000").offsetHeight > b.rowH && document.querySelector(".cw-stage").offsetHeight > b.stageH, before0, { timeout: 4000 });
      await pf.evaluate(() => { document.querySelector(".cw-scroll").scrollTop = 320; });
      await page.waitForTimeout(120);
      const stickyInfo = await pf.evaluate(() => {
        const head = document.querySelector(".cw-head-wrap").getBoundingClientRect();
        const sum = document.querySelector("#dev_0000 details[open] > summary").getBoundingClientRect();
        const tr = document.getElementById("dev_0000").getBoundingClientRect();
        return { headBottom: head.bottom, sumTop: sum.top, sumBottom: sum.bottom, trTop: tr.top, scrollTop: document.querySelector(".cw-scroll").scrollTop };
      });
      assert.ok(stickyInfo.trTop < stickyInfo.headBottom - 100, `${ename}: B20-2 row did not scroll past top: ${JSON.stringify(stickyInfo)}`);
      assert.ok(stickyInfo.sumTop >= stickyInfo.headBottom - 1 && stickyInfo.sumTop <= stickyInfo.headBottom + 20, `${ename}: B20-2 expanded summary did not stay sticky below header: ${JSON.stringify(stickyInfo)}`);
      await frame.locator("#dev_0000 details[open] > summary").click();
      await pf.waitForFunction(() => !document.querySelector("#dev_0000 details")?.open && document.querySelector(".cw-scroll").scrollTop <= 16, null, { timeout: 3000 });

      // B19-4: dragging custom virtual scrollbar thumb stays 1:1 locked to pointer even across 350ms pause, 0px stageH drift
      const railBox = await frame.locator(".cw-rail").boundingBox();
      const thumbBox = await frame.locator(".cw-thumb").boundingBox();
      const initStageH = await pf.evaluate(() => document.querySelector(".cw-stage").offsetHeight);
      const startX = thumbBox.x + thumbBox.width / 2;
      const startY = thumbBox.y + thumbBox.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      const dragChecks = [];
      for (const frac of [0.25, 0.55, 0.85]) {
        const py = railBox.y + thumbBox.height / 2 + frac * (railBox.height - thumbBox.height);
        await page.mouse.move(startX, py);
        await page.waitForTimeout(frac === 0.55 ? 350 : 40);
        const tb = await frame.locator(".cw-thumb").boundingBox();
        const curStageH = await pf.evaluate(() => document.querySelector(".cw-stage").offsetHeight);
        dragChecks.push({ frac, diffPx: +(tb.y + tb.height / 2 - py).toFixed(1), stageDelta: curStageH - initStageH });
      }
      await page.mouse.up();
      for (const c of dragChecks) {
        assert.ok(Math.abs(c.diffPx) <= 1.5, `${ename}: B19-4 thumb detached from pointer: ${JSON.stringify(dragChecks)}`);
        assert.equal(c.stageDelta, 0, `${ename}: B19-4 stage height drifted during drag: ${JSON.stringify(dragChecks)}`);
      }
      // Return to top for B10 focus animation test
      await pf.evaluate(() => { document.querySelector(".cw-scroll").scrollTop = 0; });
      await page.waitForTimeout(100);

      // B10 bidirectional: bird -> left list smooth animated scroll within <= 3s
      const t0 = Date.now();
      const focused = await pf.evaluate(() => window.__magpieWallFocus("dev_0320", { smooth: true }));
      assert.equal(focused, true, `${ename}: __magpieWallFocus returned false`);
      await pf.waitForFunction(() => {
        if (window.__magpieWallFocusing) return false;
        const tr = document.getElementById("dev_0320");
        if (!tr || !tr.classList.contains("cw-target")) return false;
        const head = document.querySelector(".cw-head-wrap").getBoundingClientRect();
        const sc = document.querySelector(".cw-scroll").getBoundingClientRect();
        const r = tr.getBoundingClientRect();
        return r.top >= head.bottom - 1 && r.bottom <= sc.bottom + 80;
      }, null, { timeout: 3500 });
      const elapsed = Date.now() - t0;
      assert.ok(elapsed >= 250 && elapsed < 3000, `${ename}: smooth scroll duration out of range (${elapsed}ms)`);

      // B10 + B20-3 + B20-4: left list row click highlights bird, NEVER shows .cw-bird button, and paints NO dark background slab over wallpaper
      // (beside the picture: a click on the picture itself opens it large, chen's
      // B007, which has to work in this opaque-origin frame too)
      await frame.locator("#dev_0320 img.cw-av").click();
      await pf.waitForFunction(() => {
        const d = document.querySelector("dialog.cw-zoom[open]");
        const pic = d && d.querySelector(".cw-zoom-pic");
        return pic && pic.getBoundingClientRect().width > 200 && !pic.getAnimations().length;
      }, null, { timeout: 5000 });
      assert.equal(await pf.evaluate(() => !!window.magpieBird.where()), false, `${ename}: B007 a click on a picture must not call the bird`);
      await page.keyboard.press("Escape");
      await pf.waitForFunction(() => !document.querySelector("dialog.cw-zoom"), null, { timeout: 5000 });
      await frame.locator("#dev_0320 .cw-count").click();
      await pf.waitForFunction(() => {
        const w = window.magpieBird && window.magpieBird.where();
        return w && Number.isFinite(w.x) && Number.isFinite(w.y);
      }, null, { timeout: 5000 });
      await page.mouse.move(4, 4);
      await page.waitForTimeout(220);
      const selChecks = await pf.evaluate(() => {
        const td = document.querySelector("#dev_0320 td");
        return {
          winY: window.scrollY,
          birdBtns: document.querySelectorAll(".cw-bird").length,
          tdBg: td ? getComputedStyle(td).backgroundColor : "",
        };
      });
      assert.equal(selChecks.winY, 0, `${ename}: window scrolled unexpectedly on split-pane list click`);
      assert.equal(selChecks.birdBtns, 0, `${ename}: B20-3 redundant .cw-bird button should not be rendered`);
      assert.equal(selChecks.tdBg, "rgba(0, 0, 0, 0)", `${ename}: B20-4 clicked row should not have dark background fill over wallpaper, got ${selChecks.tdBg}`);

      // B20-1: right-hand bird widget supports middle-button hold drag (both X and Y) and mouse-wheel zoom even when NOT fullscreen and NOT previously zoomed
      const stageBox = await frame.locator("#replay .rp-stage").boundingBox();
      const v0 = await pf.evaluate(() => window.magpieBird.view());
      const sx = stageBox.x + stageBox.width / 2, sy = stageBox.y + stageBox.height / 2;
      await page.mouse.move(sx, sy);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(sx - 70, sy - 50, { steps: 6 });
      await page.mouse.up({ button: "middle" });
      await page.waitForTimeout(80);
      const vMid = await pf.evaluate(() => window.magpieBird.view());
      assert.ok(vMid.own && Math.abs(vMid.x - v0.x) > 0.5 && Math.abs(vMid.y - v0.y) > 0.5,
        `${ename}: B20-1 middle-button drag did not pan both X and Y at default zoom: before=${JSON.stringify(v0)} after=${JSON.stringify(vMid)}`);
      // Mouse wheel at 125% Windows DPI scaling (deltaY = -80) zooms smoothly even while !full and after middle-drag
      await page.mouse.move(sx, sy);
      await page.mouse.wheel(0, -80);
      await page.waitForTimeout(80);
      const vZoom = await pf.evaluate(() => window.magpieBird.view());
      assert.ok(vZoom.s > vMid.s * 1.1, `${ename}: B20-1 mouse wheel (-80px) did not zoom right bird widget while !full: mid=${JSON.stringify(vMid)} zoom=${JSON.stringify(vZoom)}`);
      // Press 0 over stage to reset camera back to fitted bird without clicking a random face
      await page.keyboard.press("0");
      await page.waitForTimeout(300);

      // B10 fullscreen toggle & Escape exit
      await frame.locator("#replay .rp-full").click();
      await pf.waitForFunction(() => document.getElementById("replay").classList.contains("rp-big"));
      // Over a background picture the enlarged bird is glass, not a black sheet
      // (chen, A001); where no blur is drawn the page behind stays covered
      const glass = await pf.evaluate(() => {
        const el = document.getElementById("replay"), c = document.createElement("canvas").getContext("2d");
        const read = () => {
          const s = getComputedStyle(el);
          c.clearRect(0, 0, 1, 1); c.fillStyle = s.backgroundColor; c.fillRect(0, 0, 1, 1);
          return { cover: c.getImageData(0, 0, 1, 1).data[3] / 255, blur: s.backdropFilter || s.webkitBackdropFilter || "none" };
        };
        const root = document.documentElement, was = root.hasAttribute("data-no-frost");
        root.removeAttribute("data-no-frost"); const on = read();
        root.setAttribute("data-no-frost", ""); const off = read();
        root.toggleAttribute("data-no-frost", was);
        return { on, off };
      });
      assert.ok(glass.on.cover < 0.65 && /blur\((2\d|3\d)px\)/.test(glass.on.blur), `${ename}: A001 the enlarged bird is not glass over a picture: ${JSON.stringify(glass)}`);
      assert.ok(glass.off.cover > 0.9 && glass.off.blur === "none", `${ename}: A001 without blur the page shows through the enlarged bird: ${JSON.stringify(glass)}`);
      await pf.locator("#replay .rp-full").press("Escape");
      await pf.waitForFunction(() => !document.getElementById("replay").classList.contains("rp-big"));

      // B17: Clicking a contributor's GitHub/X name link inside sandbox="allow-scripts"
      // forwards url.open to the Magpie parent window instead of being silently dropped.
      const extLink = frame.locator("#dev_0320 .cw-who a[target='_blank']");
      const expectedHref = await extLink.getAttribute("href");
      assert.equal(expectedHref, "https://github.com/zedtarget",
        `${ename}: expected GitHub profile link, got ${expectedHref}`);
      const urlOpenPromise = page.evaluate(() => new Promise((resolve) => {
        const onMsg = (ev) => {
          if (ev.data && ev.data.magpie === 1 && ev.data.method === "url.open") {
            window.removeEventListener("message", onMsg);
            resolve(ev.data.params?.url || "");
          }
        };
        window.addEventListener("message", onMsg);
      }));
      await extLink.click();
      const openedUrl = await urlOpenPromise;
      assert.equal(openedUrl, expectedHref, `${ename}: url.open payload mismatch`);

      // B11: Clicking「贡献卡组」opens in-frame /cards/ with visible Back button + WebGL deck, and Back returns to wall with query params intact
      await frame.locator("#cardsLink").click();
      await pf.waitForURL(/\/cards\//, { timeout: 8000 });
      await frame.locator("#dkBack").waitFor({ state: "visible", timeout: 8000 });
      await frame.locator(".dk-modes:not([hidden])").waitFor({ state: "visible", timeout: 10000 });
      const cardsInfo = await pf.evaluate(() => ({
        url: location.href,
        origin: window.origin,
        dkOn: document.documentElement.classList.contains("dk-on"),
        backText: document.getElementById("dkBackLabel")?.textContent?.trim(),
        backHref: document.getElementById("dkBack")?.getAttribute("href"),
        modes: [...document.querySelectorAll(".dk-modes button")].map((b) => b.textContent.trim()),
      }));
      assert.equal(cardsInfo.origin, "null", `${ename}: cards expected opaque sandbox origin`);
      assert.equal(cardsInfo.dkOn, true, `${ename}: deck WebGL did not initialize`);
      assert.equal(cardsInfo.backText, "返回贡献墙", `${ename}: unexpected back button label: ${cardsInfo.backText}`);
      assert.deepEqual(cardsInfo.modes, ["翻阅", "卡夹", "铺开", "星河"]);
      assert.ok(cardsInfo.backHref.includes("theme=dark") && cardsInfo.backHref.includes("lang=zh") && cardsInfo.backHref.includes("wall=1"),
        `${ename}: back link lost query params: ${cardsInfo.backHref}`);

      // The cards are set in their own serif: both weights load in the sandbox's opaque origin
      const serif = await pf.evaluate(async () => {
        await window.magpieCard.fonts;
        return [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.status}`).sort();
      });
      assert.deepEqual(serif, ["Newsreader 300 loaded", "Newsreader 400 loaded"], `${ename}: the cards' serif didn't load: ${serif}`);

      // B16: wait for initial book layout to settle, then verify book -> sky blooms radially from exact centre (0, 0)
      await pf.waitForFunction(() => {
        const d = window.__deck;
        if (!d || !d.S) return false;
        let vis = 0;
        for (let i = 0; i < d.S.length; i++) if (d.S[i] > 0.03) vis++;
        return vis > 0 && vis <= 45;
      }, null, { timeout: 8000 });
      const bookToSky = await pf.evaluate(() => new Promise((resolve) => {
        const d = window.__deck;
        const btn = document.querySelector('.dk-modes button[data-m="sky"]');
        const samples = [];
        const t0 = performance.now();
        btn.click();
        function step() {
          const dt = performance.now() - t0;
          let sx = 0, sz = 0, cnt = 0;
          for (let i = 0; i < d.S.length; i++) {
            if (d.S[i] > 0.03) { sx += d.P[i].x; sz += d.P[i].z; cnt++; }
          }
          if (cnt >= 50 && cnt <= d.S.length - 30) {
            samples.push({ t: Math.round(dt), cnt, meanX: +(sx / cnt).toFixed(3), meanZ: +(sz / cnt).toFixed(3) });
          }
          if (dt < 1700) requestAnimationFrame(step);
          else resolve({ samples, finalVisible: cnt });
        }
        requestAnimationFrame(step);
      }));
      assert.ok(bookToSky.samples.length >= 2, `${ename}: expected mid-bloom samples, got ${JSON.stringify(bookToSky)}`);
      const maxSkyX = Math.max(...bookToSky.samples.map((s) => Math.abs(s.meanX)));
      assert.ok(bookToSky.finalVisible > 100, `${ename}: sky cards did not appear: ${JSON.stringify(bookToSky)}`);
      assert.ok(maxSkyX < 0.1, `${ename}: book->sky expanded off-centre (max|meanX|=${maxSkyX}): ${JSON.stringify(bookToSky.samples)}`);

      // B12: sky -> book transition inside embedded /cards/ runs smoothly without stalling
      const skyToBook = await pf.evaluate(() => new Promise((resolve) => {
        const btn = document.querySelector('.dk-modes button[data-m="book"]');
        const dts = [];
        let last = performance.now();
        const start = last;
        btn.click();
        function step(now) {
          dts.push(now - last);
          last = now;
          if (now - start < 900) requestAnimationFrame(step);
          else resolve({ frames: dts.length, maxMs: Math.round(Math.max(...dts) * 10) / 10 });
        }
        requestAnimationFrame(step);
      }));
      assert.ok(skyToBook.frames >= 10 && skyToBook.maxMs < 250,
        `${ename}: sky->book transition stalled: ${JSON.stringify(skyToBook)}`);

      // B21: card sound starts OFF by default, emits nothing while OFF, persists ON across page reload via /api/prefs, and fires distinct card foley for page/take/flip/drop/spread/fold
      const sndBtn = frame.locator("#dkSound");
      await sndBtn.waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await sndBtn.getAttribute("aria-pressed"), "false", `${ename}: B21 sound should default OFF`);
      await frame.locator("#dk-gl").focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(120);
      const mutedCount = await pf.evaluate(() => window.__deck.sound.events.length);
      assert.equal(mutedCount, 0, `${ename}: B21 sound fired while muted`);

      // Toggle sound ON and verify persistence across full reload
      await sndBtn.click();
      await pf.waitForFunction(() => document.getElementById("dkSound")?.getAttribute("aria-pressed") === "true", null, { timeout: 3000 });
      await pf.evaluate(() => window.__deck.sound.ready);
      await page.waitForTimeout(120);
      // how loud (chen, #general): a slider right under the button while the pointer is there
      const shut = async (on) => pf.waitForFunction((on) => getComputedStyle(document.querySelector(".dk-vol")).visibility === (on ? "hidden" : "visible"), on, { timeout: 3000 });
      const level = () => pf.evaluate(() => [Number(document.querySelector(".dk-vol input").value), Math.round(window.__deck.sound.volume() * 100), window.__deck.sound.enabled()]);
      const track = async (at) => { const b = await frame.locator(".dk-vol input").boundingBox(); return [b.x + 19 + (b.width - 38) * at, b.y + b.height / 2]; };
      const away = async () => { await page.mouse.move(640, 500); await shut(true); };
      await away();
      assert.deepEqual(await level(), [50, 50, true], `${ename}: a new visitor's volume`);
      await frame.locator(".dk-sound").hover();
      await shut(false);
      await page.waitForTimeout(250);
      const [btn, vol] = [await frame.locator(".dk-sound").boundingBox(), await frame.locator(".dk-vol input").boundingBox()];
      assert.ok(vol.y - btn.y - btn.height >= 0 && vol.y - btn.y - btn.height <= 8 && Math.abs(vol.x + vol.width / 2 - btn.x - btn.width / 2) < 1, `${ename}: the slider isn't under the button: ${JSON.stringify([btn, vol])}`);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${ename}-volume.png` });
      // down to it a pixel at a time, across the gap, and then a drag that leaves it
      for (let y = btn.y + btn.height / 2; y < vol.y + vol.height / 2; y++) await page.mouse.move(btn.x + btn.width / 2, y);
      await shut(false);
      await page.mouse.move(...(await track(0.5)));
      await page.mouse.down();
      await page.mouse.move(...(await track(0.7)), { steps: 5 });
      const [to] = await track(0.8);
      await page.mouse.move(to, vol.y + 160, { steps: 5 });
      await shut(false);
      await page.mouse.up();
      const [shown, kept] = await level();
      assert.ok(Math.abs(shown - 80) <= 2 && kept === shown, `${ename}: dragged to 80%: ${shown}, ${kept}`);
      await away();
      // let go of, the arrow keys turn cards again and leave the volume alone
      const card = () => pf.evaluate(() => document.querySelector(".dk-no").textContent);
      const first = await card();
      await page.keyboard.press("ArrowRight");
      await pf.waitForFunction((n) => document.querySelector(".dk-no").textContent !== n, first, { timeout: 3000 });
      assert.deepEqual(await level(), [shown, shown, true], `${ename}: a card's turn moved the volume`);
      // with the keyboard on the slider they set it, and turn nothing
      const second = await card();
      await frame.locator(".dk-sound").focus();
      await page.keyboard.press("Tab");
      await frame.locator(".dk-vol input").focus(); // WebKit's Tab goes to text boxes only, as the Mac is set
      await shut(false);
      await page.keyboard.press("ArrowRight");
      assert.deepEqual(await level(), [shown + 1, shown + 1, true], `${ename}: the arrow key on the slider`);
      await page.waitForTimeout(300);
      assert.equal(await card(), second, `${ename}: the slider's arrow key turned a card`);
      await pf.evaluate(() => document.activeElement.blur());
      // all the way down is off, and the button brings the level back
      await frame.locator(".dk-sound").hover();
      await shut(false);
      await page.mouse.move(...(await track(0.8)));
      await page.mouse.down();
      await page.mouse.move((await track(0))[0] - 30, vol.y + vol.height / 2, { steps: 5 });
      await page.mouse.up();
      assert.deepEqual([...(await level()).slice(0, 1), (await level())[2], await frame.locator(".dk-sound").getAttribute("aria-pressed")], [0, false, "false"], `${ename}: down at 0`);
      await frame.locator(".dk-sound").click();
      const [back, , on] = await level();
      assert.ok(on && back > 0 && back <= shown + 1, `${ename}: turned on again at ${back}`);
      await pf.evaluate(() => window.__deck.sound.setVolume(0.8, { save: true }));
      await away();
      await pf.waitForFunction(async () => (await (await fetch("../api/prefs")).json()).deckVolume === 0.8, null, { timeout: 3000 });
      // Reload embedded cards page and ensure sound stays ON (cross-version /api/prefs persistence)
      await frame.locator("#dkBack").click();
      await pf.waitForURL((u) => !u.pathname.includes("/cards/"), { timeout: 8000 });
      await frame.locator("#cardsLink").click();
      await pf.waitForURL(/\/cards\//, { timeout: 8000 });
      await frame.locator("#dkSound").waitFor({ state: "visible", timeout: 8000 });
      await pf.waitForFunction(() => document.getElementById("dkSound")?.getAttribute("aria-pressed") === "true", null, { timeout: 5000 });

      assert.deepEqual(await level(), [80, 80, true], `${ename}: the volume wasn't kept across a reload`);

      // Exercise page, spread, fold, take, flip, drop and assert each sound kind fired
      await pf.evaluate(() => { window.__deck.sound.events.length = 0; });
      await frame.locator("#dk-gl").focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(160);
      await frame.locator('.dk-modes button[data-m="spread"]').click();
      await page.waitForTimeout(120);
      await frame.locator('.dk-modes button[data-m="book"]').click();
      await page.waitForTimeout(120);
      await pf.evaluate(() => {
        window.__deck.take(1);
        window.__deck.flip();
        window.__deck.drop();
      });
      const kinds = await pf.evaluate(() => [...new Set(window.__deck.sound.events.map((e) => e.kind))]);
      for (const req of ["page", "spread", "fold", "take", "flip", "drop"]) {
        assert.ok(kinds.includes(req), `${ename}: B21 missing sound event "${req}" in ${JSON.stringify(kinds)}`);
      }
      // Reset the volume and turn sound OFF so second browser engine starts cleanly from default
      await pf.evaluate(() => window.__deck.sound.setVolume(0.5, { save: true }));
      await frame.locator("#dkSound").click();
      await pf.waitForFunction(() => document.getElementById("dkSound")?.getAttribute("aria-pressed") === "false", null, { timeout: 3000 });
      await page.waitForTimeout(100);

      // Click Back button -> returns to Contributors Wall main page and reloads wall + bird cleanly
      await frame.locator("#dkBack").click();
      await pf.waitForURL((u) => !u.pathname.includes("/cards/"), { timeout: 8000 });
      await frame.locator(".cw-virt .cw-list tbody tr").first().waitFor({ timeout: 10000 });
      await frame.locator("#replay:not([hidden])").waitFor({ timeout: 10000 });
      const backUrl = pf.url();
      assert.ok(backUrl.includes("theme=dark") && backUrl.includes("lang=zh") && backUrl.includes("wall=1"),
        `${ename}: returned URL lost params: ${backUrl}`);

      // Verify zero page errors and zero CORS/sandbox console errors
      assert.deepEqual(errors, [], `${ename}: pageerrors: ${errors.join("; ")}`);
      const badConsole = consoleErrors.filter((t) => /cors|sandbox|allow-popups|failed to fetch/i.test(t));
      assert.deepEqual(badConsole, [], `${ename}: CORS/sandbox console errors: ${badConsole.join("; ")}`);

      // Mobile viewport check (360x780, dpr=3): bird silhouette keeps ~1.295 aspect ratio (never 0.5x squished)
      const mCtx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 3 });
      const mPage = await mCtx.newPage();
      await mPage.goto(hostBase + "/", { waitUntil: "load" });
      await mPage.frameLocator("#pf").locator("#replay:not([hidden]) canvas.rp-fx").waitFor({ timeout: 10000 });
      const mPf = mPage.frames().find((f) => f !== mPage.mainFrame());
      const mBounds = await mPf.evaluate(() => window.magpieBird?.bounds?.() || null);
      assert.ok(mBounds && mBounds.h > 0, `${ename}: mobile bird bounds missing`);
      const mRatio = mBounds.w / mBounds.h;
      assert.ok(mRatio >= 1.2 && mRatio <= 1.4, `${ename}: mobile bird aspect ratio distorted (${mRatio.toFixed(3)}): ${JSON.stringify(mBounds)}`);
      await mCtx.close();

      console.log(`PASS ${ename}: B9 CORS + B10 split-pane (${elapsed}ms smooth jump) + B11 /cards/ + Back + B12 sky->book (${skyToBook.frames}f, max ${skyToBook.maxMs}ms) + B13 opaque avatar (${avInfo.bg}) + B16 book->sky center (${bookToSky.samples.length}s, max|x|=${maxSkyX}) + mobile bird ratio (${mRatio.toFixed(3)})`);
      await ctx.close();
    } finally {
      await browser.close();
    }
  }
} finally {
  hostSrv.close();
  await pluginSrv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
