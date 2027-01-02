// A turn the user started goes on when they leave the page (chen on Discord,
// magpie in Docker opened in a browser: the first message of a new chat, the
// model still thinking, another page, and back: the chat was gone). Drives
// the real page and the real service in Chromium and WebKit against a fake
// gateway that holds its first token back, and leaves the page before it:
//   - back while it runs: the chat is open, the reply streams in, and Stop
//     ends it at the gateway;
//   - back after it ended: the chat is open with the whole reply;
//   - the service gone mid-turn: the message is kept and the reply says it
//     was cut off;
//   - framed, as in magpie's window: the page tells the window when it is
//     answering and when it is done.
// Run: NODE_PATH=<playwright's node_modules> node keep-turn.gui.mjs [shots-dir]
import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { chromium, webkit } = require("playwright")
const shots = process.argv[2] || ""
if (shots) mkdirSync(shots, { recursive: true })

const tmp = mkdtempSync(join(tmpdir(), "page-chat-keep-"))
const cfg = join(tmp, "magpie")
mkdirSync(join(cfg, "magpie-chat"), { recursive: true })
writeFileSync(join(cfg, "caller-keys.json"), JSON.stringify([{ name: "chat", secret: "mk-test-key" }]))
writeFileSync(join(cfg, "magpie-chat", "settings.json"), JSON.stringify({ model: "fake/model" }))
process.env.XDG_CONFIG_HOME = tmp
for (const k of ["MAGPIE_API_KEY", "MAGPIE_GATEWAY_KEY", "MAGPIE_ADDR"]) delete process.env[k]

// the fake gateway: the first token waits for release(), as a model thinking
const turns = [] // { aborted, release() }
const gw = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path === "/v1/models") {
    res.setHeader("content-type", "application/json")
    return res.end(JSON.stringify({ data: [{ id: "fake/model", owned_by: "fake" }] }))
  }
  if (path === "/v1/magpie/mcp") { res.statusCode = 404; return res.end() }
  // a window of another origin on this computer, as magpie's is, to frame the page in
  if (path === "/window") { res.setHeader("content-type", "text/html"); return res.end("<!doctype html><body></body>") }
  if (path !== "/v1/chat/completions") { res.statusCode = 404; return res.end() }
  req.resume()
  const turn = { aborted: false, ended: false }
  turn.gate = new Promise((r) => (turn.release = r))
  turns.push(turn)
  res.on("close", () => { if (!res.writableEnded) turn.aborted = true })
  res.writeHead(200, { "content-type": "text/event-stream" })
  const chunk = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
  turn.gate.then(() => {
    if (turn.aborted) return
    chunk({ choices: [{ delta: { content: "第一段，" } }] })
    chunk({ choices: [{ delta: { content: "第二段。" }, finish_reason: "stop" }] })
    res.end("data: [DONE]\n\n")
    turn.ended = true
  })
}).listen(0, "127.0.0.1")
await new Promise((r) => gw.once("listening", r))
process.env.MAGPIE_CHAT_GATEWAY = "http://127.0.0.1:" + gw.address().port

const { startServer } = await import("./lib/server.mjs")
let svc = await startServer({ configDir: cfg, options: { port: 0 } })
let url = "http://127.0.0.1:" + svc.port + "/"

let bad = 0
const check = (ok, what, got) => {
  if (!ok) bad++
  console.log((ok ? "ok   " : "FAIL ") + what + (got === undefined ? "" : " " + JSON.stringify(got)))
}
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return v
    await new Promise((r) => setTimeout(r, 50))
  }
}
const saved = () => {
  const dir = join(cfg, "magpie-chat", "conversations")
  return readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")))
}
const clear = () => rmSync(join(cfg, "magpie-chat", "conversations"), { recursive: true, force: true }) || mkdirSync(join(cfg, "magpie-chat", "conversations"), { recursive: true })

