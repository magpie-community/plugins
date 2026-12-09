import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import vm from "node:vm"

const appSource = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")
const i18nSource = readFileSync(new URL("./page/i18n.js", import.meta.url), "utf8")
const html = readFileSync(new URL("./page/index.html", import.meta.url), "utf8")
const css = readFileSync(new URL("./page/style.css", import.meta.url), "utf8")

const IDS = ["settings", "preferFast", "presetRow", "cutoffRow", "factor", "slowMs", "example", "nowRow", "record", "where", "save", "message"]

function element(id) {
  const listeners = {}
  const el = {
    id,
    value: "",
    checked: false,
    disabled: false,
    href: "",
    textContent: "",
    className: "",
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = []
      listeners[type].push(fn)
    },
    dispatch(type) {
      const event = { preventDefault() { this.defaultPrevented = true }, defaultPrevented: false }
      for (const fn of listeners[type] || []) fn(event)
      return event
    },
  }
  return el
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function boot({ current, failGet = false, failSet = false, lang = "en", service = "" } = {}) {
  const nodes = Object.fromEntries(IDS.map((id) => [id, element(id)]))
  const chips = ["relaxed", "balanced", "strict"].map((name) => {
    const chip = element(`preset-${name}`)
    chip.attributes = { "data-preset": name }
    chip.getAttribute = (key) => (key in chip.attributes ? chip.attributes[key] : null)
    chip.setAttribute = (key, value) => { chip.attributes[key] = String(value) }
    return chip
  })
  const document = {
    documentElement: {},
    body: null,
    title: "",
    getElementById(id) { return nodes[id] || null },
    querySelectorAll(selector) { return selector === "[data-preset]" ? chips : [] },
  }
  const writes = []
  let onTheme
  const sandbox = {
    console,
    document,
    location: { href: "http://127.0.0.1:3425/_magpie/plugin/tok/page/index.html" },
    magpie: {
      theme: { lang },
      ready: Promise.resolve({ lang }),
      service,
      onTheme(fn) { onTheme = fn },
      options: {
        get() {
          return failGet ? Promise.reject(new Error("read failed")) : Promise.resolve(current)
        },
        set(value) {
          if (failSet) return Promise.reject(new Error("write failed"))
          writes.push(value)
          return Promise.resolve(value)
        },
      },
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(i18nSource, sandbox, { filename: "page/i18n.js" })
  vm.runInContext(appSource, sandbox, { filename: "page/app.js" })
  await settle()
  return { nodes, writes, chips, document, setLang(value) { onTheme({ lang: value }) } }
}

test("fills the fields from the options the routing has now", async () => {
  const { nodes } = await boot({
    current: {
      factor: 3,
      minMs: 5000,
      slowMs: 20000,
      ttlMs: 1800000,
      debug: 1,
      seeds: { "trae-cn": 3200, loomy: 7700 },
      exportMs: 900000,
    },
  })
  expect(nodes.factor.value).toBe("3")
  expect(nodes.slowMs.value).toBe("20")
  expect(nodes.save.disabled).toBe(true)
})

test("saving writes the numbers and keeps keys the panel does not show", async () => {
  const { nodes, writes } = await boot({
    current: { factor: 3, minMs: 5000, slowMs: 20000, ttlMs: 1800000, debug: 1, seeds: { a: 1000 }, exportMs: 900000 },
  })
  nodes.slowMs.value = "25"
  nodes.slowMs.dispatch("input")
  expect(nodes.save.disabled).toBe(false)
  nodes.save.dispatch("click")
  await settle()
  expect(writes).toEqual([
    { prefer: "fast", factor: 3, minMs: 5000, slowMs: 25000, ttlMs: 1800000, debug: 1, seeds: { a: 1000 }, exportMs: 900000 },
  ])
  expect(nodes.message.textContent).toBe("Saved.")
  expect(nodes.save.disabled).toBe(true)
})

test("reads the two cutoff numbers back as one sentence", async () => {
  const { nodes, chips, setLang } = await boot({ current: {} })
  // defaults: 2× the fastest, floor 5 s
  expect(nodes.example.textContent).toBe("Either line counts as slow. With the fastest at 3 s, anything above 6 s is slow.")
  nodes.factor.value = "1.5"
  nodes.factor.dispatch("input")
  expect(nodes.example.textContent).toBe("Either line counts as slow. With the fastest at 3 s, anything above 5 s is slow.")
  chips.find((chip) => chip.getAttribute("data-preset") === "relaxed").dispatch("click")
  expect(nodes.example.textContent).toBe("Either line counts as slow. With the fastest at 3 s, anything above 9 s is slow.")
  setLang("zh-CN")
  expect(nodes.example.textContent).toBe("两条线任一超过就算慢。以最快的 3 秒为例，超过 9 秒就算慢。")
})

test("the page manifest points at files that exist", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(pkg.magpie.page.file).toBe("page/index.html")
  expect(pkg.magpie.page.icon).toBe("icon.svg")
  expect(existsSync(new URL(`./page/${pkg.magpie.page.icon}`, import.meta.url))).toBe(true)
  expect(pkg.magpie.page.titles.zh).toBeTruthy()
  expect(pkg.files).toContain("page/*.svg")
})

test("speed can be switched off, and then only the allowance decides", async () => {
  const { nodes, writes, chips } = await boot({ current: { prefer: "fast", factor: 2, slowMs: 15000 } })
  expect(nodes.preferFast.checked).toBe(true)
  nodes.preferFast.checked = false
  nodes.preferFast.dispatch("change")
  expect(nodes.factor.disabled).toBe(true)
  expect(chips[0].disabled).toBe(true)
  expect(nodes.example.textContent).toBe("Speed is off: the allowance alone decides.")
  nodes.save.dispatch("click")
  await settle()
  expect(writes[0].prefer).toBe("pace")
  nodes.preferFast.checked = true
  nodes.preferFast.dispatch("change")
  expect(nodes.factor.disabled).toBe(false)
  nodes.save.dispatch("click")
  await settle()
  expect(writes[1].prefer).toBe("fast")
})

test("a preset fills the two cutoff fields and saves only when asked", async () => {
  const { nodes, writes, chips } = await boot({ current: {} })
  const strict = chips.find((chip) => chip.getAttribute("data-preset") === "strict")
  strict.dispatch("click")
  expect([nodes.factor.value, nodes.slowMs.value]).toEqual(["1.5", "8"])
  expect(strict.getAttribute("aria-pressed")).toBe("true")
  expect(writes).toHaveLength(0)
  expect(nodes.save.disabled).toBe(false)
  nodes.save.dispatch("click")
  await settle()
  expect(writes[0].factor).toBe(1.5)
  expect(writes[0].slowMs).toBe(8000)
  nodes.factor.value = "2"
  nodes.factor.dispatch("input")
  expect(strict.getAttribute("aria-pressed")).toBe("false")
})




test("a failed write says so and leaves the form editable", async () => {
  const { nodes } = await boot({ current: {}, failSet: true })
  nodes.factor.value = "2.5"
  nodes.factor.dispatch("input")
  nodes.save.dispatch("click")
  await settle()
  expect(nodes.message.textContent).toBe("Could not save. Nothing was written; try again.")
  expect(nodes.save.disabled).toBe(false)
})

test("a failed read disables saving and says why", async () => {
  const { nodes } = await boot({ failGet: true })
  expect(nodes.message.textContent).toBe("Could not read the settings. Close and reopen this page.")
  expect(nodes.save.disabled).toBe(true)
})

test("follows the host language", async () => {
  const { nodes, setLang } = await boot({ current: {}, lang: "zh-CN" })
  expect(nodes.save.textContent).toBe("保存")
  setLang("en")
  expect(nodes.save.textContent).toBe("Save")
  // zh-TW keeps the English text, as magpie's own pages do; only the lang tag changes
  setLang("zh-TW")
  expect(nodes.save.textContent).toBe("Save")
})

test("the record link is the service on this computer, at the port the options name", async () => {
  const { nodes } = await boot({ current: { port: 3599 } })
  expect(nodes.record.href).toBe(
    "http://127.0.0.1:3599/?lang=en&back=" + encodeURIComponent("http://127.0.0.1:3425/_magpie/plugin/tok/page/index.html"),
  )
  expect(nodes.where.textContent).toBe("Read-only, from magpie's own record of its requests. Nothing here is sent anywhere.")
})

test("through magpie web the record goes by the address magpie proxies it on", async () => {
  const { nodes } = await boot({ current: { port: 3599 }, service: "http://127.0.0.1:3425/_magpie/plugin/tok/_magpie/service/" })
  expect(nodes.record.href.startsWith("http://127.0.0.1:3425/_magpie/plugin/tok/_magpie/service/?lang=en")).toBe(true)
})

test("the record link follows the language", async () => {
  const { nodes, setLang } = await boot({ current: {}, lang: "zh-CN" })
  expect(nodes.record.href).toContain("lang=zh")
  setLang("en")
  expect(nodes.record.href).toContain("lang=en")
})

test("the page stays inside magpie's sandbox rules", () => {
  const scripts = html.match(/<script\b[^>]*>/g) || []
  expect(scripts.length).toBe(3)
  for (const tag of scripts) expect(tag).toContain("src=")
  expect(html).toContain('src="_magpie/bridge.js"')
  expect(html).toContain('src="i18n.js"')
  expect(html).toContain('src="app.js"')
  expect(html).not.toContain("onclick=")
  const page = appSource + i18nSource + html + css
  for (const forbidden of ["fetch(", "XMLHttpRequest", "WebSocket", "localStorage", "sessionStorage"]) {
    expect(page.includes(forbidden)).toBe(false)
  }
  // the one address a page may name is its own service on this computer
  for (const url of page.match(/https?:\/\/[^\s"']+/g) || []) expect(url.startsWith("http://127.0.0.1:")).toBe(true)
  expect(appSource).not.toContain("magpie.read")
  expect((css.match(/{/g) || []).length).toBe((css.match(/}/g) || []).length)
})