import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import vm from "node:vm"

const pageDir = resolve(import.meta.dir, "page")
const i18nSource = readFileSync(resolve(pageDir, "i18n.js"), "utf8")
const appSource = readFileSync(resolve(pageDir, "app.js"), "utf8")

// FakeElement and FakeDocument are the subset of the DOM the page uses: the
// nodes index.html gives by id, and rows app.js builds.
class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase()
    this.nodeType = 1
    this.id = id
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.listeners = {}
    this.className = ""
    this.disabled = false
    this.hidden = false
    this.checked = false
    this.value = ""
    this.type = ""
    this.name = ""
    this.placeholder = ""
    this._textContent = ""
  }
  appendChild(node) {
    node.parentNode = this
    this.children.push(node)
    return node
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node)
  }
  removeChild(node) {
    const i = this.children.indexOf(node)
    if (i >= 0) this.children.splice(i, 1)
    node.parentNode = null
    return node
  }
  get firstChild() { return this.children[0] || null }
  get nextSibling() {
    const siblings = this.parentNode ? this.parentNode.children : []
    return siblings[siblings.indexOf(this) + 1] || null
  }
  set textContent(value) {
    this._textContent = String(value)
    this.children = []
  }
  get textContent() { return this._textContent + this.children.map((c) => c.textContent).join("") }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  addEventListener(type, listener) {
    if (!this.listeners[type]) this.listeners[type] = []
    this.listeners[type].push(listener)
  }
  dispatch(type) {
    const event = { preventDefault() { this.defaultPrevented = true }, defaultPrevented: false }
    for (const listener of this.listeners[type] || []) listener(event)
    return event
  }
}

class FakeDocument {
  constructor() {
    this.nodes = {}
    this.documentElement = { lang: "" }
    this.title = ""
  }
  register(id) {
    const node = new FakeElement("div", id)
    this.nodes[id] = node
    return node
  }
  getElementById(id) { return this.nodes[id] || null }
  createElement(tagName) { return new FakeElement(tagName) }
}

// flush runs the page's promise chain (options.get/set and the UI updates
// after them) before an assertion reads the DOM.
async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

// render loads the page against a fake DOM and a fake preview bridge, and
// gives back what the page wrote and the controls it left.
async function render(options, bridge = true) {
  const document = new FakeDocument()
  for (const id of ["policyForm", "policyFieldset", "policyList", "messageRow", "blockMessage", "saveButton", "formMessage", "currentPolicy"]) {
    document.register(id)
  }
  const writes = []
  const host = bridge
    ? {
        theme: { lang: "en" },
        options: {
          get: async () => JSON.parse(JSON.stringify(options)),
          set: async (next) => {
            writes.push(JSON.parse(JSON.stringify(next)))
            return JSON.parse(JSON.stringify(next))
          },
        },
      }
    : undefined
  const context = { document, magpie: host, console }
  context.globalThis = context
  vm.createContext(context)
  vm.runInContext(i18nSource, context)
  vm.runInContext(appSource, context)
  await flush()
  const radios = document.getElementById("policyList").children
  const radio = (id) => radios.find((row) => row.children.some((node) => node.id === "policy-" + id)).children.find((node) => node.id === "policy-" + id)
  const row = (id) => radios.find((r) => r.children.some((node) => node.id === "policy-" + id))
  return {
    document,
    writes,
    radios,
    radio,
    row,
    checked: () => radios.filter((r) => r.children.some((n) => n.checked)).map((r) => r.children.find((n) => n.type === "radio").value),
    choose(id) {
      const input = radio(id)
      input.checked = true
      input.dispatch("change")
    },
    save() { document.getElementById("saveButton").dispatch("click") },
    text: (id) => document.getElementById(id).textContent,
  }
}

test("pass is the default, with seven policy rows", async () => {
  const page = await render({})
  expect(page.radios.length).toBe(7)
  expect(page.checked()).toEqual(["pass"])
  expect(page.document.getElementById("messageRow").hidden).toBe(true)
  expect(page.document.getElementById("formMessage").textContent).toBe("Pick a policy and save.")
})

test("an existing policy is shown, and saving keeps fields the page doesn't know", async () => {
  const page = await render({ policy: "force_flex", extra: { keep: true } })
  expect(page.checked()).toEqual(["force_flex"])
  page.choose("filter")
  expect(page.document.getElementById("saveButton").disabled).toBe(false)
  page.save()
  await flush()
  expect(page.writes.length).toBe(1)
  expect(page.writes[0]).toEqual({ policy: "filter", extra: { keep: true } })
  expect(page.document.getElementById("formMessage").textContent).toBe("Saved.")
})

test("block shows the message field, and a message is saved with it", async () => {
  const page = await render({ policy: "pass" })
  page.choose("block")
  expect(page.document.getElementById("messageRow").hidden).toBe(false)
  expect(page.document.getElementById("blockMessage").disabled).toBe(false)
  const input = page.document.getElementById("blockMessage")
  input.value = "  no Fast mode here  "
  input.dispatch("input")
  page.save()
  await flush()
  expect(page.writes[0]).toEqual({ policy: "block", message: "no Fast mode here" })
})

test("an empty block message leaves the field out, and another policy drops it", async () => {
  const page = await render({ policy: "block", message: "old words" })
  expect(page.document.getElementById("blockMessage").value).toBe("old words")
  page.choose("force_priority")
  page.save()
  await flush()
  expect(page.writes[0]).toEqual({ policy: "force_priority" })
})

test("the current policy is shown, and updates with the choice", async () => {
  const page = await render({})
  expect(page.text("currentPolicy")).toBe("Pass through")
  page.choose("force_ultrafast")
  expect(page.text("currentPolicy")).toBe("Force Ultrafast")
})

test("no bridge is view only", async () => {
  const page = await render({}, false)
  expect(page.document.getElementById("policyFieldset").disabled).toBe(true)
  expect(page.document.getElementById("saveButton").disabled).toBe(true)
  expect(page.document.getElementById("formMessage").textContent).toBe("Configuration bridge unavailable; view only.")
})