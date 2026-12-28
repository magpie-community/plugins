// Exercise the page's real switch handlers and options bridge without a browser.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const sources = ["local", "magpie-key", "gateway-key", "remote"]
const tick = () => new Promise(setImmediate)

async function page(initial, lang = "en") {
  const element = () => ({
    children: [], style: {},
    set textContent(value) { this.children = []; this.text = value },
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
  const find = (key) => nodes(root).find((n) => n.role === "switch" && n["aria-label"].endsWith(`(${key})`))
  const save = () => nodes(root).find((n) => n.className === "primary")
  expect(sources.filter(find)).toEqual(sources)
  return {
    writes, find, save,
    hint: () => nodes(root).find((n) => n.className === "origin-hint").text,
    selected: () => sources.filter((key) => find(key)["aria-checked"] === "true"),
    master: () => nodes(root).find((n) => n.role === "switch"),
  }
}

test("page: narrow allOrigins to this computer and reload without changing channel options", async () => {
  const channels = [{ type: "webhook", url: "https://example.org", headers: { extra: "keep" } }]
  const p = await page({ allOrigins: true, channels }, "zh")
  expect(p.selected()).toEqual(sources)
  expect(p.find("magpie-key")["aria-label"]).toContain("本机")
  expect(p.save().disabled).toBe(true)
  p.find("remote").click()
  p.find("gateway-key").click()
  expect(p.writes).toHaveLength(0)
  p.master().click()
  await tick()
  expect(p.writes[0].allOrigins).toBe(true)
  expect(p.writes[0].origins).toBeUndefined()
  expect(p.save().disabled).toBe(false)
  p.save().click()
  await tick()
  expect(p.writes[1]).toMatchObject({ channels, enabled: false, allOrigins: false, origins: ["local", "magpie-key"] })
  expect((await page(p.writes[1])).selected()).toEqual(["local", "magpie-key"])
})

test("page: the sharing-key suggestion disappears when selected; show the privacy warning for wider sources", async () => {
  const p = await page({})
  expect(p.hint()).toContain("sharing key")
  p.find("magpie-key").click()
  expect(p.hint()).toBe("")
  for (const key of ["remote", "gateway-key"]) {
    p.find(key).click()
    expect(p.hint()).toContain("other people's")
    p.find(key).click()
  }
  p.find("magpie-key").click()
  p.find("local").click()
  expect(p.hint()).toContain("No turn notifications")
})

test("page: legacy defaults, empty selection, and switching a single origin back on", async () => {
  const p = await page({})
  expect(p.selected()).toEqual(["local"])
  p.find("local").click()
  p.save().click()
  await tick()
  expect(p.writes[0].origins).toEqual([])
  expect(p.selected()).toEqual([])
  p.find("remote").click()
  p.save().click()
  await tick()
  expect(p.writes[1].origins).toEqual(["remote"])
  expect((await page({ allOrigins: true, origins: null })).selected()).toEqual([])
  expect((await page({ allOrigins: true, origins: ["magpie-key", "future"] })).selected()).toEqual(["magpie-key"])
})
