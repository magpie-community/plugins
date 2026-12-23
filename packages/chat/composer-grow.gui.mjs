// plugins#2546: the composer measures its height again when its width
// changes (watchGrow, #1946). Setting that height inside the ResizeObserver
// callback resized #dropZone in the same frame, and the browser reported
// "ResizeObserver loop completed with undelivered notifications" (a page
// error in WebKit, an error event in both engines). This narrows the
// composer with text that then wraps, in Chromium and WebKit, and checks
// that no such error is raised and the height is still right afterwards.
// Run: NODE_PATH=<playwright's node_modules> node composer-grow.gui.mjs
import { createServer } from "node:http"
import { readFileSync, existsSync } from "node:fs"
import { join, extname } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const root = join(import.meta.dirname, "chat")
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }
const models = [{ id: "p/model", name: "Model", provider: "p", efforts: [] }]

const srv = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path === "/api/bootstrap") {
    res.setHeader("content-type", "application/json")
    return res.end(JSON.stringify({ models, settings: { model: "p/model" }, library: { instructions: [], skills: [], mcp: [] }, version: "0" }))
  }
  if (path.startsWith("/api/")) { res.setHeader("content-type", "application/json"); return res.end("[]") }
  const f = join(root, path === "/" ? "index.html" : path)
  if (!f.startsWith(root) || !existsSync(f)) { res.statusCode = 404; return res.end() }
  res.setHeader("content-type", types[extname(f)] || "application/octet-stream")
  res.end(readFileSync(f))
}).listen(0, "127.0.0.1")
await new Promise((r) => srv.once("listening", r))
const url = "http://127.0.0.1:" + srv.address().port + "/"

let bad = 0
const check = (ok, what, got) => {
  if (!ok) bad++
  console.log((ok ? "ok   " : "FAIL ") + what + (got === undefined ? "" : " " + JSON.stringify(got)))
}

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch()
  try {
    for (const [w, h] of [[1100, 760], [360, 640]]) {
      const tag = `${name} ${w}x${h}:`
      const page = await browser.newPage({ viewport: { width: w, height: h } })
      const errors = []
      page.on("pageerror", (e) => errors.push(String(e)))
      // the loop notice is an error event, not an exception, in Chromium
      await page.addInitScript(() => {
        window.__loopErrors = []
        addEventListener("error", (e) => window.__loopErrors.push(String(e.message)))
      })
      await page.goto(url)
      await page.waitForFunction(() => document.querySelector("#modelBtn") && !document.querySelector("#modelBtn").disabled)
      const frames = (n) => page.evaluate((n) => new Promise((done) => {
        const step = () => (n-- ? requestAnimationFrame(step) : done())
        step()
      }), n)
      await frames(3)

      // text that fills one line at the current width, put in without an
      // input event, then a narrower composer: it wraps, and the height that
      // follows changes #dropZone's size
      for (const width of [0.6, 0.4, 0.75]) {
        await page.evaluate((share) => {
          const input = document.querySelector("#input"), zone = document.querySelector("#dropZone")
          if (!input.value) input.value = "一句足够长、在窄一点的输入框里会折成好几行的话。".repeat(6)
          zone.style.width = Math.round(zone.parentElement.clientWidth * share) + "px"
        }, width)
        // a ResizeObserver delivers before paint; two frames see it and its follow-up
        await frames(3)
      }
      const got = await page.evaluate(() => {
        const input = document.querySelector("#input")
        return { height: input.getBoundingClientRect().height, want: Math.min(input.scrollHeight, 180), loop: window.__loopErrors }
      })
      const loop = errors.concat(got.loop).filter((e) => /ResizeObserver loop/.test(e))
      check(loop.length === 0, tag + " no ResizeObserver loop", loop)
      check(Math.abs(got.height - got.want) <= 1, tag + " composer height follows the wrapped text", { height: got.height, want: got.want })
      check(errors.length === 0, tag + " no page errors", errors)
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
srv.close()
process.exit(bad ? 1 : 0)
