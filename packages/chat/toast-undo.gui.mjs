// "已删除「…」" ends with 「撤销删除」, which puts the deleted chat back as it
// was (chen on Discord). Drives the real page and the real service in
// Chromium and WebKit:
//   - the action is an underlined button in the toast, reachable from the
//     keyboard;
//   - the toast stays while the pointer is on it, past its 6s, and goes ~2s
//     after the pointer leaves; the chat then stays deleted;
//   - 撤销删除 (pressed with Enter) brings an open, pinned chat back: the
//     same file, first in the list again, pinned, and open.
// Run: NODE_PATH=<playwright's node_modules> node toast-undo.gui.mjs [shots-dir]
import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const shots = process.argv[2] || ""
if (shots) mkdirSync(shots, { recursive: true })

const tmp = mkdtempSync(join(tmpdir(), "page-chat-undo-"))
const cfg = join(tmp, "magpie")
const data = join(cfg, "magpie-chat")
mkdirSync(data, { recursive: true })
writeFileSync(join(cfg, "caller-keys.json"), JSON.stringify([{ name: "chat", secret: "mk-test-key" }]))
process.env.XDG_CONFIG_HOME = tmp
for (const k of ["MAGPIE_API_KEY", "MAGPIE_GATEWAY_KEY", "MAGPIE_ADDR"]) delete process.env[k]
// a fake gateway with one model, so the page boots without an error toast
const gw = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path === "/v1/models") {
    res.setHeader("content-type", "application/json")
    return res.end(JSON.stringify({ data: [{ id: "fake/model", owned_by: "fake" }] }))
  }
  res.statusCode = 404
  res.end()
}).listen(0, "127.0.0.1")
await new Promise((r) => gw.once("listening", r))
process.env.MAGPIE_CHAT_GATEWAY = "http://127.0.0.1:" + gw.address().port

const now = Date.now()
const chats = [
  { id: "c_pinned", title: "置顶的那条", updated: now - 3e6, messages: [{ role: "user", content: "第一问" }, { role: "assistant", content: "第一答" }] },
  { id: "c_newest", title: "最新的", updated: now - 1e6, messages: [{ role: "user", content: "新问" }] },
  { id: "c_middle", title: "中间的", updated: now - 2e6, messages: [{ role: "user", content: "中问" }] },
]
function seed() {
  rmSync(data, { recursive: true, force: true })
  mkdirSync(join(data, "conversations"), { recursive: true })
  for (const c of chats) writeFileSync(join(data, "conversations", c.id + ".json"), JSON.stringify(c))
  writeFileSync(join(data, "settings.json"), JSON.stringify({ pinned: ["c_pinned"] }))
}
const file = (id) => join(data, "conversations", id + ".json")
// settings.json is written in place, so a read can land mid-write: that is "not yet"
const pins = () => { try { return JSON.stringify(JSON.parse(readFileSync(join(data, "settings.json"), "utf8")).pinned) } catch { return "" } }

const { startServer } = await import("./lib/server.mjs")
const svc = await startServer({ configDir: cfg, options: { port: 0 } })
const url = "http://127.0.0.1:" + svc.port + "/"

