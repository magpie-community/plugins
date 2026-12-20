// The conversation over magpie's wallpaper (chen on Discord: the message
// area was too see-through, the picture behind it busy under the text).
// With a picture behind the window's pages (?wall=1, the window's pane
// token see-through at 40%), the conversation column (.main) gets a fill
// that hides most of the picture, while the conversations list keeps the
// pane; without a picture nothing changes (.main has no fill of its own).
// A frame can't blur the window's picture (backdrop-filter sees only the
// frame), so it is the fill's opacity that does it. Chromium and WebKit,
// dark and light, wide and narrow.
// Run: NODE_PATH=<playwright's node_modules> node wall-fill.gui.mjs [shots-dir]
import { createServer } from "node:http"
import { readFileSync, existsSync, mkdirSync } from "node:fs"
import { join, extname } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const shots = process.argv[2] || ""
if (shots) mkdirSync(shots, { recursive: true })
const root = join(import.meta.dirname, "chat")
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }
const models = [{ id: "p/model", name: "Model", provider: "p", efforts: [] }]
const WALL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#2f4a5c"/><circle cx="40" cy="30" r="34" fill="#e8c98a"/><rect x="70" y="50" width="90" height="50" fill="#5b7f4a"/></svg>`

const srv = createServer((req, res) => {
  const u = new URL(req.url, "http://x")
  const path = u.pathname
  if (path === "/window") {
    // the window: its picture behind a frame of the page, as magpie draws it
    const wall = u.searchParams.get("wall") === "1"
    res.setHeader("content-type", "text/html")
    // the window's own colour scheme, as magpie's: a frame of another one
    // is drawn on an opaque canvas
    return res.end(`<!doctype html><meta name="color-scheme" content="${u.searchParams.get("theme") === "dark" ? "dark" : "light"}"><style>html,body{margin:0;height:100%}body{background:${wall ? "url(/wall.svg) center/cover" : "none"}}iframe{border:0;width:100%;height:100%;display:block}</style><iframe sandbox="allow-scripts" src="/${u.search}"></iframe>`)
  }
  if (path === "/wall.svg") { res.setHeader("content-type", "image/svg+xml"); return res.end(WALL_SVG) }
  if (path === "/api/bootstrap") {
    res.setHeader("content-type", "application/json")
    res.setHeader("access-control-allow-origin", "null")
    return res.end(JSON.stringify({ models, settings: { model: "p/model" }, library: { instructions: [], skills: [], mcp: [] }, version: "0" }))
  }
  if (path.startsWith("/api/")) { res.setHeader("content-type", "application/json"); res.setHeader("access-control-allow-origin", "null"); return res.end("[]") }
  const f = join(root, path === "/" ? "index.html" : path)
  if (!f.startsWith(root) || !existsSync(f)) { res.statusCode = 404; return res.end() }
  res.setHeader("content-type", types[extname(f)] || "application/octet-stream")
  res.end(readFileSync(f))
}).listen(0, "127.0.0.1")
await new Promise((r) => srv.once("listening", r))
const base = "http://127.0.0.1:" + srv.address().port

let bad = 0
const check = (ok, what, got) => {
  if (!ok) bad++
  console.log((ok ? "ok   " : "FAIL ") + what + (got === undefined ? "" : " " + JSON.stringify(got)))
}
// the window's tokens, as the bridge hands them: pane is the view's card,
// 40% of it over a picture
const tokens = (dark, wall) => {
  const card = dark ? "#232327" : "#ffffff"
  const t = dark ? { bg: "#1a1a1e", card, fg: "#ededf1", muted: "#8b8b94", line: "#333339", accent: "#a5b4fc" } : { bg: "#f4f4f6", card, fg: "#1c1c21", muted: "#6e6e73", line: "#e3e3e8", accent: "#4f46e5" }
  t.pane = wall ? `color-mix(in srgb, ${card} 40%, transparent)` : card
  return Buffer.from(JSON.stringify(t)).toString("base64")
}
const alpha = (c) => {
  if (!c || c === "transparent") return 0
  const m = c.match(/^(?:rgba?|color\(srgb)\(?\s*[\d.]+[ ,]+[\d.]+[ ,]+[\d.]+(?:\s*[,/]\s*([\d.]+%?))?/)
  if (!m) return NaN
  if (m[1] === undefined) return 1
  return m[1].endsWith("%") ? parseFloat(m[1]) / 100 : parseFloat(m[1])
}

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch()
  try {
    for (const dark of [true, false]) for (const wall of [true, false]) for (const [w, h] of [[1100, 760], [390, 760]]) {
      const tag = `${name} ${dark ? "dark" : "light"} ${wall ? "wallpaper" : "plain"} ${w}:`
      const page = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: dark ? "dark" : "light" })
      const q = `?theme=${dark ? "dark" : "light"}&lang=zh${wall ? "&wall=1" : ""}&tokens=${tokens(dark, wall)}`
      await page.goto(base + "/window" + q)
      const f = await (await page.waitForSelector("iframe")).contentFrame()
      await f.waitForSelector(".main")
      const got = await f.evaluate(() => ({
        main: getComputedStyle(document.querySelector(".main")).backgroundColor,
        sessions: getComputedStyle(document.querySelector(".sessions")).backgroundColor,
      }))
      if (wall) {
        check(alpha(got.main) >= 0.8 && alpha(got.main) < 1, tag + " the conversation's fill hides most of the picture", got)
        check(Math.abs(alpha(got.sessions) - 0.4) < 0.02, tag + " the conversations list keeps the pane", got)
      } else {
        check(alpha(got.main) === 0, tag + " no fill of its own without a picture", got)
      }
      if (shots && wall && w > 400) await page.screenshot({ path: `${shots}/chat-wall-${name}-${dark ? "dark" : "light"}.png` })
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
srv.close()
process.exit(bad ? 1 : 0)
