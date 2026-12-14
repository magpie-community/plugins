// Over the picture magpie draws behind its pages, the toolbar (Day, Week,
// Month, All; the day's arrows and date; Background, Copy image, Save PNG)
// lets the picture through, as magpie's own controls do, and its menus stay
// opaque (Antony Starr on Discord: every control was an opaque dark block).
// The toolbar takes magpie's --magpie-pane, see-through then; with no
// picture, or a magpie too old to send it, it is the card as before.
// Drives the real page in Chromium and WebKit, light and dark, against a
// stub bridge that paints the root as magpie's pagebridge.js does.
// Run: NODE_PATH=<playwright's node_modules> node toolbar-pane.gui.mjs
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const page_dir = join(import.meta.dirname, "page")
// the tokens magpie sends, dark and light; pane is a .view's --card, which
// wallCSS mixes to 40% over a picture
const LOOK = {
  dark: { bg: "#1a1a1e", card: "#232327", line: "#34343a", fg: "#ececf1", muted: "#9a9aa2" },
  light: { bg: "#f5f5f7", card: "#ffffff", line: "#e5e5ea", fg: "#1d1d1f", muted: "#6e6e73" },
}
const bridge = (theme, wall, pane) => `
(() => {
  const t = ${JSON.stringify(LOOK[theme])}, root = document.documentElement;
  root.dataset.theme = ${JSON.stringify(theme)};
  root.toggleAttribute("data-magpie-wall", ${wall});
  for (const [k, v] of Object.entries(t)) root.style.setProperty("--magpie-" + k, v);
  ${pane ? `root.style.setProperty("--magpie-pane", ${wall ? '"color-mix(in srgb, " + t.card + " 40%, transparent)"' : "t.card"});` : ""}
  if (${wall}) { const s = document.createElement("style"); s.textContent = "html, html > body { background: transparent !important; }"; document.head.append(s); }
})();
window.magpie = {
  ready: Promise.resolve({ lang: "en", dark: ${theme === "dark"}, wall: ${wall} }),
  onTheme() {},
  read: async (name, p) => {
    const today = "2026-12-06", date = p.date || today;
    return { date, today, from: p.from, calls: 1, errors: 0, input: 10, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 1, unpriced: 0, cacheUnknown: 0, agents: [], days: [{ date: today, calls: 1, tokens: 20, cost: 1 }, { date: "2026-12-05", calls: 1, tokens: 20, cost: 1 }], icons: {}, currency: "usd", rate: 7 };
  },
  options: { get: async () => null, set: async () => {} },
  image: { copy: async () => {}, save: async () => ({}) },
};`

// a computed colour's alpha: rgba(r, g, b, a), or color(srgb r g b / a)
// from a color-mix; 1 when it has none
const ALPHA = `(c) => { const m = c.match(/\\/\\s*([\\d.]+)\\s*\\)$/) || c.match(/^rgba\\([^,]+,[^,]+,[^,]+,\\s*([\\d.]+)\\)$/); return m ? Number(m[1]) : 1 }`

await (async () => {
  let bad = 0
  const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) bad++ }
  for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
    const browser = await type.launch()
    for (const theme of ["dark", "light"]) for (const [wall, pane] of [[true, true], [false, true], [false, false]]) {
      const p = await browser.newPage()
      const errs = []
      p.on("pageerror", (e) => errs.push(String(e)))
      await p.route("**/*", (r) => {
        const u = new URL(r.request().url())
        if (u.pathname.endsWith("/_magpie/bridge.js")) return r.fulfill({ contentType: "text/javascript", body: bridge(theme, wall, pane) })
        const f = join(page_dir, u.pathname.replace(/^\/day\//, ""))
        if (!existsSync(f)) return r.fulfill({ status: 404, body: "" })
        const ct = f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html"
        r.fulfill({ contentType: ct, body: readFileSync(f) })
      })
      await p.goto("http://day.test/day/index.html")
      await p.waitForFunction(() => document.getElementById("date-text").textContent !== "…")
      const tag = `${name} ${theme} ${wall ? "picture" : pane ? "no picture" : "older magpie"}`
      const look = () => p.evaluate((src) => {
        const alpha = eval(src), bg = (e) => getComputedStyle(e).backgroundColor
        return {
          toolbar: ["#spans", "#prev", "#date", "#next", "#today", "#bg", "#copy", "#save"].map((s) => [s, alpha(bg(document.querySelector(s)))]),
          thumb: alpha(bg(document.querySelector('#spans [aria-checked="true"]'))),
          card: bg(document.querySelector("#copy")),
        }
      }, ALPHA)
      const l = await look()
      if (wall) {
        ok(l.toolbar.every(([, a]) => a < 0.9), `${tag}: the toolbar lets the picture through ${JSON.stringify(l.toolbar)}`)
        ok(theme === "light" ? l.thumb === 1 : l.thumb < 0.5, `${tag}: the picked span is magpie's own thumb (${l.thumb})`)
      } else {
        ok(l.toolbar.every(([, a]) => a === 1), `${tag}: the toolbar is the card ${JSON.stringify(l.toolbar)}`)
        ok(l.card === (theme === "dark" ? "rgb(35, 35, 39)" : "rgb(255, 255, 255)"), `${tag}: a button is the card (${l.card})`)
      }
      // the menus over the page stay opaque
      await p.click("#date")
      await p.waitForSelector("#menu:not([hidden]) li")
      ok(await p.evaluate((src) => eval(src)(getComputedStyle(document.getElementById("menu")).backgroundColor), ALPHA) === 1, `${tag}: the day menu is opaque`)
      await p.keyboard.press("Escape")
      await p.click("#bg")
      await p.waitForSelector("#bg-pop:not([hidden])")
      ok(await p.evaluate((src) => eval(src)(getComputedStyle(document.getElementById("bg-pop")).backgroundColor), ALPHA) === 1, `${tag}: the background menu is opaque`)
      ok(errs.length === 0, `${tag}: no page errors ${errs.join(";")}`)
      await p.close()
    }
    await browser.close()
  }
  console.log(bad ? `${bad} failed` : "all ok")
  process.exit(bad ? 1 : 0)
})()
