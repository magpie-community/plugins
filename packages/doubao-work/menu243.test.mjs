// Doubao 2.43.6's model menu and its window while it starts (plugins#3252):
// the page's own scripts run here against a small copy of that menu.
import { test, expect } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { Doubao, NEW_TASK, CLOUD, SEND, READ, STOP, STATE } from "./doubao.mjs"

const DONE = { sends: 1, reply: true, text: "ok", reasoning: "", finished: true, reason: "succeed" }

// menuPage is that page. 较快 / 均衡 / 深度 stand at the top of the model
// menu and only open a submenu; 推理强度 is in the card of the model the
// pointer is on, and its levels open beside it. trusted says the page has
// the mode button whose menus open on real input alone.
function menuPage({ trusted = true } = {}) {
  const clicked = []
  let level = "高", open = "" // "", menu, tier, card, levels
  const el = (text, x, y, width, on = {}, attrs = {}, svgs = 0) => ({
    get innerText() { return typeof text === "function" ? text() : text },
    getAttribute: (k) => attrs[k] ?? null,
    getBoundingClientRect: () => ({ x, y, width, height: 20 }),
    scrollIntoView() {},
    dispatchEvent(e) { if (e.type === "click") { clicked.push(this.innerText.split("\n")[0]); on.click?.() } },
    querySelectorAll: (s) => (s === "svg" ? Array(svgs).fill({}) : []),
    on,
  })
  const sub = { "aria-haspopup": "menu" }
  const menu = (rows, x, width) => ({
    rows, getBoundingClientRect: () => ({ x, y: 0, width, height: 200 }),
    contains: (e) => rows.includes(e), querySelectorAll: (s) => (s === "[role=menuitem]" ? rows : []),
  })
  const button = el(() => "Kimi K3.1 Pro\n" + level, 0, 500, 120, { click: () => { open = open ? "" : "menu" } })
  const tier = { click: () => { open = "tier" }, hover: () => { open = "tier" } }
  const main = menu([
    el("较快\n0.01x", 0, 0, 300, tier, sub, 1),
    el("均衡\n0.25x", 0, 30, 300, tier, sub, 2),
    el("深度\n0.50x", 0, 60, 300, tier, sub, 1),
    el("Kimi K3.1 Pro\n1.2x", 0, 90, 300, { hover: () => { open = "card" } }, sub, 2),
  ], 0, 300)
  const tiers = menu([el("豆包 2.1 Lite", 310, 0, 120)], 310, 120)
  const card = menu([el(() => "推理强度\n" + level, 310, 100, 200, { hover: () => { open = "levels" } }, sub)], 310, 200)
  const levels = menu(["低", "中", "高", "极高", "最高"].map((l, i) =>
    el(l, 520, 100 + 30 * i, 100, { click: () => { level = l; open = "" } })), 520, 100)
  const menus = () => ({ "": [], menu: [main], tier: [main, tiers], card: [main, card], levels: [main, card, levels] })[open]
  const document = {
    querySelector: (s) => s === "[data-testid=chat_input_action_model]" ? button
      : trusted && s === "[data-testid=config-action-toolbar] button[aria-haspopup=menu]" ? {} : null,
    querySelectorAll: (s) => s === "[role=menu]" ? menus() : s === "[role=menu] [role=menuitem]" ? menus().flatMap((m) => m.rows) : [],
    body: { dispatchEvent: (e) => { if (e.key === "Escape") open = "" } },
  }
  class Ev { constructor(type, o) { this.type = type; this.key = o?.key } }
  const at = (x, y) => [button, ...menus().flatMap((m) => m.rows)].findLast((e) => {
    const r = e.getBoundingClientRect()
    return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height
  })
  return {
    clicked,
    get level() { return level },
    async eval(expr) {
      if (expr === STATE) return { signedIn: true, name: "someone", sends: 0 }
      if ([NEW_TASK, CLOUD, STOP].includes(expr)) return ""
      if (expr === SEND) return true
      if (expr === READ) return DONE
      if (expr.includes("insertContent")) return 10
      if (expr.includes("const label =")) return "" // the model is picked
      return vm.runInNewContext(expr, {
        document, window: {}, MouseEvent: Ev, PointerEvent: Ev, KeyboardEvent: Ev, setTimeout, Promise, JSON,
        performance: { getEntriesByType: () => [] }, localStorage: { getItem: () => null }, location: { href: "" },
      })
    },
    async key(k) { if (k === "Escape") open = "" },
    async call(method, { type, x, y } = {}) {
      if (method !== "Input.dispatchMouseEvent") return {}
      const e = at(x, y)
      if (type === "mouseMoved") e?.on.hover?.()
      if (type === "mousePressed" && e) { clicked.push(e.innerText.split("\n")[0]); e.on.click?.() }
      return {}
    },
  }
}

