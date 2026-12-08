// The evidence page as magpie's window runs it: it loads the bridge, says
// hello and waits for the answer, reads nothing, reaches no network, and
// draws its numbers and words in the window's language. A small stand-in
// DOM runs page/app.js over page/index.html's own elements.
import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const dir = import.meta.dir
const page = join(dir, "page")
const read = (f) => readFileSync(join(page, f), "utf8")
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
const html = read("index.html")
const app = read("app.js")

const scope = {}
new Function("globalThis", read("i18n.js"))(scope)
new Function("globalThis", read("report.js"))(scope)
new Function("globalThis", read("live.js"))(scope)
new Function("globalThis", read("measure.js"))(scope)
const Text = scope.FoveaText

test("loads magpie's bridge before its own scripts, and reads nothing", () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  // magpie's policy runs no inline script
  for (const [, , body] of scripts) expect(body.trim()).toBe("")
  const srcs = scripts.map(([, attrs]) => attrs.match(/src="([^"]+)"/)?.[1])
  expect(srcs[0]).toBe("_magpie/bridge.js")
  for (const f of ["i18n.js", "report.js", "live.js", "measure.js", "app.js"]) expect(srcs).toContain(f)
  expect(srcs.indexOf("i18n.js")).toBeLessThan(srcs.indexOf("app.js"))
  expect(pkg.magpie.permissions).toEqual([])
  for (const f of readdirSync(page).filter((f) => f.endsWith(".js"))) {
    const t = read(f)
    expect(t).not.toMatch(/magpie\.read\(/)
    expect(t).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|navigator\.clipboard/)
  }
  expect(read("app.js")).toContain("await magpie.ready")
})

test("every word has both languages, and zh and zh-TW read the Chinese", () => {
  const { en, zh } = Text.words
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  for (const [, key] of html.matchAll(/data-t(?:-label)?="([^"]+)"/g)) {
    expect(typeof en[key]).toBe("string")
    expect(typeof zh[key]).toBe("string")
  }
  for (const lang of ["zh", "zh-CN", "zh-TW"]) expect(Text.pick(lang)).toBe("zh")
  for (const lang of ["en", "ja", "de", "", undefined]) expect(Text.pick(lang)).toBe("en")
  // the Chinese is only in i18n.js, so a language the page doesn't have
  // never shows half of it
  expect(html).not.toMatch(/[一-鿿]/)
  expect(read("app.js")).not.toMatch(/[一-鿿]/)
})

test("the theme's --magpie-* colours style the page in magpie's window", () => {
  const css = read("style.css")
  for (const token of ["bg", "card", "fg", "muted", "line", "accent", "accent-soft", "accent-fg", "red", "font", "code"]) {
    expect(css).toContain(`var(--magpie-${token}`)
  }
  // magpie's dark, not the system's, once the bridge has said which
  expect(css).toContain(":root[data-theme=dark]")
  expect(css).toMatch(/prefers-color-scheme: dark\)\{\s*:root:not\(\[data-theme\]\)/)
})

