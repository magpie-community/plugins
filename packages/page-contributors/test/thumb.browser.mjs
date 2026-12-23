// The wall's scroll bar thumb stays under the pointer while it is dragged
// (chen on Discord: 右侧的竖直滚动条拖动时不跟手), in magpie's sandboxed frame:
// at 1280 the list scrolls in its own pane beside the bird, at 390 the frame
// scrolls. The list is virtualized, its height estimated until rows are
// measured; held, the list keeps its height and no row is anchored, so the
// thumb stays on the pointer; let go, the list's own height comes back
// below the screen, the rows on it unmoved. The pane's own thumb is dragged
// in both engines. Where the frame scrolls, Chromium drags a real (classic,
// styled) scroll bar thumb; WebKit tells the page nothing of a press on a
// scroll bar, so there the drag is the scrolls it makes. A wheel scroll
// still anchors the rows on screen. zh dark over a wallpaper, en light.
//   NODE_PATH=<playwright's node_modules> node test/thumb.browser.mjs
// WALL_JS names an older ui/wall.js to see it fail.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

// 3,000 people whose rows are taller or shorter than the wall's estimate:
// some changes have long lines that wrap, so measuring rows moves the list
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const rows = Array.from({ length: 3000 }, (_, i) => {
  const n = 1 + Math.floor(rnd() * rnd() * 14);
  const items = Array.from({ length: Math.min(n, 3) }, (_, j) => ["0.1." + (100 + (i % 50)), (j % 3 === 0 ? "a change that says a lot about what it fixed and why, ".repeat(1 + Math.floor(rnd() * 4)) : "a fix") + ` ${i}.${j}`]);
  return [`p${i}`, `Person ${i}`, `person${i}`, "", "", 0, n, -1, `p${i}`, items];
});
const wallPayload = JSON.stringify({ r: rows, v: [""], t: [[], [], []], p: {} });
const fakeFetch = async (url) => {
  if (url.endsWith("/contributors/wall.json")) return new Response(wallPayload, { status: 200, headers: { "content-type": "application/json" } });
  return new Response("not found", { status: 404 });
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-thumb-"));
const svc = await startServer({ cacheDir: tmp, options: { port: 0, siteUrl: "https://example.test" }, fetchImpl: fakeFetch });
const svcBase = `http://127.0.0.1:${svc.port}/`;
const wallJs = process.env.WALL_JS ? fs.readFileSync(process.env.WALL_JS) : null;

// the window: the page framed as magpie frames it, a picture behind it in dark
const WALL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#2f4a5c"/><circle cx="40" cy="30" r="34" fill="#c9a66b"/></svg>`;
const win = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/wall.svg") { res.writeHead(200, { "content-type": "image/svg+xml" }); res.end(WALL_SVG); return; }
  const dark = u.searchParams.get("dark") === "1";
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta name="color-scheme" content="${dark ? "dark" : "light"}"><style>html,body{margin:0;height:100%;overflow:hidden}body{background:${dark ? "#111 url(/wall.svg) center/cover" : "#f4f4f6"}}iframe{border:0;width:100%;height:100%;display:block}</style><iframe sandbox="allow-scripts" src="${u.searchParams.get("src")}"></iframe>`);
});
await new Promise((ok) => win.listen(0, "127.0.0.1", ok));
const winBase = `http://localhost:${win.address().port}/`;

// the scroller: the list's pane, or the frame's page
const state = (f) => f.evaluate(() => {
  const w = document.querySelector(".cw-scroll");
  const ov = getComputedStyle(w).overflowY;
  const pane = (ov === "auto" || ov === "scroll") && w.clientHeight > 0 && w.clientHeight < innerHeight - 8;
  const el = pane ? w : document.documentElement;
  const b = pane ? w.getBoundingClientRect() : { left: 0, top: 0 };
  // the pane draws its own bar (0.1.8): its thumb's middle
  const t = pane ? document.querySelector(".cw-thumb").getBoundingClientRect() : null;
  const thumb = t && { x: t.left + t.width / 2, y: t.top + t.height / 2 };
  return { pane, y: el.scrollTop, sh: el.scrollHeight, ch: el.clientHeight, cw: el.clientWidth, left: b.left + el.clientLeft, top: b.top + el.clientTop, thumb };
});
const scrollTo = (f, frac) => f.evaluate((frac) => {
  const w = document.querySelector(".cw-scroll");
  const ov = getComputedStyle(w).overflowY;
  const el = (ov === "auto" || ov === "scroll") && w.clientHeight < innerHeight - 8 ? w : document.documentElement;
  el.scrollTop = Math.round(frac * (el.scrollHeight - el.clientHeight));
}, frac);
// a row on screen, and where it is
const aRow = (f) => f.evaluate(() => {
  const w = document.querySelector(".cw-wrap").getBoundingClientRect();
  const top = Math.max(0, w.top) + 120;
  for (const tr of document.querySelectorAll(".cw-virt tbody tr[id]")) {
    const r = tr.getBoundingClientRect();
    if (r.top >= top) return { id: tr.id, top: Math.round(r.top) };
  }
  return null;
});
const rowTop = (f, id) => f.evaluate((id) => { const e = document.getElementById(id); return e ? Math.round(e.getBoundingClientRect().top) : null; }, id);

let fails = 0, runs = 0;
try {
  for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
    // headless Chromium hides scroll bars unless asked
    const browser = await engine.launch(ename === "chromium" ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {});
    for (const width of [1280, 390]) for (const [lang, dark] of [["zh", true], ["en", false]]) {
      const name = `${ename} ${width} ${lang} ${dark ? "dark+wallpaper" : "light"}`;
      runs++;
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: dark ? "dark" : "light" });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      if (wallJs) await page.route(svcBase + "wall.js", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: wallJs.toString() }));
      try {
        const src = svcBase + `?theme=${dark ? "dark" : "light"}&lang=${lang}${dark ? "&wall=1" : ""}`;
        await page.goto(winBase + "?dark=" + (dark ? 1 : 0) + "&src=" + encodeURIComponent(src));
        const f = await (await page.waitForSelector("iframe")).contentFrame();
        await f.waitForSelector(".cw-virt tbody tr[id]", { timeout: 15000 });
        // a classic scroll bar Chromium draws and lets a mouse drag
        await f.addStyleTag({ content: "::-webkit-scrollbar{width:14px;background:#ddd}::-webkit-scrollbar-thumb{background:#777;min-height:24px}" });
        await page.waitForTimeout(400);
        const s0 = await state(f);
        assert.equal(s0.pane, width >= 900, `${name}: the list ${s0.pane ? "has" : "hasn't"} its own pane`);
        assert.ok(s0.sh > 100000, `${name}: the wall is only ${s0.sh}px`);
        const drift = [];
        if (ename === "chromium" || s0.thumb) {
          assert.ok(s0.pane || s0.cw < width, `${name}: no classic scroll bar`);
          const thumbAt = (s) => { if (s.thumb) return s.thumb.y; const th = Math.max(24, s.ch * s.ch / s.sh); return s.top + th / 2 + (s.y / (s.sh - s.ch)) * (s.ch - th); };
          const x = s0.thumb ? s0.thumb.x : s0.left + s0.cw + 7, y0 = thumbAt(s0);
          await page.mouse.move(x, y0);
          await page.mouse.down();
          // a sweep down a third of the track, then slowly, half a pixel at
          // a time, as a hand looking for a name does
          const track = [...Array.from({ length: 12 }, (_, i) => y0 + (s0.ch / 3) * (i + 1) / 12), ...Array.from({ length: 40 }, (_, i) => y0 + s0.ch / 3 + (i + 1) / 2)];
          for (const [i, py] of track.entries()) {
            await page.mouse.move(x, py);
            await page.waitForTimeout(32);
            const s = await state(f);
            drift.push({ i, sh: s.sh - s0.sh, at: +(thumbAt(s) - py).toFixed(1) });
          }
          assert.ok((await state(f)).y > s0.y + 1000, `${name}: the drag didn't take the thumb`);
          const before = await aRow(f);
          await page.mouse.up();
          await page.waitForTimeout(150);
          { const t = await rowTop(f, before.id); assert.ok(t !== null && Math.abs(t - before.top) <= 1, `${name}: the rows moved by ${t === null ? "?" : t - before.top}px when the thumb was let go`); }
        } else {
          // two thirds down: let go by the list's end, a list shorter than
          // its estimate has to come up (there is less of it below)
          for (let i = 1; i <= 30; i++) {
            await scrollTo(f, i / 45);
            await page.waitForTimeout(40);
            const s = await state(f);
            drift.push({ i, sh: s.sh - s0.sh, at: 0 });
          }
          const before = await aRow(f);
          await page.waitForTimeout(450);
          { const t = await rowTop(f, before.id); assert.ok(t !== null && Math.abs(t - before.top) <= 1, `${name}: the rows moved by ${t === null ? "?" : t - before.top}px when the scrolling stopped`); }
        }
        // a few pixels of rounding over 400,000; the thumb (24px and more)
        // within 5px of the pointer (the frame moves it in whole pixels)
        const moved = drift.filter((d) => Math.abs(d.sh) > 8 || Math.abs(d.at) > 5);
        assert.equal(moved.length, 0, `${name}: the list's height changed under the held thumb, or the thumb left the pointer: ${JSON.stringify(moved.slice(0, 6))}`);

        // a wheel scrolling up through rows not yet measured keeps the row on screen still
        await scrollTo(f, 0.6);
        await page.waitForTimeout(500);
        const anchored = await aRow(f);
        const s1 = await state(f);
        await page.mouse.move(s1.left + Math.min(s1.cw, width) / 2, 400);
        for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(60); }
        await page.waitForTimeout(500);
        const after = await rowTop(f, anchored.id);
        assert.ok(after !== null && Math.abs(after - anchored.top - 360) <= 2, `${name}: the wheel moved the row on screen by ${after === null ? "?" : after - anchored.top}px, not 360`);
        assert.deepEqual(errors, [], `${name}: page errors`);
        console.log(`ok   ${name}`);
      } catch (e) {
        fails++;
        console.log(`FAIL ${name}: ${String(e.message || e).split("\n").slice(0, 6).join(" ")}`);
      }
      await ctx.close();
    }
    await browser.close();
  }
} finally {
  await svc.close();
  win.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${runs - fails}/${runs} passed`);
process.exit(fails ? 1 : 0);
