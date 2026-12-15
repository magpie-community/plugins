// The model menu with a filter box and a provider rail (#2542; chen on
// Discord: 27+ rows and no way to find one). Drives the real page in Chromium
// and WebKit, light and dark, wide and narrow, against a stub bootstrap with
// 30 models over 6 providers, a routing group among them.
// Run: NODE_PATH=<playwright's node_modules> node model-picker.gui.mjs [shots-dir]
import { createServer } from "node:http"
import { readFileSync, existsSync, mkdirSync } from "node:fs"
import { join, extname } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const root = join(import.meta.dirname, "chat")
const shots = process.argv[2] || ""
if (shots) mkdirSync(shots, { recursive: true })
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }

const mk = (provider, name, reasoning = true) => ({
  id: provider + "/" + name.toLowerCase().replace(/\s+/g, "-"), name, provider, owner: provider,
  reasoning, efforts: reasoning ? ["low", "medium", "high"] : [],
})
// the rows in the report, then enough of each provider to need a filter
const models = [
  mk("raccoon", "MiniMax-M4"),
  mk("commandcode-plan", "GPT-6.2 Sol"),
  mk("group", "fast"),
  mk("group", "smart"),
  ...["Claude Opus 5", "Claude Sonnet 5", "GPT-6.2", "GPT-6.2 Mini", "DeepSeek-V4.1", "Kimi K3"].map((n) => mk("raccoon", n)),
  ...["Claude Opus 5", "GPT-6.2 Sol Pro", "Qwen 4 Max", "GLM-5.4"].map((n) => mk("commandcode-plan", n)),
  ...["DeepSeek-V4.1", "DeepSeek-V4.1-Flash", "DeepSeek-R3"].map((n) => mk("deepseek", n)),
  ...["Gemini 3.5 Pro", "Gemini 3.5 Flash", "Gemini 3.5 Flash Lite", "Gemma 4"].map((n) => mk("google", n, false)),
  ...["Hy4", "Hy4 Flash", "GLM-5.3", "Kimi K3 Turbo", "MiniMax-M4 Lite", "Doubao Seed 2", "Qwen 4 Coder", "ERNIE 6"].map((n) => mk("workbuddy-ai", n)),
]

