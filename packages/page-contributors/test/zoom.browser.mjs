// A contributor's picture opens large (chen on Discord, B007): a click on one
// in the list shows it in the middle of the page, from the host's largest
// copy, and a click or Escape puts it back. A letter avatar, one whose picture
// never loaded and the rest of the row still find them in the bird. Chromium
// and WebKit, wide and narrow, in the light, in the dark and with less motion.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

// a flat square png of one colour, so what is on screen says which file it is
function png(size, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
const SMALL = png(64, [40, 90, 200]), LARGE = png(460, [220, 120, 40]);

// [id, name, gh, xpicHandle, xpic, via, n, title, keys, lines]
const who = [
  ["ann", "Ann", "ann", ""], ["bo", "Bo", "", "123/abc_normal.jpg"], ["cy", "Cy", "", ""],
  ["dee", "Dee", "deleted", ""], ["eve", "Eve", "slowbig", ""],
  ...Array.from({ length: 40 }, (_, i) => [`p${i}`, `Person ${i}`, "", ""]),
];
const wall = JSON.stringify({
  r: who.map(([id, name, gh, xpic], i) => [id, name, gh, xpic && "bo", xpic, 1, 100 - i, 0, id, [["0.1.1", `change ${i}`]]]),
  v: ["", "Discord"], t: [["Builder"], ["贡献者"], ["貢献者"]], p: {},
});

for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  if (process.env.BROWSER && process.env.BROWSER !== ename) continue;
  const browser = await engine.launch(ename === "chromium" ? { channel: "chromium" } : {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-zoom-"));
  const srv = await startServer({
    cacheDir: dir, options: { port: 0, siteUrl: "https://example.test" },
    fetchImpl: async (url) => (url.endsWith("/wall.json") ? new Response(wall) : new Response("not found", { status: 404 })),
  });
  try {
    for (const [width, theme, motion] of [[1280, "light", "no-preference"], [1280, "dark", "reduce"], [420, "dark", "no-preference"]]) {
      const at = `${ename} ${width} ${theme} ${motion}`;
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: motion });
      const asked = [];
      const image = (route) => {
        const url = route.request().url();
        asked.push(url);
        const big = /[?&]s=460$|_400x400\.jpg$/.test(url);
        if (url.includes("/deleted") || (big && url.includes("/slowbig"))) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({ status: 200, contentType: "image/png", body: big ? LARGE : SMALL });
      };
      await ctx.route("https://avatars.githubusercontent.com/**", image);
      await ctx.route("https://pbs.twimg.com/**", image);
      const page = await ctx.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (x) => errors.push(String(x)));
      await page.goto(`http://127.0.0.1:${srv.port}/?theme=${theme}&lang=zh`);
      await page.locator("#ann img.cw-av").waitFor();
      await page.locator("#dee span.cw-av").waitFor();
      await page.evaluate(() => {
        window.__shown = [];
        window.magpieBird = { has: () => true, show: (id) => window.__shown.push(id) };
      });
      const shown = () => page.evaluate(() => window.__shown.splice(0));
      const look = () => page.evaluate(() => {
        const d = document.querySelector("dialog.cw-zoom"), p = d?.querySelector(".cw-zoom-pic"), r = p?.getBoundingClientRect();
        const lg = d?.querySelector(".lg"), sm = d?.querySelector(".sm");
        return d && {
          x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height,
          large: !!lg && lg.complete && lg.naturalWidth, largeOn: lg && getComputedStyle(lg).opacity, small: !!sm,
          label: d.getAttribute("aria-label"), still: d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
          top: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest("dialog") === d,
          scroll: [scrollY, document.querySelector(".cw-scroll")?.scrollTop || 0].join(),
        };
      });
      const settled = async () => { await page.waitForFunction(() => { const d = document.querySelector("dialog.cw-zoom"); return d && d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); }); return look(); };
      const closed = () => page.waitForFunction(() => !document.querySelector("dialog.cw-zoom"));
      const middle = (s, what) => {
        const side = Math.min(320, 0.72 * Math.min(width, 800));
        assert.ok(Math.abs(s.x - width / 2) < 1 && Math.abs(s.y - 400) < 1, `${at}: ${what}: in the middle: ${JSON.stringify(s)}`);
        assert.ok(Math.abs(s.w - side) < 1 && Math.abs(s.h - side) < 1, `${at}: ${what}: ${side}px large: ${JSON.stringify(s)}`);
        assert.ok(s.top, `${at}: ${what}: over everything else`);
      };

      for (const [id, name, url, close] of [
        ["ann", "Ann", "https://avatars.githubusercontent.com/ann?s=460", () => page.keyboard.press("Escape")],
        ["bo", "Bo", "https://pbs.twimg.com/profile_images/123/abc_400x400.jpg", () => page.mouse.click(8, 8)],
      ]) {
        const before = await page.locator(`#${id} img.cw-av`).boundingBox();
        await page.locator(`#${id} img.cw-av`).click();
        assert.ok(await look(), `${at}: a click on ${name}'s picture opens it large`);
        await page.waitForFunction(() => { const i = document.querySelector("dialog.cw-zoom .lg.on"); return i && getComputedStyle(i).opacity === "1"; });
        const s = await settled();
        middle(s, name);
        assert.equal(s.large, 460, `${at}: ${name}: the large copy is what shows`);
        assert.equal(s.label, name, at);
        assert.ok(asked.includes(url), `${at}: ${name}: asked for ${url}: ${asked.join(" ")}`);
        assert.deepEqual(await shown(), [], `${at}: ${name}: the bird isn't asked for them`);
        await page.mouse.move(width / 2, 700);
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(120);
        assert.equal((await look()).scroll, s.scroll, `${at}: the page stays where it is under it`);
        if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `zoom-${ename}-${width}-${theme}-${id}.png`) });
        await close();
        await closed();
        const back = await page.locator(`#${id} img.cw-av`).evaluate((i) => ({ y: i.getBoundingClientRect().top, vis: getComputedStyle(i).visibility }));
        assert.deepEqual(back, { y: before.y, vis: "visible" }, `${at}: ${name}: back in the list as it was`);
      }

      // the large copy can't be had: the small one stays, as large
      await page.locator("#eve img.cw-av").click();
      await page.waitForFunction(() => { const d = document.querySelector("dialog.cw-zoom"); return d && !d.querySelector(".lg"); });
      const s = await settled();
      middle(s, "no large copy");
      assert.ok(s.small, `${at}: the small one stands in`);
      // a second press while it is already going changes nothing
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await closed();
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#eve img.cw-av")).visibility), "visible", at);

      // letters, a picture that never loaded, and beside the picture
      await page.locator("#cy span.cw-av").click();
      await page.locator("#dee span.cw-av").click();
      await page.locator("#ann .cw-via, #ann .cw-t").first().click();
      assert.deepEqual(await shown(), ["cy", "dee", "ann"], `${at}: still found in the bird`);
      assert.equal(await look(), null, `${at}: nothing opens large for them`);
      assert.deepEqual(errors, [], at);
      await ctx.close();
      console.log(`ok ${at}`);
    }
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
