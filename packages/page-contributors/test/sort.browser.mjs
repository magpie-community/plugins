// The list's order (chen on Discord): most contributions, newest or A to Z,
// kept across versions; and the way to the wall on the website. In Chromium
// and WebKit.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startServer } from "../lib/server.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");

// The wall's own order is most contributions first. 300 more people than are
// on screen at once, so the list is the one that draws only what is in view.
const names = ["Zoe", "赵一", "alice", "钱二", "42nd", "Bob", "阿三", "@carol"];
const N = 300;
const people = Array.from({ length: N }, (_, i) => ({ id: `p${i}`, name: names[i] || `m${String(i).padStart(3, "0")}`, n: N - i }));
const wall = JSON.stringify({ r: people.map((p) => [p.id, p.name, "", "", "", 1, p.n, 0, p.id, [["0.1.2", "a change"]]]), v: ["", "Discord"], t: [["Builder"], ["贡献者"], ["貢献者"]], p: {} });
// The bird's people in the order they came, and a release at a time who was
// in it: Bob is in the newest, 赵一 in the one before, alice in both of two.
const e = [[0, ...people.map((_, i) => i)], [1, 2], [2, 2, 1], [3, 5]];
const replay = JSON.stringify({ t0: 1750000000, v: ["0.1.0", "0.1.1", "0.1.2", "0.1.3"], t: [0, 60, 120, 180], p: people.map((p) => [p.name, "", p.id]), e });

const want = {
  count: ["Zoe", "赵一", "alice", "钱二", "42nd", "Bob", "阿三", "@carol"],
  time: ["Bob", "赵一", "alice", "Zoe", "钱二", "42nd", "阿三", "@carol"],
  zh: ["阿三", "钱二", "赵一", "alice", "Bob", "@carol", "m008"],
  en: ["alice", "Bob", "@carol", "m008"],
};
const words = {
  zh: ["官网", "https://usemagpie.ai/docs/zh/contributors", "排序", ["贡献数量", "贡献时间", "A~Z"]],
  "zh-TW": ["官網", "https://usemagpie.ai/docs/zh/contributors", "排序", ["貢獻數量", "貢獻時間", "A~Z"]],
  ja: ["公式サイト", "https://usemagpie.ai/docs/ja/contributors", "並べ替え", ["貢献の多い順", "新しい順", "A–Z"]],
  en: ["Website", "https://usemagpie.ai/docs/contributors", "Sort", ["Most contributions", "Newest first", "A–Z"]],
};

