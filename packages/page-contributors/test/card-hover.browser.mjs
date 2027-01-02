// A row's card link goes with the pointer (chen on Discord): every row the
// pointer had passed over kept its link shown. And in a narrow window, where
// the link is a line of its own, it isn't cut off. In Chromium and WebKit.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

const names = ["alice", "Bob", "赵一", "Dora"];
const people = Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, name: names[i] || `m${i}`, n: 300 - i }));
const wall = JSON.stringify({ r: people.map((p) => [p.id, p.name, "", "", "", 1, p.n, 0, p.id, [["0.1.2", "a change"]]]), v: ["", "Discord"], t: [["Builder"], ["贡献者"], ["Builder"]], k: "x", h: "x" });

for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch(ename === "chromium" ? { channel: "chromium" } : {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-card-"));
  const srv = await startServer({
    cacheDir: dir, options: { port: 0, siteUrl: "https://example.test" },
    fetchImpl: async (url) => (url.endsWith("/wall.json") ? new Response(wall) : new Response("not found", { status: 404 })),
  });
  try {
    for (const [lang, width] of [["zh", 1280], ["en", 1280], ["zh", 420]]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(15000);
      await page.goto(`http://127.0.0.1:${srv.port}/?theme=dark&lang=${lang}`);
      const row = (id) => page.locator(`.cw-list tr[id="${id}"]`);
      await row("p0").waitFor();
      const shown = () => page.locator(".cw-via + .cw-card").evaluateAll((as) => as.filter((a) => getComputedStyle(a).opacity !== "0").map((a) => a.closest("tr").id));
      const at = `${ename} ${lang} ${width}`;
      for (const id of ["p0", "p1", "p2"]) {
        await row(id).locator(".cw-via").hover();
        assert.deepEqual(await shown(), [id], `${at}: pointing at ${id}`);
      }
      // off the list, each of the three has its link and none is shown
      await page.mouse.move(1, 1);
      assert.equal(await page.locator(".cw-via + .cw-card").count(), 3, at);
      assert.deepEqual(await shown(), [], `${at}: the pointer has left the list`);
      // the keyboard still reaches it
      await row("p1").locator(".cw-card").focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      if (ename === "chromium") assert.deepEqual(await shown(), ["p1"], `${at}: the keyboard is on p1's link`);
      await page.evaluate(() => document.activeElement.blur());
      // a search's rows: the same
      await page.locator(".cw-find input").fill("bob");
      await page.waitForFunction(() => document.querySelectorAll(".cw-list tbody tr[id]:not([hidden])").length === 1);
      await page.mouse.move(1, 1);
      assert.deepEqual(await shown(), [], `${at}: a search's row, the pointer elsewhere`);
      await row("p1").locator(".cw-card").click();
      await page.waitForURL(/\/cards\/.*#p1$/);
      await page.close();
    }
    // no pointer to hover with: a tapped row keeps its link
    if (ename === "chromium") {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${srv.port}/?theme=dark&lang=zh`);
      await page.locator('.cw-list tr[id="p0"] .cw-via').tap();
      assert.equal(await page.locator('.cw-list tr[id="p0"] .cw-card').evaluate((a) => getComputedStyle(a).opacity), "1", "touch");
      await ctx.close();
    }
    console.log(`ok ${ename}`);
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
