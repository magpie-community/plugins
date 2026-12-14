// The panel's "Copy resume command" in a real browser, without magpie: the
// page's own files, a stand-in for magpie's bridge and a live.js that
// changes every second, as the host's does.
//   NODE_PATH=/path/to/node_modules node test/copy-resume.mjs
//   (OFFICE_BROWSERS=chromium,webkit; OFFICE_COPY=works,none,fails;
//   OFFICE_QA_OUTPUT for screenshots)
// - a magpie with magpie.copy: the click copies the command through it and
//   the button says "Copied", then its label again (enocxzlw on X: the
//   command flashed up and was gone, and nothing was copied);
// - a magpie without it, or one whose copy fails: the command is shown
//   selected, and stays through the page's refreshes until the panel
//   closes.
import assert from "node:assert/strict"
import { mkdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { extname, join } from "node:path"

const { chromium, webkit } = createRequire(import.meta.url)("playwright")
const page_ = join(import.meta.dirname, "..", "page")
const out = process.env.OFFICE_QA_OUTPUT || ""
if (out) mkdirSync(out, { recursive: true })
const resume = "cd /fixture && claude --resume qa-1"
const live = () => {
  const now = Date.now()
  return { v: 2, written: now, text: true, sessions: [{
    key: "qa|1", agent: "claude", session: "qa-1", source: "files", phase: "thinking", resumeCommand: resume,
    title: "copy the resume command", query: "user", reply: "reply", project: "fixture", cwd: "/fixture",
    model: "fixture-model", updated: now - 500, touched: now - 500, turns: 1, messages: [],
  }] }
}
// magpie's bridge as a page sees it; copy is magpie 0.1.63xx's, failing
// when told to
const bridge = (copy, dark) => `
globalThis.copied = []
const theme = { dark: ${dark}, lang: "en", tokens: {} }
globalThis.magpie = {
  ready: Promise.resolve(theme), theme, visible: true,
  options: { get: async () => ({ mode: "list" }), set: async (o) => o },
  onTheme() {}, onVisibility() {},
  ${copy === "none" ? "" : `copy: async (text) => { if (${copy === "fails"}) throw new Error("magpie.copy: the clipboard refused it"); copied.push(text); return { ok: true } },`}
}
document.documentElement.dataset.theme = ${dark} ? "dark" : "light"
// the window's tokens, as the bridge sets them (dark: magpie's own)
for (const [k, v] of Object.entries(${dark} ? { bg: "#18181b", fg: "#f4f4f5", card: "#232326", line: "#34343a", muted: "#a1a1aa" } : {}))
  document.documentElement.style.setProperty("--magpie-" + k, v)`
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }

for (const engine of (process.env.OFFICE_BROWSERS || "chromium,webkit").split(",")) {
  const browser = await (engine === "webkit" ? webkit : chromium).launch()
  try {
    for (const [copy, dark] of [["works", false], ["works", true], ["none", false], ["none", true], ["fails", false]]) {
      if (process.env.OFFICE_COPY && !process.env.OFFICE_COPY.split(",").includes(copy)) continue
      const where = `${engine} copy ${copy}${dark ? " dark" : ""}`
      const page = await browser.newPage({ viewport: { width: 900, height: 640 }, reducedMotion: "reduce" })
      const errors = []
      page.on("pageerror", (e) => errors.push(e.message))
      await page.route("http://office.test/**", (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === "/_magpie/bridge.js") return route.fulfill({ contentType: "text/javascript", body: bridge(copy, dark) })
        if (path === "/live.js") return route.fulfill({ contentType: "text/javascript", body: `globalThis.AgentOfficeLive=${JSON.stringify(live())};` })
        let body = ""
        try { body = readFileSync(join(page_, path === "/" ? "index.html" : path)) } catch { return route.fulfill({ status: 404, body: "" }) }
        return route.fulfill({ contentType: TYPES[extname(path)] || "application/octet-stream", body })
      })
      await page.goto("http://office.test/index.html")
      const row = page.locator("#rows tr", { hasText: "copy the resume command" })
      await row.click({ timeout: 15000 })
      const btn = page.locator("#pop .pc", { hasText: "Copy resume command" })
      await btn.waitFor({ timeout: 5000 })
      await btn.click()
      if (copy === "works") {
        await page.locator("#pop .pc.done", { hasText: "Copied" }).waitFor({ timeout: 2000 })
        assert.deepEqual(await page.evaluate(() => globalThis.copied), [resume], `${where}: copied through magpie`)
        assert.equal(await page.locator("#pop .pcopy").count(), 0, `${where}: nothing shown to select`)
        if (out) await page.locator("#pop").screenshot({ path: join(out, `${engine}-copied${dark ? "-dark" : ""}.png`) })
        // the label back after a moment, through the page's refreshes
        await page.locator("#pop .pc", { hasText: "Copy resume command" }).waitFor({ timeout: 4000 })
        assert.equal(await page.locator("#pop .pc.done").count(), 0, where)
      } else {
        const box = page.locator("#pop .pcopy")
        await box.waitFor({ timeout: 2000 })
        assert.equal(await box.inputValue(), resume, where)
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("pcopy")), true, `${where}: focused to copy`)
        // still there after three refreshes of live.js and the panel
        await page.waitForTimeout(3200)
        assert.equal(await box.count(), 1, `${where}: the command stayed`)
        assert.equal(await box.inputValue(), resume, where)
        assert.equal(await btn.isHidden(), true, `${where}: in the button's place`)
        if (out) await page.locator("#pop").screenshot({ path: join(out, `${engine}-shown-${copy}${dark ? "-dark" : ""}.png`) })
        // closing the panel lets it go
        await page.keyboard.press("Escape")
        await page.locator("#pop").waitFor({ state: "hidden", timeout: 3000 })
        assert.equal(await page.locator("#pop .pcopy").count(), 0, `${where}: gone with the panel`)
      }
      assert.deepEqual(errors, [], where)
      await page.close()
      console.log(`ok ${where}`)
    }
  } finally {
    await browser.close()
  }
}
