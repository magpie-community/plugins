// plugins#2113: the All card fits only at a size too small to read, so the
// reader zooms it in, Ctrl or ⌘ with the wheel, a pinch, or a double-click,
// around the point under the pointer, and scrolls or drags it about; a
// double-click or zooming back out shows it whole again. A plain wheel still
// scrolls, the bitmap copied or saved is untouched, and another span or day
// is shown whole.
// Drives the real page in Chromium and WebKit against a stub bridge.
// Run: NODE_PATH=<playwright's node_modules> node zoom.gui.mjs
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const page_dir = join(import.meta.dirname, "page")

const bridge = `
window.magpie = {
  ready: Promise.resolve({ lang: "en", dark: false, wall: false }),
  onTheme() {},
  read: async (name, p) => {
    const today = "2026-12-06", date = p.date || today
    const days = []
    for (let i = 0; i < 90; i++) days.push({ date: new Date(Date.parse(today) - i * 864e5).toISOString().slice(0, 10), calls: 3 + i, tokens: 2000 + i, cost: 0.5 + i / 10 })
    // a long span: eight agents of five models each, the most a card lists
    const agents = Array.from({ length: p.from ? 8 : 1 }, (_, a) => ({ id: "agent" + a, name: "Agent " + a, icon: "", cost: 9 - a, models: Array.from({ length: 5 }, (_, m) => ({ model: "model-" + a + "-" + m, icon: "", cost: 5 - m })) }))
    return { date, today, from: p.from, calls: 500, errors: 0, input: 10, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 40, unpriced: 0, cacheUnknown: 0, agents, days: p.from ? days : days.slice(0, 2), icons: {}, currency: "usd", rate: 7 }
  },
  options: { get: async () => null, set: async () => {} },
  image: { copy: async () => {}, save: async () => ({}) },
};`

