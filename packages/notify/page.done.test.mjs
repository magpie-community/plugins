// The done switch on the page: its label, its default, saving it off, and a
// reload of the saved options, without a browser. (The switch handlers are
// the page's own; only the options bridge is faked.)
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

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
  const sw = (label) => nodes(root).find((n) => n.role === "switch" && n["aria-label"] === label)
  const save = () => nodes(root).find((n) => n.className === "primary")
  return {
    writes, sw, save,
    done: () => sw(lang === "zh" ? "顺利结束的任务" : "Turns that end well"),
    errors: () => sw(lang === "zh" ? "出错结束的任务" : "Turns that end in an error"),
  }
}

test("page: both turn switches show on by default, in both languages", async () => {
  for (const lang of ["en", "zh"]) {
    const p = await page({}, lang)
    expect(p.done()["aria-checked"]).toBe("true")
    expect(p.errors()["aria-checked"]).toBe("true")
  }
})

test("page: turning done off saves done:false and leaves errors on", async () => {
  const p = await page({})
  expect(p.save().disabled).toBe(true)
  p.done().click()
  expect(p.save().disabled).toBe(false)
  p.save().click()
  await tick()
  expect(p.writes[0].done).toBe(false)
  expect(p.writes[0].errors).toBe(true)
})

test("page: a saved done:false reloads as off, with errors still on", async () => {
  const p = await page({ done: false, errors: true })
  expect(p.done()["aria-checked"]).toBe("false")
  expect(p.errors()["aria-checked"]).toBe("true")
})
