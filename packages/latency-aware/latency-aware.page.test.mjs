import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import vm from "node:vm"

const appSource = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")
const i18nSource = readFileSync(new URL("./page/i18n.js", import.meta.url), "utf8")
const html = readFileSync(new URL("./page/index.html", import.meta.url), "utf8")
const css = readFileSync(new URL("./page/style.css", import.meta.url), "utf8")

const IDS = ["settings", "factor", "minMs", "slowMs", "ttlMin", "debug", "seeds", "example", "save", "message"]

function element(id) {
  const listeners = {}
  const el = {
    id,
    value: "",
    checked: false,
    disabled: false,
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

async function boot({ current, failGet = false, failSet = false, lang = "en" } = {}) {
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
    magpie: {
      theme: { lang },
      ready: Promise.resolve({ lang }),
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
  expect(nodes.minMs.value).toBe("5")
  expect(nodes.slowMs.value).toBe("20")
  expect(nodes.ttlMin.value).toBe("30")
  expect(nodes.debug.checked).toBe(true)
  expect(nodes.seeds.value).toBe("loomy=7.7s\ntrae-cn=3.2s")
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
    { factor: 3, minMs: 5000, slowMs: 25000, ttlMs: 1800000, debug: 1, seeds: { a: 1000 }, exportMs: 900000 },
  ])
  expect(nodes.message.textContent).toBe("Saved.")
  expect(nodes.save.disabled).toBe(true)
})

test("reads the three cutoff numbers back as one sentence", async () => {
  const { nodes, chips, setLang } = await boot({ current: {} })
  // defaults: 2× the fastest, floor 5 s
  expect(nodes.example.textContent).toBe("With the fastest at 3 s, anything above 6 s counts as slow.")
  nodes.factor.value = "1.5"
  nodes.factor.dispatch("input")
  expect(nodes.example.textContent).toBe("With the fastest at 3 s, anything above 5 s counts as slow.")
  chips.find((chip) => chip.getAttribute("data-preset") === "relaxed").dispatch("click")
  expect(nodes.example.textContent).toBe("With the fastest at 3 s, anything above 9 s counts as slow.")
  setLang("zh-CN")
  expect(nodes.example.textContent).toBe("以最快的 3 秒为例，超过 9 秒就算慢。")
})

test("the page manifest points at files that exist", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(pkg.magpie.page.file).toBe("page/index.html")
  expect(pkg.magpie.page.icon).toBe("icon.svg")
  expect(existsSync(new URL(`./page/${pkg.magpie.page.icon}`, import.meta.url))).toBe(true)
  expect(pkg.magpie.page.titles.zh).toBeTruthy()
  expect(pkg.files).toContain("page/*.svg")
})

test("a preset fills the three cutoff fields and saves only when asked", async () => {
  const { nodes, writes, chips } = await boot({ current: {} })
  const strict = chips.find((chip) => chip.getAttribute("data-preset") === "strict")
  strict.dispatch("click")
  expect([nodes.factor.value, nodes.minMs.value, nodes.slowMs.value]).toEqual(["1.5", "3", "8"])
  expect(strict.getAttribute("aria-pressed")).toBe("true")
  expect(writes).toHaveLength(0)
  expect(nodes.save.disabled).toBe(false)
  nodes.save.dispatch("click")
  await settle()
  expect(writes[0].factor).toBe(1.5)
  expect(writes[0].minMs).toBe(3000)
  expect(writes[0].slowMs).toBe(8000)
  nodes.factor.value = "2"
  nodes.factor.dispatch("input")
  expect(strict.getAttribute("aria-pressed")).toBe("false")
})

test("an empty seeds box drops the key instead of writing an empty object", async () => {
  const { nodes, writes } = await boot({ current: { factor: 2, minMs: 5000, slowMs: 15000, seeds: { a: 1000 } } })
  nodes.seeds.value = ""
  nodes.seeds.dispatch("input")
  nodes.save.dispatch("click")
  await settle()
  expect("seeds" in writes[0]).toBe(false)
  expect(writes[0].factor).toBe(2)
})

test("starting values come in as the log prints them, or in seconds", async () => {
  const { nodes, writes } = await boot({ current: {} })
  nodes.seeds.value = 'latency-aware seeds: {"trae-cn":3200,"loomy":7700}'
  nodes.seeds.dispatch("input")
  nodes.save.dispatch("click")
  await settle()
  expect(writes[0].seeds).toEqual({ "trae-cn": 3200, loomy: 7700 })

  nodes.seeds.value = "trae-cn=3.2s\nloomy=7.7"
  nodes.seeds.dispatch("input")
  nodes.save.dispatch("click")
  await settle()
  expect(writes[1].seeds).toEqual({ "trae-cn": 3200, loomy: 7700 })
})

test("a starting value it cannot read stops the save instead of dropping it", async () => {
  const { nodes, writes } = await boot({ current: {} })
  nodes.seeds.value = "trae-cn=abc"
  nodes.seeds.dispatch("input")
  nodes.save.dispatch("click")
  await settle()
  expect(writes).toHaveLength(0)
  expect(nodes.message.textContent).toBe("Could not read the starting values; check the lines.")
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

test("the page stays inside magpie's sandbox rules", () => {
  const scripts = html.match(/<script\b[^>]*>/g) || []
  expect(scripts.length).toBe(3)
  for (const tag of scripts) expect(tag).toContain("src=")
  expect(html).toContain('src="_magpie/bridge.js"')
  expect(html).toContain('src="i18n.js"')
  expect(html).toContain('src="app.js"')
  expect(html).not.toContain("onclick=")
  const page = appSource + i18nSource + html + css
  for (const forbidden of ["fetch(", "XMLHttpRequest", "WebSocket", "localStorage", "sessionStorage", "http://", "https://"]) {
    expect(page.includes(forbidden)).toBe(false)
  }
  expect(appSource).not.toContain("magpie.read")
  expect((css.match(/{/g) || []).length).toBe((css.match(/}/g) || []).length)
})