// Whose contributions are on screen stays said (chen on Discord, B005): with a
// long list opened, the contributor's cell stays at the top beside the list's
// pill while the list scrolls by, and the next contributor pushes it off. The
// site's table is read by the wheel, wide and narrow, in Chromium and WebKit.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

const lines = (n) => Array.from({ length: n }, (_, i) => [`0.1.${n - i}`, `change ${i}: a line long enough to say what was done and for whom`]);
const people = Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}`, n: i === 0 ? 90 : i === 1 ? 70 : 1 }));
const wall = JSON.stringify({ r: people.map((p) => [p.id, p.name, "", "", 0, 1, p.n, 0, p.id, lines(p.n)]), v: ["", "Discord"], t: [["Builder"], ["贡献者"], ["貢献者"]], p: {} });

for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  if (process.env.BROWSER && process.env.BROWSER !== ename) continue;
  const browser = await engine.launch(ename === "chromium" ? { channel: "chromium" } : {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-stick-"));
  const srv = await startServer({
    cacheDir: dir, options: { port: 0, siteUrl: "https://example.test" },
    fetchImpl: async (url) => (url.endsWith("/wall.json") ? new Response(wall) : new Response("not found", { status: 404 })),
  });
  try {
    for (const width of [1280, 700, 420]) {
      const at = `${ename} ${width}`;
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (x) => errors.push(String(x)));
      await page.goto(`http://127.0.0.1:${srv.port}/?theme=dark&lang=zh`);
      await page.locator("#p0 details > summary").click();
      await page.waitForFunction(() => document.querySelectorAll("#p0 li").length === 90);
      const look = () => page.evaluate(() => {
        const r = (s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b && { top: b.top, bottom: b.bottom }; };
        const head = r(".cw-head-wrap"), inPane = innerWidth >= 900;
        return { edge: inPane ? head.bottom : 0, row: r("#p0"), who: r("#p0 .cw-who"), pill: r("#p0 details > summary"), next: r("#p1 .cw-who"), nextRow: r("#p1") };
      });
      // the wheel, a step at a time, till done says so
      const wheel = async (dy, done, what) => {
        let s = await look();
        for (let i = 0; i < 400 && !done(s); i++) {
          await page.mouse.move(width / 2, 600);
          await page.mouse.wheel(0, dy);
          await page.waitForTimeout(20);
          s = await look();
        }
        assert.ok(done(s), `${at}: never came to ${what}: ${JSON.stringify(s)}`);
        await page.waitForTimeout(150);
        return look();
      };
      const say = (s) => JSON.stringify(s, (k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v));
      let s = await look();
      assert.ok(Math.abs(s.who.top - s.row.top - 8) < 1, `${at}: at its own place while its row is in view: ${say(s)}`);
      s = await wheel(120, (x) => x.row.top < x.edge - 500, "the middle of the list");
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `stick-${ename}-${width}.png`) });
      assert.ok(Math.abs(s.who.top - s.edge - 4) < 1, `${at}: who it is stays at the top, not scrolled off with the row: ${say(s)}`);
      assert.ok(Math.abs(s.who.top - s.pill.top) < 1, `${at}: level with the list's pill: ${say(s)}`);
      s = await wheel(12, (x) => x.row.bottom < x.edge + 40, "the list's end");
      assert.ok(s.who.bottom <= s.row.bottom + 0.5, `${at}: pushed off by the next contributor, never over them: ${say(s)}`);
      assert.ok(s.next.top >= s.row.bottom, `${at}: the next contributor under it: ${say(s)}`);
      s = await wheel(12, (x) => !x.row || x.row.bottom < x.edge - 10, "past the row");
      if (s.who) assert.ok(s.who.bottom < s.edge, `${at}: gone with its row: ${say(s)}`);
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