async function open(page) {
  await page.goto(url)
  await page.waitForFunction(() => document.querySelector("#version")?.textContent)
}
async function sendFirst(page, text) {
  await page.fill("#input", text)
  await page.click("#send")
  await until(() => turns.length && !turns.at(-1).ended)
}
const shown = (page) => page.evaluate(() => [...document.querySelectorAll("#stream .turn")].map((t) => t.innerText.replace(/\s+/g, " ").trim()).join(" | "))
const listed = (page) => page.evaluate(() => [...document.querySelectorAll("#sessionList .sess-title")].map((t) => t.textContent))

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch()
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
  const errors = []
  page.on("pageerror", (e) => errors.push(String(e)))

  // 1. leave before the first token, come back while it is still thinking
  clear(); turns.length = 0
  await open(page)
  await sendFirst(page, "你好，帮我想三个名字")
  await page.goto("about:blank")
  await new Promise((r) => setTimeout(r, 400))
  check(!turns[0].aborted, name + ": leaving the page doesn't cut the turn at the gateway")
  check(saved().some((c) => c.messages?.[0]?.content === "你好，帮我想三个名字"), name + ": the message is saved the moment it is sent", saved().map((c) => c.title))
  await open(page)
  check((await until(async () => (await shown(page)).includes("你好，帮我想三个名字"))), name + ": back while it runs, the chat is open", await shown(page))
  check((await listed(page)).includes("你好，帮我想三个名字"), name + ": the chat is in the list", await listed(page))
  check(await page.evaluate(() => document.querySelector("#app").classList.contains("busy")), name + ": the page shows it is still answering, with Stop")
  turns[0].release()
  check(await until(async () => (await shown(page)).includes("第一段，第二段。")), name + ": the reply streams into the page it came back to", await shown(page))
  check(await until(() => saved()[0]?.messages?.[1]?.content === "第一段，第二段。"), name + ": the reply is saved", saved()[0]?.messages)
  check(await until(async () => !(await page.evaluate(() => document.querySelector("#app").classList.contains("busy")))), name + ": the page is idle after it ends")
  if (shots) await page.screenshot({ path: join(shots, name + "-back-while-running.png") })

  // 2. leave, it ends while away, come back
  clear(); turns.length = 0
  await open(page)
  await sendFirst(page, "第二个问题")
  await page.goto("about:blank")
  turns[0].release()
  await until(() => turns[0].ended)
  check(await until(() => saved()[0]?.messages?.[1]?.content === "第一段，第二段。"), name + ": a reply that ends while away is saved", saved()[0]?.messages)
  await open(page)
  await page.click("#sessionList .sess")
  check(await until(async () => (await shown(page)).includes("第一段，第二段。")), name + ": back after it ended, the reply is there", await shown(page))

  // 3. back while it runs, then Stop: the gateway's turn ends
  clear(); turns.length = 0
  await open(page)
  await sendFirst(page, "第三个问题")
  await page.goto("about:blank")
  await open(page)
  await until(() => page.evaluate(() => document.querySelector("#app").classList.contains("busy")))
  await page.click("#send") // Stop
  check(await until(() => turns[0].aborted), name + ": Stop on the page it came back to ends the turn at the gateway")
  check(await until(() => saved()[0]?.messages?.[1]?.stopped === true), name + ": the stopped turn is saved as stopped", saved()[0]?.messages?.[1])
  turns[0].release()

  // 5. framed in magpie's window: the page says when it is answering, so the
  // window can show it on its other pages
  clear(); turns.length = 0
  await page.goto(process.env.MAGPIE_CHAT_GATEWAY + "/window")
  await page.evaluate((src) => {
    window.said = []
    addEventListener("message", (ev) => { if (ev.data?.method === "busy") window.said.push(ev.data.params.busy) })
    const f = document.createElement("iframe")
    f.src = src
    f.style.cssText = "width:900px;height:700px"
    document.body.append(f)
  }, url)
  const frame = await until(() => page.frames().find((f) => f.url().startsWith(url)))
  await frame.waitForFunction(() => document.querySelector("#version")?.textContent)
  await frame.fill("#input", "框里的问题")
  await frame.click("#send")
  // loaded, it says it is idle once (a pill from before it was loaded goes)
  check(await until(() => page.evaluate(() => window.said.join() === "false,true")), name + ": framed, the page tells the window it is idle, then answering", await page.evaluate(() => window.said))
  await until(() => turns.length)
  turns[0].release()
  check(await until(() => page.evaluate(() => window.said.join() === "false,true,false")), name + ": and that it is done", await page.evaluate(() => window.said))

  check(!errors.length, name + ": no page errors", errors)
  await browser.close()
}

// 4. the service goes away mid-turn (the host restarts): the message stays,
// and the reply says it was cut off
{
  clear(); turns.length = 0
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await open(page)
  await sendFirst(page, "第四个问题")
  await page.goto("about:blank")
  svc.server?.closeAllConnections?.()
  await svc.close()
  svc = await startServer({ configDir: cfg, options: { port: 0 } })
  url = "http://127.0.0.1:" + svc.port + "/"
  await open(page)
  await page.click("#sessionList .sess")
  check(await until(async () => (await shown(page)).includes("第四个问题")), "restart: the message is kept", await shown(page))
  check(await until(async () => /中断/.test(await shown(page))), "restart: the reply shows it was cut off", await shown(page))
  check(!(await page.evaluate(() => document.querySelector("#app").classList.contains("busy"))), "restart: the page isn't stuck answering")
  turns[0].release()
  await browser.close()
}

await svc.close()
gw.close()
rmSync(tmp, { recursive: true, force: true })
console.log(bad ? `${bad} failed` : "all ok")
process.exit(bad ? 1 : 0)
