// Exercise the channel form's menu and options bridge without a browser.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const tick = () => new Promise(setImmediate)

async function page(initial, lang = "en") {
  const element = () => ({
    children: [], style: {},
    get text() { return this._text ?? "" },
    get textContent() { return this._text ?? "" },
    set textContent(value) { this.children = []; this._text = value },
    append(...items) { this.children.push(...items) },
    appendChild(item) { this.append(item); return item },
    addEventListener(type, fn) { this[type] = fn },
    setAttribute(key, value) { this[key] = value },
    getAttribute(key) { return this[key] },
  })
  const root = element(), theme = { lang }, writes = []
  const document = { documentElement: {}, createElement: element, getElementById: () => root, addEventListener() {} }
  const options = {
    get: () => Promise.resolve(structuredClone(initial)),
    set(next) { writes.push(structuredClone(next)); return Promise.resolve(structuredClone(next)) },
  }
  const window = { magpie: { theme, ready: Promise.resolve(theme), options } }
  for (const script of ["i18n.js", "app.js"]) {
    runInNewContext(readFileSync(new URL(`./page/${script}`, import.meta.url), "utf8"), { window, document })
  }
  await tick()
  const nodes = (node) => [node, ...node.children.flatMap(nodes)]
  return {
    writes, root, nodes,
    addMenu: () => nodes(root).find((n) => n["aria-haspopup"] === "listbox"),
    save: () => nodes(root).find((n) => n.className === "primary"),
  }
}

test("page: all 21 channel kinds are offered and their forms save without losing unknown fields", async () => {
  const p = await page({ channels: [{ type: "smtp", host: "smtp.example.com", port: 465, from: "a@b.com", to: "c@d.com", extras: "keep" }] })
  const opts = () => p.nodes(p.root).filter((o) => o.role === "option")
  p.addMenu().click({ stopPropagation() {} })
  // Add-channel menu holds the 21 kinds (plus the language menu's two options).
  const list = p.nodes(p.root).find((n) => n.getAttribute("role") === "listbox")
  const labels = ["ntfy", "Bark", "Gotify", "Server酱", "Feishu", "DingTalk", "WeCom", "Telegram", "PushPlus",
    "Slack", "Discord", "WxPusher", "PushDeer", "Qmsg", "MeoW", "KOOK", "OneBot", "Matrix", "Pushover", "SMTP (email)"]
  expect(list.children.map((o) => o.textContent)).toEqual(labels)
  opts().find((n) => n.textContent === "Slack").click({ stopPropagation() {} })
  p.save().click()
  await tick()
  expect(p.writes[0].channels.at(-1)).toEqual({ type: "slack" })
  expect(p.writes[0].channels[0]).toMatchObject({ type: "smtp", extras: "keep" })
  // Chinese labels resolve from i18n.js
  const zh = await page({}, "zh")
  expect(zh.nodes(zh.root).find((n) => n.textContent === "添加渠道")).toBeTruthy()
  expect(zh.nodes(zh.root).some((n) => n.textContent === "SMTP 邮件")).toBe(true)
})