let bad = 0
const check = (ok, what, got) => {
  if (!ok) bad++
  console.log((ok ? "ok   " : "FAIL ") + what + (got === undefined ? "" : " " + JSON.stringify(got)))
}
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v || Date.now() > end) return v
    await new Promise((r) => setTimeout(r, 50))
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const listed = (page) => page.evaluate(() => [...document.querySelectorAll("#sessionList .sess-title")].map((t) => t.textContent))
const toastShown = (page) => page.evaluate(() => !document.querySelector("#toast").hidden)
const undoShown = (page) => page.evaluate(() => !document.querySelector("#toast").hidden && !document.querySelector("#toastAction").hidden)
async function remove(page, title) {
  const row = page.locator("#sessionList button.sess", { hasText: title })
  await row.hover()
  await row.locator('.sess-act[aria-label="删除"]').click()
}

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  seed()
  const browser = await engine.launch()
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
  const errors = []
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.goto(url)
  await page.waitForFunction(() => document.querySelector("#version")?.textContent)
  check(!(await toastShown(page)), name + ": the page boots with no toast", await page.evaluate(() => document.querySelector("#toast").textContent))
  check(await until(async () => (await listed(page)).length === 3), name + ": three chats listed", await listed(page))
  check(JSON.stringify(await listed(page)) === JSON.stringify(["置顶的那条", "最新的", "中间的"]), name + ": pinned first, then newest", await listed(page))

  // 1. pointer on the toast holds it past its 6s; it goes ~2s after the pointer leaves
  await remove(page, "中间的")
  check(await until(() => undoShown(page)), name + ": deleting shows the toast with its button")
  const look = await page.evaluate(() => {
    const act = document.querySelector("#toastAction")
    const cs = getComputedStyle(act)
    return { text: document.querySelector("#toast").textContent, act: act.textContent, hidden: act.hidden,
      underline: cs.textDecorationLine, tabIndex: act.tabIndex, tag: act.tagName, pointer: getComputedStyle(document.querySelector("#toast")).pointerEvents }
  })
  check(look.text === "已删除「中间的」撤销删除" && look.act === "撤销删除" && !look.hidden, name + ": the toast ends with 撤销删除", look)
  check(look.underline.includes("underline") && look.tag === "BUTTON" && look.tabIndex === 0 && look.pointer === "auto", name + ": an underlined button the keyboard and pointer reach", look)
  check(await until(async () => !(await listed(page)).includes("中间的")) && !existsSync(file("c_middle")), name + ": the chat is gone from the list and its folder", await listed(page))
  if (shots) await page.screenshot({ path: join(shots, name + "-toast.png") })
  await page.hover("#toast")
  await sleep(7000)
  check(await toastShown(page), name + ": the toast is still there after 7s with the pointer on it")
  await page.mouse.move(600, 80)
  await sleep(1200)
  check(await toastShown(page), name + ": it waits a moment after the pointer leaves")
  check(await until(async () => !(await toastShown(page)), 3000), name + ": then it goes")
  check(!existsSync(file("c_middle")), name + ": the chat stays deleted when the toast goes without undo")

  // 2. delete the open, pinned chat, and undo it from the keyboard
  await page.locator("#sessionList button.sess", { hasText: "置顶的那条" }).click()
  check(await until(async () => (await page.evaluate(() => document.querySelector("#stream").innerText)).includes("第一答")), name + ": the pinned chat is open")
  const before = readFileSync(file("c_pinned"), "utf8")
  await remove(page, "置顶的那条")
  check(await until(() => undoShown(page)), name + ": deleting the open chat shows the toast with its button")
  check(await until(async () => !(await page.evaluate(() => document.querySelector("#stream").innerText)).includes("第一答")), name + ": the page goes back to empty")
  check(await until(() => pins() === "[]"), name + ": the pin is dropped with it", pins())
  await page.focus("#toastAction")
  await page.keyboard.press("Enter")
  check(await until(() => existsSync(file("c_pinned"))), name + ": 撤销删除 puts the file back")
  check(existsSync(file("c_pinned")) && readFileSync(file("c_pinned"), "utf8") === before, name + ": byte for byte as it was")
  check(await until(async () => JSON.stringify(await listed(page)) === JSON.stringify(["置顶的那条", "最新的"])), name + ": first in the list again", await listed(page))
  check(await until(async () => (await page.evaluate(() => document.querySelector("#sessionList .sess.on .sess-pin") !== null))), name + ": pinned and open in the list")
  check(await until(() => pins() === '["c_pinned"]'), name + ": the pin is saved again", pins())
  check(await until(async () => (await page.evaluate(() => document.querySelector("#stream").innerText)).includes("第一答")), name + ": and it is open again")
  check(!(await toastShown(page)), name + ": the toast went when its button was pressed")
  if (shots) await page.screenshot({ path: join(shots, name + "-restored.png") })
  check(errors.length === 0, name + ": no page errors", errors)
  await browser.close()
}

await svc.close()
gw.close()
rmSync(tmp, { recursive: true, force: true })
process.exit(bad ? 1 : 0)