for (const [ename, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  if (process.env.BROWSER && process.env.BROWSER !== ename) continue;
  const browser = await engine.launch(ename === "chromium" ? { channel: "chromium" } : {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-contrib-sort-"));
  let timeline = true;
  const serve = () => startServer({
    cacheDir: dir, options: { port: 0, siteUrl: "https://example.test" },
    fetchImpl: async (url) => (url.endsWith("/replay.json") && timeline ? new Response(replay) : url.endsWith("/wall.json") ? new Response(wall) : new Response("not found", { status: 404 })),
  });
  let srv = await serve();
  const errors = [];
  const open = async (lang, width = 1280) => {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (x) => errors.push(String(x)));
    await page.goto(`http://127.0.0.1:${srv.port}/?theme=dark&lang=${lang}`);
    await page.locator(".cw-sort").waitFor();
    await page.locator(".cw-list tbody tr").first().waitFor();
    return { page, close: () => ctx.close() };
  };
  const top = (page, n = 8) => page.locator(".cw-list tbody tr").evaluateAll((trs, k) => trs.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).slice(0, k).map((tr) => tr.querySelector(".cw-who-name").textContent.trim().split("\n")[0]), n);
  const isTop = async (page, list, what) => {
    let got;
    for (const t0 = Date.now(); Date.now() - t0 < 10000; await page.waitForTimeout(50)) {
      got = await top(page, list.length);
      if (got.every((g, i) => g.includes(list[i]))) return;
    }
    assert.deepEqual(got, list, `${ename}: ${what}`);
  };
  const pick = async (page, kind) => {
    await page.locator(".cw-sort").click();
    await page.locator(`.cw-menu [data-sort="${kind}"]`).click();
    await page.locator(".cw-menu").waitFor({ state: "detached" });
  };
  const kept = async () => (await (await fetch(`http://127.0.0.1:${srv.port}/api/prefs`)).json()).wallSort;
  const until = async (fn, what) => {
    for (const t0 = Date.now(); !(await fn()); await new Promise((r) => setTimeout(r, 50))) assert.ok(Date.now() - t0 < 10000, `${ename}: ${what}`);
  };
  try {
    // The words, the way to the website and where both stand, in each
    // language, wide and narrow.
    for (const [lang, [site, href, sort, sorts]] of Object.entries(words)) {
      for (const width of [1280, 420]) {
        const at = `${ename} ${lang} ${width}`;
        const { page, close } = await open(lang, width);
        const a = page.locator("#siteLink");
        assert.deepEqual([await a.textContent(), await a.getAttribute("href"), await a.getAttribute("target")], [site, href, "_blank"], at);
        const [s, c] = [await a.boundingBox(), await page.locator("#cardsLink").boundingBox()];
        assert.ok(s.x + s.width <= c.x && Math.abs(s.y - c.y) < 1, `${at}: left of the cards`);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(over <= 0, `${at}: nothing past the side (${over})`);
        const btn = page.locator(".cw-sort");
        assert.equal(await btn.textContent(), sort, at);
        assert.equal(await btn.getAttribute("title"), `${sort}: ${sorts[0]}`, at);
        assert.equal(await btn.locator("span").isVisible(), width > 640 && lang.startsWith("zh"), `${at}: the word, where it fits`);
        const fits = await btn.evaluate((b) => {
          const th = b.closest("th"), r = b.getBoundingClientRect(), n = th.querySelector(".cw-th-t").getBoundingClientRect(), t = th.getBoundingClientRect();
          return { after: r.left >= n.right, line: Math.abs((r.top + r.bottom) / 2 - (n.top + n.bottom) / 2) < 1.5, inside: r.right <= t.right + 0.5 };
        });
        assert.deepEqual(fits, { after: true, line: true, inside: true }, `${at}: beside the column's name, on its line and in its column`);
        await btn.click();
        const items = page.locator(".cw-menu button");
        assert.deepEqual(await items.allTextContents(), sorts, at);
        assert.deepEqual(await items.evaluateAll((l) => l.map((x) => x.getAttribute("aria-checked"))), ["true", "false", "false"], at);
        const m = await page.locator(".cw-menu").boundingBox();
        assert.ok(m.x >= 0 && m.x + m.width <= width, `${at}: the menu is on the page`);
        if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `sort-${ename}-${lang}-${width}.png`) });
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".cw-menu").count(), 0, `${at}: Escape closes it`);
        await close();
      }
    }
    assert.equal(await kept(), "count", "looking changes nothing");

    let { page, close } = await open("zh");
    await isTop(page, want.count, "opens with the most contributions first");
    // by keyboard: opens on the one in use, and Enter picks
    await page.locator(".cw-sort").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await isTop(page, want.time, "the newest contribution first");
    assert.equal(await page.locator(".cw-menu").count(), 0, `${ename}: picking closes the menu`);
    await until(async () => (await kept()) === "time", "the order is kept");
    await pick(page, "name");
    await isTop(page, want.zh, "Chinese by pinyin, then the rest A to Z");
    // a search keeps the order, and clearing it brings it back
    await page.locator(".cw-find input").fill("o");
    await isTop(page, ["Bob", "@carol", "Zoe"], "a search is in the order picked");
    await page.locator(".cw-find input").fill("");
    await isTop(page, want.zh, "the order is back with the whole list");
    // a contributor picked in the bird is found where the order has them
    assert.equal(await page.evaluate(() => window.__magpieWallFocus("p0", { smooth: false })), true);
    await until(() => page.evaluate(() => {
      const r = document.getElementById("p0")?.getBoundingClientRect(), s = document.querySelector(".cw-scroll").getBoundingClientRect();
      return !!r && r.top >= s.top && r.bottom <= s.bottom;
    }), "Zoe, last by name, is brought into view");
    await until(async () => (await kept()) === "name", "the order is kept");
    await close();

    // A new version of the plugin is a new server on the same folder.
    await srv.close();
    srv = await serve();
    ({ page, close } = await open("en"));
    await isTop(page, want.en, "opens in the order kept, and in English by letter first");
    await close();

    // With no timeline to order by, the list and the menu stay as they were.
    await srv.close();
    for (const f of fs.readdirSync(dir)) if (/replay/.test(f)) fs.rmSync(path.join(dir, f));
    timeline = false;
    srv = await serve();
    ({ page, close } = await open("en"));
    await isTop(page, want.en, "A to Z");
    await pick(page, "time");
    await page.waitForTimeout(500);
    await isTop(page, want.en, "still A to Z");
    await page.locator(".cw-sort").click();
    assert.equal(await page.locator('.cw-menu [data-sort="name"]').getAttribute("aria-checked"), "true", ename);
    assert.equal(await kept(), "name", ename);
    await close();
    assert.deepEqual(errors, [], ename);
    console.log(`ok ${ename}`);
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
