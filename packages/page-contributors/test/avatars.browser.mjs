// The bird's faces (chen on Discord: the outermost ring came too late, HD
// portraits were fetched before anyone zoomed, and none was kept), and the
// list's frosted header over a wallpaper, in Chromium and WebKit.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

const N = 600;
const crcOf = (b) => { let c, r = ~0; for (const x of b) { c = (r ^ x) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; r = c ^ (r >>> 8); } return ~r >>> 0; };
const chunk = (t, d) => { const n = Buffer.alloc(4), c = Buffer.alloc(4), td = Buffer.concat([Buffer.from(t), d]); n.writeUInt32BE(d.length); c.writeUInt32BE(crcOf(td)); return Buffer.concat([n, td, c]); };
function png(size, rgb) {
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: size }, () => Buffer.from(rgb))]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
const LO = png(48, [255, 0, 255]), HD = png(240, [0, 255, 0]);
const people = Array.from({ length: N }, (_, i) => [`Person ${i}`, i % 4 ? `https://avatars.githubusercontent.com/user${i}?s=96` : `https://pbs.twimg.com/profile_images/${i}/pic_bigger.jpg`, `p${i}`]);
const replay = JSON.stringify({ t0: 1750000000, v: Array.from({ length: 60 }, (_, k) => `0.1.${k}`), t: Array.from({ length: 60 }, (_, k) => k * 60), p: people, e: Array.from({ length: 60 }, (_, k) => [k, ...Array.from({ length: 10 }, (_, j) => k * 10 + j)]) });
const wall = JSON.stringify({ r: people.map((p, i) => [p[2], p[0], "", "", "", 1, 2, 0, p[2], [["0.1.2", `change ${i} in words enough to pass well to the right of the header's own labels`], ["0.1.1", `older ${i}`]]]), v: ["", "Discord"], t: [["Builder"], ["贡献者"], ["貢献者"]], p: {} });
const isHd = (u) => /[?&]s=240|_400x400/.test(u);
const isAvatar = (u) => /^https:\/\/(avatars\.githubusercontent|pbs\.twimg)\.com\//.test(u);

// how much of the stage is a colour: the avatars are all one
const share = (page, png, rgb) => page.evaluate(async ({ b64, rgb }) => {
  const im = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
  const c = new OffscreenCanvas(im.width, im.height).getContext("2d");
  c.drawImage(im, 0, 0);
  const d = c.getImageData(0, 0, im.width, im.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - rgb[0]) + Math.abs(d[i + 1] - rgb[1]) + Math.abs(d[i + 2] - rgb[2]) < 90) n++;
  return n / (d.length / 4);
}, { b64: png.toString("base64"), rgb });
// the largest step from one pixel to the next: letters step, frost doesn't
const sharpest = (page, png) => page.evaluate(async (b64) => {
  const im = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
  const c = new OffscreenCanvas(im.width, im.height).getContext("2d");
  c.drawImage(im, 0, 0);
  const d = c.getImageData(0, 0, im.width, im.height).data;
  let most = 0;
  for (let y = 0; y < im.height; y++) for (let x = 1; x < im.width; x++) {
    const i = (y * im.width + x) * 4;
    most = Math.max(most, Math.abs(d[i] - d[i - 4]) + Math.abs(d[i + 1] - d[i - 3]) + Math.abs(d[i + 2] - d[i - 2]));
  }
  return most;
}, png.toString("base64"));
const until = async (what, fn, ms = 20000) => {
  for (const t0 = Date.now(); ;) {
    const got = await fn();
    if (got) return got;
    assert.ok(Date.now() - t0 < ms, what);
    await new Promise((r) => setTimeout(r, 100));
  }
};

// the faces on their way when the server closed are still being saved
const gone = (dir) => () => { try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; } };

