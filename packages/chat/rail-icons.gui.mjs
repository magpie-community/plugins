// The model menu as magpie's web UI serves it (chen on Discord, magpie in
// Docker opened in a browser): the page is proxied under the window's own
// origin at /_magpie/service/<token>/, sandboxed to allow-scripts, and
// framed by the window. Drives the real page and the real service in
// Chromium and WebKit:
//   - the provider rail draws the logo magpie's Providers page draws, which
//     the window hands over (providers:list), and a letter only for a
//     provider with none; the composer's chip does too for a model of no
//     known brand;
//   - the menu that pops up from the composer's model chip has its left
//     edge at the chip's left edge, wide and narrow, and grows from it; on
//     a phone it stays inside the page.
// Run: NODE_PATH=<playwright's node_modules> node rail-icons.gui.mjs [shots-dir]
import { createServer, request } from "node:http"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const shots = process.argv[2] || ""
if (shots) mkdirSync(shots, { recursive: true })

const tmp = mkdtempSync(join(tmpdir(), "page-chat-rail-"))
const cfg = join(tmp, "magpie")
mkdirSync(join(cfg, "magpie-chat"), { recursive: true })
writeFileSync(join(cfg, "caller-keys.json"), JSON.stringify([{ name: "chat", secret: "mk-test-key" }]))
writeFileSync(join(cfg, "magpie-chat", "settings.json"), JSON.stringify({ model: "relay/m-1" }))
// providers.json names built-in logos the service can't read (magpie keeps
// them inside itself): the service draws a letter for each
writeFileSync(join(cfg, "providers.json"), JSON.stringify({ providers: [{ id: "acme", icon: "acme-color" }, { id: "relay", icon: "openai" }] }))
process.env.XDG_CONFIG_HOME = tmp
for (const k of ["MAGPIE_API_KEY", "MAGPIE_GATEWAY_KEY", "MAGPIE_ADDR"]) delete process.env[k]

// the gateway: models of four providers, none of whose names says a brand
const models = ["acme/m-1", "acme/m-2", "relay/m-1", "relay/m-2", "bare/m-1", "wb/m-1"]
const gw = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path === "/v1/models") {
    res.setHeader("content-type", "application/json")
    return res.end(JSON.stringify({ data: models.map((id) => ({ id, owned_by: id.split("/")[0] })) }))
  }
  res.statusCode = 404
  res.end()
}).listen(0, "127.0.0.1")
await new Promise((r) => gw.once("listening", r))
process.env.MAGPIE_CHAT_GATEWAY = "http://127.0.0.1:" + gw.address().port

const { startServer } = await import("./lib/server.mjs")
const svc = await startServer({ configDir: cfg, options: { port: 0 } })

// logos as magpie's pageIconOf gives them: a colour one drawn as it is, a
// plain one in the text's colour; "bare" has none, "wb" isn't listed
const svg = (body) => "data:image/svg+xml;base64," + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}</svg>`).toString("base64")
const listed = [
  { id: "acme", name: "Acme", icon: { src: svg('<rect width="16" height="16" rx="3" fill="#10a37f"/>') } },
  { id: "relay", name: "Relay", icon: { src: svg('<circle cx="8" cy="8" r="7" fill="#000"/>'), mono: true } },
  { id: "bare", name: "Bare" },
]

// magpie web: the window, and the service proxied under its origin with the
// headers servePageService sends
const TOK = "f".repeat(32)
const PREFIX = `/_magpie/service/${TOK}/`
const web = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path === "/window") {
    res.setHeader("content-type", "text/html")
    return res.end(`<!doctype html><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style>