function doubao(page, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-243-"))
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify({ v: 3, at: Date.now(), models: {
    "kimi-k3.1-pro": { label: "Kimi K3.1 Pro", name: "Kimi K3.1 Pro", key: "kimi-k3-1-pro", efforts: ["低", "中", "高", "极高", "最高"], effort: "高" },
  } }))
  return new Doubao({ app: { start: async () => 1, dataDir: dir }, openPage: async () => page, poll: 1, ...opts })
}

for (const trusted of [true, false])
  for (const [effort, level] of [["low", "低"], ["medium", "中"]])
    test(`${effort} is set under the model's 推理强度, not on the menu's row of that name (#3252), ${trusted ? "with" : "without"} a mode button`, async () => {
      const page = menuPage({ trusted })
      expect((await doubao(page).ask("hi", { model: "kimi-k3.1-pro", effort })).text).toBe("ok")
      expect(page.level).toBe(level)
      expect(page.clicked.filter((l) => /较快|均衡|深度/.test(l))).toEqual([])
    }, 20000)

// stateOf runs STATE on a page whose sidebar is side (null: none yet).
const stateOf = (side, href = "https://www.doubao.com/chat") => {
  const bar = side && { innerText: side.name, querySelectorAll: () => side.buttons.map((innerText) => ({ innerText })) }
  return vm.runInNewContext(STATE, {
    document: { querySelector: (s) => (s === "[data-testid=sidebar_bottom]" ? bar : null), querySelectorAll: () => [] },
    window: {}, location: { href }, setTimeout, Promise, JSON,
  })
}

test("a window still loading is waited for, not called signed out (#3252)", async () => {
  expect(await stateOf(null)).toMatchObject({ signedIn: false, out: false })
  expect(await stateOf({ name: "登录", buttons: ["登录"] })).toMatchObject({ signedIn: false, out: true })
  expect(await stateOf({ name: "someone", buttons: ["设置"] })).toMatchObject({ signedIn: true, out: false, name: "someone" })

  const page = menuPage()
  const real = page.eval
  let reads = 0
  page.eval = async (expr) => (expr === STATE && ++reads < 4 ? { signedIn: false, out: false, name: "" } : real(expr))
  expect((await doubao(page, { pageWait: 300 }).ask("hi", { model: "kimi-k3.1-pro" })).text).toBe("ok")
  expect(reads).toBe(4)
})

test("a window that shows 登录 is said to be signed out soon, one that never loads after the whole wait", async () => {
  for (const [out, least, most] of [[true, 0, 9], [false, 10, 14]]) {
    const page = menuPage()
    let reads = 0
    page.eval = async () => { reads++; return { signedIn: false, out, name: "" } }
    await expect(doubao(page, { pageWait: 300 }).ask("hi")).rejects.toMatchObject({ code: "doubao_signed_out", signIn: "expired" })
    expect(reads).toBeGreaterThan(least)
    expect(reads).toBeLessThanOrEqual(most)
  }
})