for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch(ename === "chromium" ? { channel: "chromium" } : {});
  const probe = await (await browser.newContext()).newPage();
  const open = async ({ kept = true, reduced = false, ua } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-avatars-")), up = [], out = [];
    const srv = await startServer({
      cacheDir: dir, options: { port: 0, siteUrl: "https://example.test" },
      fetchImpl: async (url) => {
        if (url.endsWith("/replay.json")) return new Response(replay);
        if (url.endsWith("/wall.json")) return new Response(wall);
        if (!isAvatar(url)) return new Response("not found", { status: 404 });
        up.push(url);
        return new Response(isHd(url) ? HD : LO);
      },
    });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, reducedMotion: reduced ? "reduce" : "no-preference", userAgent: ua });
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await ctx.route((u) => isAvatar(String(u)), (r) => { const u = r.request().url(); out.push(u); return r.fulfill({ status: 200, contentType: "image/png", body: isHd(u) ? HD : LO }); });
    if (!kept) await ctx.route("**/api/avatars", (r) => r.fulfill({ status: 502, body: "" }));
    await page.goto(`http://127.0.0.1:${srv.port}/?theme=dark&lang=en&wall=1`, { waitUntil: "load" });
    await page.locator("#replay:not([hidden]) canvas.rp-fx").waitFor({ timeout: 10000 });
    return { page, up, out, errors, close: async () => { await ctx.close(); await srv.close(); await until("the cache goes", gone(dir)); } };
  };
  const stageShare = async (page, rgb) => share(probe, await page.locator("#replay .rp-stage").screenshot(), rgb);
  try {
    // Everyone's face is asked for at the start, not as the bird reaches it,
    // and small; no portrait while the bird builds.
    for (const kept of [true, false]) {
      const at = `${ename}, ${kept ? "kept by the server" : "from GitHub and X themselves"}`;
      const p = await open({ kept });
      const asked = kept ? p.up : p.out;
      await p.page.waitForFunction(() => document.querySelector("#replay .rp-ver")?.textContent, null, { timeout: 10000 });
      await until(`${at}: every face is asked for at the start (${asked.length} of ${N})`, () => asked.length >= N, 4000);
      const sizes = asked.filter((u) => /[?&]s=48\b|_normal/.test(u)).length;
      assert.equal(sizes, N - 32, `${at}: all but the first 32 are small pictures`);
      await p.page.waitForTimeout(1500);
      assert.deepEqual([...p.up, ...p.out].filter(isHd), [], `${at}: no portrait before the reader zooms`);
      assert.equal((kept ? p.out : p.up).length, 0, `${at}: nothing is fetched twice`);
      assert.deepEqual(p.errors, [], at);
      await p.close();
    }
    // The faces that came are the ones drawn, and a zoom brings portraits
    // through the server, which keeps them.
    {
      const p = await open({ reduced: true });
      await until(`${ename}: the bird is made of the avatars`, async () => (await stageShare(p.page, [255, 0, 255])) > .1);
      const box = await p.page.locator("#replay .rp-stage").boundingBox();
      await p.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let k = 0; k < 8; k++) { await p.page.mouse.wheel(0, -120); await p.page.waitForTimeout(40); }
      await until(`${ename}: a zoom draws portraits`, async () => (await stageShare(p.page, [0, 255, 0])) > .1);
      assert.ok(p.up.some(isHd), `${ename}: portraits come through the server`);
      assert.deepEqual(p.out, [], `${ename}: and none past it`);
      assert.deepEqual(p.errors, [], ename);

      // The rows go beneath the header, which is frosted glass, not a slab
      const head = await p.page.evaluate(async () => {
        const sc = document.querySelector(".cw-scroll"), h = document.querySelector(".cw-head-wrap");
        const first = document.querySelector(".cw-list tbody tr").getBoundingClientRect().top - h.getBoundingClientRect().bottom;
        sc.scrollTop = 400;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const b = h.getBoundingClientRect(), under = document.elementsFromPoint(b.left + 60, b.top + b.height / 2);
        const alpha = (e) => { const m = getComputedStyle(e).backgroundColor.match(/(?:,\s*|\/\s*)([\d.]+)\)$/); return m && /rgba|\//.test(getComputedStyle(e).backgroundColor) ? Number(m[1]) : 1; };
        const cs = getComputedStyle(h);
        return { first, row: under.some((e) => e.closest(".cw-list tr")), top: under.some((e) => e.closest(".cw-head-wrap")), clear: (1 - alpha(h)) * (1 - alpha(h.querySelector("th"))), blur: cs.backdropFilter || cs.webkitBackdropFilter || "" };
      });
      assert.ok(Math.abs(head.first) <= 1, `${ename}: unscrolled, the first row starts under the header (${head.first})`);
      assert.ok(head.row && head.top, `${ename}: rows go beneath the header: ${JSON.stringify(head)}`);
      assert.ok(head.clear >= .4, `${ename}: the wallpaper shows through the header: ${JSON.stringify(head)}`);
      assert.match(head.blur, /blur\((1[6-9]|2\d)px\)/, `${ename}: and what is behind it is blurred`);
      // the last row still scrolls clear of the list's end
      const end = await p.page.evaluate(async () => {
        const sc = document.querySelector(".cw-scroll");
        for (let k = 0; k < 6; k++) { sc.scrollTop = sc.scrollHeight; await new Promise((r) => setTimeout(r, 80)); }
        const last = document.getElementById("p599")?.getBoundingClientRect(), b = sc.getBoundingClientRect(), t = document.querySelector(".cw-thumb").getBoundingClientRect(), r = document.querySelector(".cw-rail").getBoundingClientRect();
        return { gap: last ? b.bottom - last.bottom : null, thumb: r.bottom - t.bottom };
      });
      assert.ok(end.gap !== null && Math.abs(end.gap) <= 1.5 && Math.abs(end.thumb) <= 1, `${ename}: the last row ends the list, the thumb its rail: ${JSON.stringify(end)}`);
      await p.close();
    }

    // Where no backdrop blur is drawn, magpie's window on Linux, the bar is
    // opaque; Chrome and Firefox on Linux draw it.
    for (const [ua, solid] of [
      ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", true],
      ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", false],
      ["Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0", false],
    ]) {
      const p = await open({ ua });
      const bar = await p.page.evaluate(() => { const c = getComputedStyle(document.querySelector(".cw-head-wrap")); return { bg: c.backgroundColor, blur: c.backdropFilter || c.webkitBackdropFilter || "none" }; });
      const clear = /rgba|\//.test(bar.bg);
      assert.ok(solid ? !clear && bar.blur === "none" : clear && /blur/.test(bar.blur), `${ename} as ${ua}: the header is ${solid ? "opaque" : "frosted"}: ${JSON.stringify(bar)}`);
      await p.close();
    }

    // Drawn as magpie shows it, framed over a wallpaper on a 2x screen: no
    // letter of a row can be made out in the bar, at any point of its way under
    // it. Playwright's WebKit leaves backdrop blurs out of a screenshot, so it
    // isn't asked here (looked at in a WKWebView window instead).
    if (ename === "chromium") {
      const p = await open();
      const src = new URL(p.page.url());
      src.searchParams.set("wall", "1");
      src.searchParams.set("theme", "dark");
      src.searchParams.set("tokens", Buffer.from(JSON.stringify({ pane: "rgba(35,35,39,.6)" })).toString("base64"));
      const host = http.createServer((_, res) => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><meta name="color-scheme" content="dark"><style>html,body{margin:0;height:100%;overflow:hidden}body{background:radial-gradient(circle at 25% 30%,#c9a66b 34%,#2f4a5c 34.2%)}iframe{border:0;width:100%;height:100%}</style><iframe sandbox="allow-scripts" src="${src.href.replace(/&/g, "&amp;")}"></iframe>`);
      });
      await new Promise((ok) => host.listen(0, "127.0.0.1", ok));
      // A browser at 2x of its own: a page's deviceScaleFactor leaves a frame of
      // another origin at 1x. Not the headless shell, whose software compositor
      // draws the rows sharp over their own blur.
      const screen = await chromium.launch({ channel: "chromium", args: ["--force-device-scale-factor=2"] });
      const win = await screen.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark" });
      await win.goto(`http://localhost:${host.address().port}/`);
      const frame = await until("chromium: the framed page", () => win.frames()[1]);
      await frame.locator(".cw-list tbody tr").first().waitFor();
      const strip = () => frame.evaluate(() => {
        const b = document.querySelector(".cw-head-wrap").getBoundingClientRect(), g = document.createRange();
        g.selectNodeContents(document.querySelector(".cw-head-wrap th:last-child"));
        const x = g.getBoundingClientRect().right + 12;
        return { x, y: b.top + 2, width: b.right - 24 - x, height: b.height - 4 };
      });
      let bar = 0, below = 0;
      for (let k = 0; k < 10; k++) {
        await frame.evaluate((y) => { document.querySelector(".cw-scroll").scrollTop = y; }, 400 + k * 13);
        await win.waitForTimeout(60);
        const at = await strip();
        bar = Math.max(bar, await sharpest(probe, await win.screenshot({ clip: at })));
        below = Math.max(below, await sharpest(probe, await win.screenshot({ clip: { ...at, y: at.y + at.height + 8, height: 60 } })));
      }
      assert.ok(below > 150, `the rows' letters are there to be seen below the bar (${below})`);
      assert.ok(bar <= 12, `chromium: letters show through the header: a step of ${bar} (${below} in the rows)`);
      await screen.close();
      host.close();
      await p.close();
    }
    console.log(`ok ${ename}`);
  } finally {
    await browser.close();
  }
}