<body><script>
const list = ${JSON.stringify(listed)};
window.asked = [];
addEventListener("message", (ev) => {
  const m = ev.data;
  if (!m || m.magpie !== 1 || !m.method) return;
  window.asked.push(m.method + (m.params?.name ? ":" + m.params.name : ""));
  if (m.method === "read" && m.params?.name === "providers:list" && !window.noIcons) ev.source.postMessage({ magpie: 1, id: m.id, result: list }, "*");
});
const f = document.createElement("iframe");
f.sandbox = "allow-scripts";
f.src = ${JSON.stringify(PREFIX)};
document.body.append(f);
</script></body>`)
  }
  if (!path.startsWith(PREFIX)) { res.statusCode = 404; return res.end() }
  const up = request({ host: "127.0.0.1", port: svc.port, method: req.method, path: "/" + req.url.slice(PREFIX.length), headers: { ...req.headers, host: "127.0.0.1:" + svc.port } }, (r) => {
    const h = { ...r.headers, "content-security-policy": "sandbox allow-scripts; frame-ancestors 'self'", "referrer-policy": "no-referrer" }
    delete h["set-cookie"]
    res.writeHead(r.statusCode, h)
    r.pipe(res)
  })
  req.pipe(up)
}).listen(0, "127.0.0.1")
await new Promise((r) => web.once("listening", r))
const windowURL = "http://127.0.0.1:" + web.address().port + "/window"

let bad = 0
const check = (ok, what, got) => {
  if (!ok) bad++
  console.log((ok ? "ok   " : "FAIL ") + what + (got === undefined ? "" : " " + JSON.stringify(got)))
}

async function framed(page) {
  await page.goto(windowURL)
  let f
  for (let i = 0; i < 200 && !(f = page.frames().find((x) => x.url().includes(PREFIX))); i++) await page.waitForTimeout(50)
  await f.waitForFunction(() => document.querySelector("#modelBtn") && !document.querySelector("#modelBtn").disabled, null, { timeout: 15000 })
  return f
}

// what each rail button draws: the window's logo (a picture, or a mask in
// the text's colour), the plugin's brand mask, the service's picture, or a letter
const rail = (f) => f.evaluate(async () => {
  const out = {}
  for (const b of document.querySelectorAll("#modelRail .mp-rail-item")) {
    if (b.getAttribute("aria-label") === "全部模型") continue
    const img = b.querySelector("img"), mask = b.querySelector(".model-logo"), letter = b.querySelector(".mp-letter")
    if (img) {
      if (!img.complete) await new Promise((r) => { img.onload = img.onerror = r })
      out[b.getAttribute("aria-label")] = img.src.startsWith("data:") && img.naturalWidth > 0 ? "logo" : "picture:" + img.getAttribute("src")
    } else if (mask) {
      const m = getComputedStyle(mask).webkitMaskImage || getComputedStyle(mask).maskImage
      const r = mask.getBoundingClientRect()
      out[b.getAttribute("aria-label")] = m.includes("data:image/svg+xml") && r.width > 0 ? "logo" : "mask:" + m.slice(0, 40)
    } else out[b.getAttribute("aria-label")] = letter ? "letter" : "none"
  }
  return out
})

// the menu's box against the chip's, in the frame
const boxes = (f, btn, pop) => f.evaluate(([btn, pop]) => {
  const b = document.querySelector(btn).getBoundingClientRect()
  const p = document.querySelector(pop).getBoundingClientRect()
  const m = document.querySelector(".main").getBoundingClientRect()
  return { chip: Math.round(b.left * 10) / 10, menu: Math.round(p.left * 10) / 10, right: p.right, mainLeft: m.left, mainRight: m.right, width: p.width, origin: getComputedStyle(document.querySelector(pop)).transformOrigin, chipMid: b.left + b.width / 2 - p.left }
}, [btn, pop])

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch()
  for (const [layout, width] of [["wide", 1280], ["narrow", 720], ["phone", 390]]) {
    const page = await browser.newPage({ viewport: { width, height: 760 } })
    const errors = []
    page.on("pageerror", (e) => errors.push(String(e)))
    const f = await framed(page)
    f.on?.("pageerror", (e) => errors.push(String(e)))
    const tag = `${name} ${layout}:`

    if (layout === "wide") {
      check((await page.evaluate(() => window.asked)).includes("read:providers:list"), tag + " the page asks the window for its providers", await page.evaluate(() => window.asked))
      // the chip: relay/m-1 has no known brand, so the chip shows relay's logo
      await f.waitForFunction(() => !document.querySelector("#modelIco").hidden, null, { timeout: 5000 }).catch(() => {})
      check(await f.evaluate(() => !document.querySelector("#modelIco").hidden && !!document.querySelector("#modelIco .prov-logo")), tag + " the chip shows the provider's logo")
    }

    await f.click("#modelBtn")
    await f.waitForSelector("#modelPop:not([hidden])")
    if (layout !== "phone") {
      const got = await rail(f)
      check(got.Acme === "logo" && got.Relay === "logo", tag + " the rail draws magpie's logos, colour and plain", got)
      check(got.Bare === "letter", tag + " a provider with no logo keeps its letter", got)
      check(got.wb === "letter", tag + " a provider the window doesn't list keeps its letter", got)
    }
    // the menu grows from the chip: its left edge at the chip's left edge
    await f.waitForTimeout(250) // past its opening scale
    const m = await boxes(f, "#modelBtn", "#modelPop")
    if (layout === "phone") {
      check(m.menu >= m.mainLeft + 8 - 0.5 && m.right <= m.mainRight - 8 + 0.5, tag + " the menu stays inside the page", m)
    } else {
      check(Math.abs(m.menu - m.chip) <= 1, tag + " the menu's left edge is the chip's", m)
      check(m.right <= m.mainRight - 8 + 0.5, tag + " and it stays inside the page", m)
      check(Math.abs(parseFloat(m.origin) - m.chipMid) <= 1, tag + " it grows from the chip", m)
    }
    if (shots) await page.screenshot({ path: join(shots, `${name}-${layout}-menu.png`) })
    await f.click("#modelBtn")
    // the effort menu, from its own chip
    if (layout !== "phone") {
      await f.evaluate(() => { document.querySelector("#effortBtn").disabled = false })
      await f.click("#effortBtn")
      await f.waitForSelector("#effortPop:not([hidden])")
      await f.waitForTimeout(250) // past its opening scale
      const e = await boxes(f, "#effortBtn", "#effortPop")
      // the effort chip is the last one: at a narrow width its menu, as wide as
      // it needs, moves left the pixel or two the page's edge asks for
      const near = layout === "wide" ? 1 : 4
      check(Math.abs(e.menu - e.chip) <= near && e.right <= e.mainRight - 8 + 0.5, tag + " the effort menu's left edge is its chip's" + (near > 1 ? " (within 4px)" : ""), e)
    }
    check(!errors.length, tag + " no page errors", errors)
    await page.close()
  }

  // an older magpie gives no logos: the rail still draws, letters included
  {
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
    await page.addInitScript(() => { window.noIcons = true })
    const f = await framed(page)
    await f.click("#modelBtn")
    await f.waitForSelector("#modelPop:not([hidden])")
    const got = await rail(f)
    check(JSON.stringify(got) === JSON.stringify({ acme: "picture:api/icon/acme", relay: "picture:api/icon/relay", bare: "letter", wb: "letter" }), name + " older magpie: the rail falls back to the service's pictures and letters", got)
    await page.close()
  }
  await browser.close()
}

await svc.close()
gw.close()
web.close()
rmSync(tmp, { recursive: true, force: true })
console.log(bad ? `${bad} failed` : "all ok")
process.exit(bad ? 1 : 0)