// ── a stand-in DOM, enough for app.js ──────────────────────────────────
const VOID = new Set(["meta", "link", "input", "br", "img"])
function parse(src) {
  const root = el("html", {})
  const all = []
  let at = root
  for (const [tag, close, name, rest] of src.matchAll(/<(\/?)([a-zA-Z0-9]+)([^>]*)>/g)) {
    if (tag.startsWith("<!")) continue
    if (close) { if (at.parent) at = at.parent; continue }
    const attrs = {}
    for (const [, k, , , v1, v2] of rest.matchAll(/([a-zA-Z-]+)(=("([^"]*)"|'([^']*)'))?/g)) attrs[k] = v1 ?? v2 ?? ""
    const n = el(name.toLowerCase(), attrs)
    n.parent = at
    at.children.push(n)
    all.push(n)
    if (!VOID.has(n.tagName) && !rest.trim().endsWith("/")) at = n
  }
  return { root, all }
}
function el(tagName, attrs) {
  const n = {
    tagName, attrs, children: [], parent: null, textContent: "", style: {}, listeners: {},
    value: attrs.value ?? "", disabled: false,
    get id() { return this.attrs.id },
    get dataset() {
      const d = {}
      for (const k of Object.keys(this.attrs)) if (k.startsWith("data-")) d[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = this.attrs[k]
      return d
    },
    get className() { return this.attrs.class || "" },
    set className(v) { this.attrs.class = v },
    classList: {
      contains: (c) => n.className.split(/\s+/).includes(c),
      toggle: (c, on) => {
        const set = new Set(n.className.split(/\s+/).filter(Boolean))
        if (on ?? !set.has(c)) set.add(c); else set.delete(c)
        n.className = [...set].join(" ")
      },
    },
    setAttribute(k, v) { this.attrs[k] = String(v) },
    getAttribute(k) { return this.attrs[k] ?? null },
    removeAttribute(k) { delete this.attrs[k] },
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f) },
    click() { for (const f of this.listeners.click || []) f({ target: this }) },
    closest(tag) { let x = this; while (x && x.tagName !== tag) x = x.parent; return x || null },
    append(...c) { for (const x of c) { x.parent = this; this.children.push(x) } },
    replaceChildren(...c) { this.children = []; this.append(...c) },
  }
  return n
}

async function open(theme) {
  const { root, all } = parse(html.slice(html.indexOf("<body")))
  const made = []
  const document = {
    title: "",
    documentElement: { lang: "en" },
    getElementById: (id) => all.find((n) => n.id === id) || null,
    querySelector: (sel) => {
      const classes = sel.split(".").filter(Boolean)
      return all.find((n) => classes.every((c) => n.classList.contains(c))) || null
    },
    querySelectorAll: (sel) => {
      const attr = sel.match(/^\[([a-z-]+)\]$/)[1]
      return [...all, ...made].filter((n) => attr in n.attrs)
    },
    createElement: (tag) => { const n = el(tag, {}); made.push(n); return n },
  }
  let answer
  const watchers = []
  const magpie = {
    ready: new Promise((r) => { answer = r }),
    onTheme: (fn) => watchers.push(fn),
  }
  const g = { ...scope, magpie, document, navigator: { language: "en-US" } }
  const done = new Function("globalThis", "document", "magpie", "navigator", `return ${app.slice(app.indexOf("(async () => {")).trim().replace(/;?\s*$/, "")}`)(g, document, magpie, g.navigator)
  const before = all.find((n) => n.attrs["data-t"] === "heroLine").textContent
  answer(theme)
  await done
  const $ = (id) => document.getElementById(id)
  const words = () => all.filter((n) => "data-t" in n.attrs).map((n) => [n.attrs["data-t"], n.textContent])
  return { $, all, document, words, before, theme: (t) => { for (const w of watchers) w(t) } }
}

const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
const fmt = (n) => nf.format(n)

test("draws nothing before magpie answers, then the report's numbers in the window's language", async () => {
  const p = await open({ dark: false, lang: "zh", tokens: {} })
  expect(p.before).toBe("")
  const r = scope.FoveaReport.request
  expect(p.$("before").textContent).toBe(fmt(r.before))
  expect(p.$("after").textContent).toBe(fmt(r.after))
  expect(p.$("saved").textContent).toBe(fmt(r.saved))
  expect(p.$("changed").textContent).toBe(`${fmt(r.changed)} / ${fmt(r.messages)} 条消息被裁`)
  expect(p.$("source").textContent).toBe("合成样例")
  expect(p.$("prefix-badge").textContent).toBe(`${scope.FoveaReport.consecutive.stable_cut_messages} 条已裁消息逐字稳定`)
  expect(p.document.title).toBe("Fovea · 对照证据")
  for (const [key, text] of p.words()) expect([key, text]).toEqual([key, Text.words.zh[key]])

  // the window goes to English: every word follows, the numbers stay
  p.theme({ dark: true, lang: "en", tokens: {} })
  expect(p.$("changed").textContent).toBe(`${fmt(r.changed)} of ${fmt(r.messages)} messages cut`)
  expect(p.$("source").textContent).toBe("Synthetic sample")
  expect(p.$("before").textContent).toBe(fmt(r.before))
  expect(p.$("limits").textContent).toBe(Text.words.en.limits)
  for (const [key, text] of p.words()) {
    expect(text).not.toBe("")
    expect([key, text]).toEqual([key, Text.words.en[key]])
  }
  const stats = p.all.find((n) => n.attrs["data-t-label"] === "statsLabel")
  expect(stats.attrs["aria-label"]).toBe(Text.words.en.statsLabel)
})

test("a pasted request is measured here, and a bad one says why in the window's language", async () => {
  const p = await open({ dark: false, lang: "en", tokens: {} })
  const long = "x".repeat(12000) // past the 16000-token recent window
  const request = { model: "m", messages: [
    { role: "user", content: "task" },
    ...Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "user" : "assistant", content: long + i })),
  ] }
  p.$("input").value = JSON.stringify(request)
  p.$("analyze").click()
  const before = JSON.stringify(request).length
  expect(p.$("before").textContent).toBe(fmt(before))
  expect(Number(p.$("after").textContent.replace(/\D/g, ""))).toBeLessThan(before)
  expect(p.$("source").textContent).toBe(Text.words.en.pasted)
  expect(p.$("error").textContent).toBe("")

  p.$("input").value = "{\"model\":"
  p.$("analyze").click()
  expect(p.$("error").textContent).toBe(Text.words.en.unreadable)
  p.theme({ dark: false, lang: "zh-TW", tokens: {} })
  expect(p.$("error").textContent).toBe(Text.words.zh.unreadable)
  // the pasted numbers stay as the language changes
  expect(p.$("before").textContent).toBe(fmt(before))

  p.$("input").value = "{\"model\":\"m\"}"
  p.$("analyze").click()
  expect(p.$("error").textContent).toBe(Text.words.zh.noList)
  p.$("clear").click()
  expect(p.$("input").value).toBe("")
  expect(p.$("error").textContent).toBe("")
})