let saved = []
const srv = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path === "/api/bootstrap") {
    res.setHeader("content-type", "application/json")
    return res.end(JSON.stringify({ models, settings: { model: "google/gemini-3.5-flash" }, library: { instructions: [], skills: [], mcp: [] }, version: "0" }))
  }
  if (path === "/api/settings" && req.method === "POST") {
    let b = ""
    req.on("data", (c) => (b += c))
    req.on("end", () => { try { saved.push(JSON.parse(b)) } catch {} res.setHeader("content-type", "application/json"); res.end("{}") })
    return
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
const rows = (page) => page.$$eval("#modelList .pop-item .v", (xs) => xs.map((x) => x.textContent))
const cur = (page) => page.$eval("#modelList .pop-item.cur .v", (x) => x.textContent).catch(() => null)

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch()
  for (const scheme of ["light", "dark"]) {
    for (const [w, h] of [[1100, 760], [360, 640]]) {
      const tag = `${name} ${scheme} ${w}x${h}:`
      const page = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: scheme })
      const errors = []
      // WebKit now and then reports the composer's own ResizeObserver loop
      // (watchGrow, on 0.1.18 as well): plugins#2546
      page.on("pageerror", (e) => { if (!/ResizeObserver loop/.test(String(e))) errors.push(String(e)) })
      saved = []
      await page.goto(url)
      await page.waitForFunction(() => document.querySelector("#modelBtn") && !document.querySelector("#modelBtn").disabled)

      // opens with the filter focused, 全部模型 on, the cursor on the model in use
      await page.click("#modelBtn")
      const open = await page.evaluate(() => {
        const pop = document.querySelector("#modelPop"), r = pop.getBoundingClientRect()
        const all = document.querySelector("#modelRail .mp-rail-item")
        return {
          focused: document.activeElement && document.activeElement.id,
          placeholder: document.querySelector("#modelQ").placeholder,
          all: all && all.getAttribute("aria-label"), allOn: all && all.getAttribute("aria-pressed"),
          rail: document.querySelectorAll("#modelRail .mp-rail-item").length,
          rows: document.querySelectorAll("#modelList .pop-item").length,
          inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
          listScrolls: document.querySelector("#modelList").scrollHeight > document.querySelector("#modelList").clientHeight,
          expanded: document.querySelector("#modelBtn").getAttribute("aria-expanded"),
        }
      })
      check(open.focused === "modelQ", tag + " filter focused on open", open.focused)
      check(open.placeholder === "筛选模型名称或 ID…", tag + " placeholder", open.placeholder)
      check(open.all === "全部模型" && open.allOn === "true", tag + " 全部模型 selected by default", open)
      check(open.rail === 7, tag + " rail: all + 6 providers", open.rail)
      check(open.rows === models.length, tag + " every model listed", open.rows)
      check(open.inView, tag + " menu inside the window", open)
      check(open.expanded === "true", tag + " aria-expanded true while open")
      check((await cur(page)) === "Gemini 3.5 Flash", tag + " cursor on the model in use", await cur(page))
      if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${name}-${scheme}-${w}-open.png`) }) }

      // typing filters at once, best match first
      await page.keyboard.type("sol")
      let got = await rows(page)
      check(got.join("|") === "GPT-6.2 Sol|GPT-6.2 Sol Pro", tag + " 'sol' filters", got)
      check((await cur(page)) === "GPT-6.2 Sol", tag + " cursor on the first match")
      await page.keyboard.press("ArrowDown")
      check((await cur(page)) === "GPT-6.2 Sol Pro", tag + " ArrowDown moves")
      await page.keyboard.press("ArrowDown")
      check((await cur(page)) === "GPT-6.2 Sol", tag + " ArrowDown wraps")
      await page.keyboard.press("ArrowUp")
      check((await cur(page)) === "GPT-6.2 Sol Pro", tag + " ArrowUp wraps back")
      await page.keyboard.press("Enter")
      const picked = await page.evaluate(() => ({
        hidden: document.querySelector("#modelPop").hidden,
        value: document.querySelector("#modelValue").textContent,
        focus: document.activeElement && document.activeElement.id,
        expanded: document.querySelector("#modelBtn").getAttribute("aria-expanded"),
      }))
      check(picked.hidden && picked.value === "GPT-6.2 Sol Pro" && picked.focus === "input" && picked.expanded === "false", tag + " Enter picks and closes", picked)
      await page.waitForTimeout(400) // the settings write is debounced 320ms
      check(saved.some((s) => s.model === "commandcode-plan/gpt-6.2-sol-pro"), tag + " pick saved", saved.map((s) => s.model))

      // words in any order, against name, id and provider
      await page.click("#modelBtn")
      check((await page.$eval("#modelQ", (q) => q.value)) === "", tag + " filter empty on reopen")
      await page.keyboard.type("claude raccoon")
      got = await rows(page)
      check(got.join("|") === "Claude Opus 5|Claude Sonnet 5", tag + " 'claude raccoon' filters by name and provider", got)

      // the rail narrows to one provider, the query kept; 全部模型 puts it back
      await page.fill("#modelQ", "")
      await page.click('#modelRail .mp-rail-item[aria-label="deepseek"]')
      got = await rows(page)
      const pressed = await page.$$eval("#modelRail .mp-rail-item", (bs) => bs.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.getAttribute("aria-label")))
      check(got.join("|") === "DeepSeek-V4.1|DeepSeek-V4.1-Flash|DeepSeek-R3" && pressed.join() === "deepseek", tag + " rail: deepseek only", { got, pressed })
      check((await page.evaluate(() => document.activeElement && document.activeElement.id)) === "modelQ", tag + " focus back in the filter after a rail click")
      await page.keyboard.type("flash")
      got = await rows(page)
      check(got.join("|") === "DeepSeek-V4.1-Flash", tag + " provider + query", got)
      await page.click('#modelRail .mp-rail-item[aria-label="路由组"]')
      check((await page.$eval("#modelList .mp-empty", (x) => x.textContent).catch(() => null)) === "没有匹配的模型", tag + " no match line")
      await page.fill("#modelQ", "")
      got = await rows(page)
      check(got.join("|") === "fast|smart", tag + " rail: 路由组", got)
      await page.click('#modelRail .mp-rail-item[aria-label="全部模型"]')
      check((await rows(page)).length === models.length, tag + " 全部模型 again")
      await page.keyboard.type("zzzz")
      check((await page.$eval("#modelList .mp-empty", (x) => x.textContent).catch(() => null)) === "没有匹配的模型", tag + " no match line (all)")
      await page.keyboard.press("Enter") // nothing to pick: stays open
      check((await page.$eval("#modelPop", (p) => p.hidden)) === false, tag + " Enter on no match keeps it open")
      if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${name}-${scheme}-${w}-empty.png`) }) }

      // Esc closes and leaves the model as it was, focus back on the button
      await page.keyboard.press("Escape")
      const esc = await page.evaluate(() => ({ hidden: document.querySelector("#modelPop").hidden, focus: document.activeElement && document.activeElement.id, value: document.querySelector("#modelValue").textContent }))
      check(esc.hidden && esc.focus === "modelBtn" && esc.value === "GPT-6.2 Sol Pro", tag + " Esc closes", esc)

      // a click on a row picks it; the 思考 menu is as it was
      await page.click("#modelBtn")
      await page.click('#modelRail .mp-rail-item[aria-label="raccoon"]')
      await page.click('#modelList .pop-item[title="raccoon/minimax-m4"]')
      check((await page.$eval("#modelValue", (x) => x.textContent)) === "MiniMax-M4", tag + " click picks")
      await page.click("#effortBtn")
      const effort = await page.$$eval("#effortPop .pop-item .v", (xs) => xs.map((x) => x.textContent))
      check(effort.join("|") === "默认|Low|Medium|High", tag + " 思考 menu unchanged", effort)
      await page.keyboard.press("Escape")

      // a long list scrolls inside the menu, the selected row shown on open
      if (shots) {
        await page.click("#modelBtn")
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(shots, `${name}-${scheme}-${w}-raccoon.png`) })
        await page.keyboard.press("Escape")
      }
      check(errors.length === 0, tag + " no page errors", errors)
      await page.close()
    }
  }
  await browser.close()
}
srv.close()
console.log(bad ? `${bad} FAILED` : "all ok")
process.exit(bad ? 1 : 0)