await (async () => {
  let bad = 0
  const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) bad++ }
  for (const [name, type] of [["chromium", chromium], ["webkit", webkit]]) {
    const browser = await type.launch()
    const p = await browser.newPage({ viewport: { width: 900, height: 700 } })
    const errs = []
    p.on("pageerror", (e) => errs.push(String(e)))
    await p.route("**/*", (r) => {
      const u = new URL(r.request().url())
      if (u.pathname.endsWith("/_magpie/bridge.js")) return r.fulfill({ contentType: "text/javascript", body: bridge })
      const f = join(page_dir, u.pathname.replace(/^\/day\//, ""))
      if (!existsSync(f)) return r.fulfill({ status: 404, body: "" })
      const ct = f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html"
      r.fulfill({ contentType: ct, body: readFileSync(f) })
    })
    await p.goto("http://day.test/day/index.html")
    await p.waitForFunction(() => document.getElementById("date-text").textContent !== "…")
    await p.click('[data-span="all"]')
    // the All card, height-bound
    await p.waitForFunction(() => { const c = document.getElementById("card"); return c.height > c.width * 2.5 })
    await p.waitForTimeout(100)
    const look = () => p.evaluate(() => {
      const c = document.getElementById("card"), m = document.querySelector("main"), r = c.getBoundingClientRect(), mr = m.getBoundingClientRect()
      return { mw: m.clientWidth, w: r.width, h: r.height, left: r.left, top: r.top, bw: c.width, bh: c.height, zoomed: m.classList.contains("zoomed"), st: m.scrollTop, sl: m.scrollLeft, mh: mr.height, mb: mr.bottom, page: document.scrollingElement.scrollHeight, inner: innerHeight, cursor: getComputedStyle(c).cursor }
    })
    // the fraction of the card under (x, y)
    const at = (l, x, y) => [(x - l.left) / l.w, (y - l.top) / l.h]
    const wheel = (x, y, dy, mods) => p.evaluate(([x, y, dy, mods]) => {
      document.getElementById("card").dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaY: dy, bubbles: true, cancelable: true, ...mods }))
    }, [x, y, dy, mods])

    const fit = await look()
    ok(fit.h <= 700 - 60 && !fit.zoomed && fit.cursor === "zoom-in", `${name}: the All card fits whole, unzoomed (${fit.w.toFixed(0)}×${fit.h.toFixed(0)}, ${fit.cursor}, page ${fit.page}/${fit.inner})`)
    const tag = (l) => `${l.w.toFixed(0)}×${l.h.toFixed(0)} scroll ${l.sl.toFixed(0)},${l.st.toFixed(0)} page ${l.page}/${l.inner}`
    // the point under the pointer stays put: up and down always, across too
    // once the card is wider than its window (narrower, it is centred)
    const kept = (a, b, l) => Math.abs(a[1] - b[1]) * l.h < 2 && (l.w <= l.mw + 1 || Math.abs(a[0] - b[0]) * l.w < 2)

    // a plain wheel is not a zoom
    const cx = fit.left + fit.w * 0.3, cy = fit.top + fit.h * 0.6
    await p.mouse.move(cx, cy)
    await p.mouse.wheel(0, -200)
    await p.waitForTimeout(150)
    ok((await look()).w === fit.w, `${name}: a plain wheel leaves the card's size alone`)

    // Ctrl with the wheel, at a point: it grows around that point
    const before = at(fit, cx, cy)
    for (let i = 0; i < 4; i++) await wheel(cx, cy, -100, { ctrlKey: true })
    const z1 = await look()
    const after = at(z1, cx, cy)
    ok(z1.zoomed && z1.w > fit.w * 1.8, `${name}: Ctrl and the wheel zoom in (${tag(z1)})`)
    ok(kept(before, after, z1), `${name}: the point under the pointer stays put (${before.map((v) => v.toFixed(4))} → ${after.map((v) => v.toFixed(4))})`)
    ok(z1.bw === fit.bw && z1.bh === fit.bh, `${name}: the bitmap copied and saved is unchanged (${z1.bw}×${z1.bh})`)
    ok(z1.page <= z1.inner + 1 && z1.mb <= 700, `${name}: the page itself doesn't scroll; the card's window ends in it (${z1.page} ≤ ${z1.inner}, bottom ${z1.mb.toFixed(0)})`)
    ok(z1.cursor === "grab", `${name}: a zoomed card can be grabbed (${z1.cursor})`)

    // a plain wheel scrolls the zoomed card, and leaves its size
    await p.mouse.move(cx, cy)
    await p.mouse.wheel(0, 300)
    await p.waitForFunction((st) => document.querySelector("main").scrollTop > st, z1.st, { timeout: 3000 }).catch(() => {})
    const s1 = await look()
    ok(s1.st > z1.st && s1.w === z1.w, `${name}: a plain wheel scrolls the zoomed card (${z1.st.toFixed(0)} → ${s1.st.toFixed(0)})`)

    // dragged about, once WebKit's smooth wheel scroll has come to rest
    await p.waitForFunction(() => new Promise((ok) => { const m = document.querySelector("main"), a = m.scrollTop; setTimeout(() => ok(m.scrollTop === a), 300) }))
    const s2 = await look()
    await p.evaluate(() => { window.moves = []; document.getElementById("card").addEventListener("pointermove", (e) => window.moves.push(Math.round(e.clientY))) })
    await p.mouse.move(cx, cy)
    await p.mouse.down()
    await p.mouse.move(cx + 40, cy + 120, { steps: 4 })
    await p.mouse.up()
    const d1 = await look()
    ok(Math.abs(s2.st - d1.st - 120) < 2 && d1.sl === 0, `${name}: dragging moves the card under the pointer (${tag(s2)} → ${tag(d1)}, moves ${await p.evaluate(() => window.moves.join(","))})`)

    // ⌘ with the wheel zooms too, and as far in as three times the card's width
    for (let i = 0; i < 30; i++) await wheel(cx, cy, -200, { metaKey: true })
    const most = await look()
    const own = await p.evaluate(() => Number(document.getElementById("card").style.aspectRatio.split("/")[0]))
    ok(Math.abs(most.w - own * 3) <= 1, `${name}: ⌘ zooms, up to three times the card's own width (${most.w.toFixed(0)} vs ${own * 3})`)
    // wider than its window, a zoom out keeps the point across too
    const m0 = at(most, cx, cy)
    await wheel(cx, cy, 150, { ctrlKey: true })
    const less = await look()
    ok(less.w < most.w && less.w > less.mw && kept(m0, at(less, cx, cy), less), `${name}: wider than its window, the point stays put across too (${m0.map((v) => v.toFixed(4))} → ${at(less, cx, cy).map((v) => v.toFixed(4))}, ${tag(less)})`)

    // zoomed out past the whole card: whole again
    for (let i = 0; i < 40; i++) await wheel(cx, cy, 200, { ctrlKey: true })
    const out = await look()
    ok(!out.zoomed && out.w === fit.w && out.page === fit.page, `${name}: zooming out stops at the whole card (${tag(out)})`)

    // a double-click reads it at its own width at least twice the fit, and back
    await p.mouse.dblclick(cx, cy)
    const dz = await look()
    const dAfter = at(dz, cx, cy)
    ok(dz.zoomed && dz.w >= Math.max(fit.w * 2, own) - 1, `${name}: a double-click zooms in (${tag(dz)})`)
    ok(kept(before, dAfter, dz), `${name}: around the point double-clicked (${before.map((v) => v.toFixed(4))} → ${dAfter.map((v) => v.toFixed(4))})`)
    await p.mouse.dblclick(cx, cy)
    const back = await look()
    ok(!back.zoomed && back.w === fit.w, `${name}: a second double-click shows it whole (${tag(back)})`)

    // WebKit's pinch
    if (name === "webkit") {
      await p.evaluate(([x, y]) => {
        const m = document.querySelector("main")
        const ev = (t, scale) => { const e = new UIEvent(t, { bubbles: true, cancelable: true }); Object.defineProperties(e, { scale: { value: scale }, clientX: { value: x }, clientY: { value: y } }); m.dispatchEvent(e) }
        ev("gesturestart", 1); ev("gesturechange", 1.5); ev("gesturechange", 2.5); ev("gestureend", 2.5)
      }, [cx, cy])
      const g = await look()
      ok(g.zoomed && Math.abs(g.w - fit.w * 2.5) <= 1, `${name}: a pinch zooms (${tag(g)})`)
    } else await p.mouse.dblclick(cx, cy)

    // the window resized: still zoomed, by the same amount over the new fit
    await p.evaluate(() => { document.querySelector("main").scrollTop = 300 })
    const z2 = await look()
    await p.setViewportSize({ width: 900, height: 560 })
    await p.waitForTimeout(150)
    const r2 = await look()
    ok(r2.zoomed && r2.mb <= 560 && r2.page <= r2.inner + 1 && r2.st === z2.st && r2.w === z2.w, `${name}: a resize keeps the zoom and where it was scrolled (${tag(z2)} → ${tag(r2)})`)
    // and so does a status line coming and going under the bar
    await p.evaluate(() => { document.getElementById("status").textContent = "a line\nand more"; document.getElementById("status").style.minHeight = "3em" })
    await p.waitForTimeout(100)
    const st2 = await look()
    ok(st2.zoomed && st2.st === z2.st && st2.page <= st2.inner + 1, `${name}: a taller status keeps where it was scrolled (${tag(st2)})`)
    await p.evaluate(() => { document.getElementById("status").textContent = ""; document.getElementById("status").style.minHeight = "" })
    await p.setViewportSize({ width: 900, height: 700 })
    await p.waitForTimeout(150)

    // another span is another card, shown whole
    await p.click('[data-span="month"]')
    await p.waitForFunction(() => !document.querySelector("main").classList.contains("zoomed"), null, { timeout: 3000 }).catch(() => {})
    const mo = await look()
    ok(!mo.zoomed && mo.page === fit.page && mo.w === fit.w, `${name}: another span is shown whole (${tag(mo)})`)

    // a narrow window: zoom still works, the window onto the card is the column
    await p.setViewportSize({ width: 380, height: 640 })
    await p.click('[data-span="all"]')
    await p.waitForTimeout(250)
    const n0 = await look()
    await wheel(n0.left + n0.w / 2, n0.top + 40, -300, { ctrlKey: true })
    const n1 = await look()
    const mw = await p.evaluate(() => document.querySelector("main").getBoundingClientRect().width)
    ok(n1.zoomed && n1.w > n0.w && mw <= 380 && (await p.evaluate(() => document.scrollingElement.scrollWidth)) <= 380, `${name}: narrow, the zoomed card stays inside its window (${tag(n1)}, window ${mw.toFixed(0)})`)

    ok(errs.length === 0, `${name}: no page errors ${errs.join(";")}`)
    await browser.close()
  }
  console.log(bad ? `${bad} failed` : "all ok")
  process.exit(bad ? 1 : 0)
})()
