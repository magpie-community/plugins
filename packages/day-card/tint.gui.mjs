// Teal's two colours (cxzlw on Discord): with teal picked, the Background
// menu shows two colour inputs; a colour picked there paints the card's
// gradient, its swatch and the button's chip, is kept in the options, and
// a button takes teal back to its own colours. Another backdrop hides them.
// Drives the real page in Chromium and WebKit, in every language and at a
// narrow width, against a stub bridge.
// Run: NODE_PATH=<playwright's node_modules> node tint.gui.mjs
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const page_dir = join(import.meta.dirname, "page")
const bridge = (lang) => `
window.__sets = [];
window.magpie = {
  ready: Promise.resolve({ lang: ${JSON.stringify(lang)}, dark: false }),
  onTheme() {},
  read: async () => ({ date: "2026-11-09", today: "2026-11-09", calls: 1, errors: 0, input: 10, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 1, unpriced: 0, cacheUnknown: 0, agents: [], days: [{ date: "2026-11-09", calls: 1, tokens: 20, cost: 1 }], icons: {}, currency: "usd", rate: 7 }),
  options: { get: async () => null, set: async (o) => { window.__sets.push(o); } },
  image: { copy: async () => {}, save: async () => ({}) },
};`;
const words = { en: "First colour", zh: "第一个颜色", "zh-TW": "第一個顏色", ja: "1 つ目の色", de: "Erste Farbe" };
// the colour at a canvas's top-left corner
const corner = (id) => (p) => p.evaluate((id) => {
  const c = document.getElementById(id);
  const d = c.getContext("2d").getImageData(2, 2, 1, 1).data;
  return [d[0], d[1], d[2]];
}, id);
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 40);
const set = (p, id, v) => p.evaluate(([id, v]) => {
  const e = document.getElementById(id);
  e.value = v;
  e.dispatchEvent(new Event("input", { bubbles: true }));
}, [id, v]);
await (async () => {
  let bad = 0;
  const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) bad++; };
  for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
    const browser = await type.launch();
    for (const width of [1200, 420]) for (const lang of Object.keys(words)) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 } });
      const p = await ctx.newPage();
      const errs = [];
      p.on("pageerror", (e) => errs.push(String(e)));
      await p.route("**/*", (r) => {
        const u = new URL(r.request().url());
        if (u.pathname.endsWith("/_magpie/bridge.js")) return r.fulfill({ contentType: "text/javascript", body: bridge(lang) });
        const f = join(page_dir, u.pathname.replace(/^\/day\//, ""));
        if (!existsSync(f)) return r.fulfill({ status: 404, body: "" });
        const ct = f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html";
        r.fulfill({ contentType: ct, body: readFileSync(f) });
      });
      await p.goto("http://day.test/day/index.html");
      await p.waitForFunction(() => document.getElementById("card").width > 100);
      await p.click("#bg");
      await p.waitForSelector('.sw[data-bg="teal"] canvas');
      const tag = `${name} ${width} ${lang}`;
      ok(await p.locator("#from").isVisible() && await p.locator("#to").isVisible(), `${tag}: two colour inputs with teal`);
      ok((await p.locator("#from").getAttribute("aria-label")) === words[lang], `${tag}: named ${words[lang]}`);
      ok(!(await p.locator("#tint-reset").isVisible()), `${tag}: no reset in teal's own colours`);
      ok((await p.locator("#from").inputValue()) === "#1dd8d1", `${tag}: the input shows teal's own first colour`);
      const pb = await p.locator("#bg-pop").boundingBox();
      ok(pb.x >= 0 && pb.x + pb.width <= width, `${tag}: menu within the page`);
      const card0 = await corner("card")(p);
      ok(near(card0, [0x1d, 0xd8, 0xd1]), `${tag}: card starts teal ${card0}`);
      await set(p, "from", "#ff0080");
      await set(p, "to", "#4010c0");
      await p.waitForFunction(() => { const d = document.getElementById("card").getContext("2d").getImageData(2, 2, 1, 1).data; return d[0] > 200 && d[1] < 80; }, null, { timeout: 3000 }).catch(() => {});
      const card1 = await corner("card")(p);
      ok(near(card1, [0xff, 0x00, 0x80]), `${tag}: card drawn in the picked colour ${card1}`);
      const sw = await p.locator('.sw[data-bg="teal"] canvas').evaluate((c) => { const d = c.getContext("2d").getImageData(2, 2, 1, 1).data; return [d[0], d[1], d[2]]; });
      ok(near(sw, [0xff, 0x00, 0x80]), `${tag}: teal's swatch drawn again ${sw}`);
      const chip = await corner("bg-chip")(p);
      // 14px: its gradient is already well on the way to the second colour
      ok(!near(chip, [0x1d, 0xd8, 0xd1]) && chip[0] > 150 && chip[1] < 60, `${tag}: the button's chip too ${chip}`);
      ok(await p.locator("#tint-reset").isVisible(), `${tag}: reset shown once changed`);
      await p.waitForFunction(() => window.__sets.length > 0, null, { timeout: 4000 });
      const saved = await p.evaluate(() => window.__sets.at(-1));
      ok(saved.bg === "teal" && saved.from === "#ff0080" && saved.to === "#4010c0", `${tag}: kept ${JSON.stringify(saved)}`);
      if (lang === "zh" && width === 1200) await p.screenshot({ path: join(process.env.SHOTS || ".", `tint-${name}.png`) });
      await p.click("#tint-reset");
      ok((await p.locator("#from").inputValue()) === "#1dd8d1" && (await p.locator("#to").inputValue()) === "#92ecc6", `${tag}: reset gives teal's own colours`);
      ok(!(await p.locator("#tint-reset").isVisible()), `${tag}: reset hidden again`);
      ok(near(await corner("card")(p), [0x1d, 0xd8, 0xd1]), `${tag}: card teal again`);
      ok(!(await p.locator("#bg-pop").evaluate((e) => e.hidden)), `${tag}: menu stays open after reset`);
      await p.click('.sw[data-bg="kraft"]');
      ok(!(await p.locator("#from").isVisible()), `${tag}: no colour inputs with another backdrop`);
      ok(errs.length === 0, `${tag}: no page errors ${errs.join(";")}`);
      await ctx.close();
    }
    await browser.close();
  }
  console.log(bad ? `${bad} failed` : "all ok");
  process.exit(bad ? 1 : 0);
})();
