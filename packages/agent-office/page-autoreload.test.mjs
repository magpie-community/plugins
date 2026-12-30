import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import vm from "node:vm"

const appCode = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")

function reloadBlockSource(code = appCode) {
  const a = code.indexOf("  // ---- long-run auto reload fallback ----")
  const b = code.indexOf("  void load()\n  // the host writes live.js", a)
  if (a < 0 || b <= a) throw new Error("auto reload section boundaries missing")
  return code.slice(a, b)
}

function makeReloadEnv(overrides = {}) {
  let fakeNow = 0
  let reloads = 0
  const elems = { settings: { hidden: true }, todayMenu: { hidden: true } }
  const listeners = {}
  const sandbox = {
    performance: { now: () => fakeNow },
    addEventListener: (type, fn) => { listeners[type] = fn },
    document: { activeElement: null },
    $: (id) => elems[id] || null,
    state: { open: "" },
    openPicker: null,
    location: { reload: () => { reloads++ } },
    console: { log() {}, warn() {}, error() {} },
    ...overrides,
  }
  sandbox.globalThis = sandbox
  const ctx = vm.createContext(sandbox)
  vm.runInContext(reloadBlockSource(), ctx, { filename: "autoreload-block.js" })
  const maint = vm.runInContext("globalThis.__AgentOfficeMaintenance", ctx)
  return {
    maint, elems, listeners,
    state: sandbox.state,
    setOpenPicker: (v) => { sandbox.openPicker = v },
    setActiveEl: (el) => { sandbox.document.activeElement = el },
    setNow: (ms) => { fakeNow = ms },
    now: () => fakeNow,
    reloads: () => reloads,
    tickMs: () => vm.runInContext("autoReloadTickMs", ctx),
  }
}

const H = 3600 * 1000

test("default thresholds are 6h soft and 7h hard, and below soft threshold never reloads", () => {
  const e = makeReloadEnv()
  expect(e.maint.maxUptimeMs).toBe(6 * H)
  expect(e.maint.hardMaxMs).toBe(7 * H)
  expect(e.maint.inputQuietMs).toBe(30 * 1000)
  e.setNow(5 * H)
  expect(e.maint.getDeferReason()).toBe("below-threshold")
  expect(e.maint.checkNow()).toBe(false)
  expect(e.reloads()).toBe(0)
})

test("between soft and hard threshold, menu/picker/panel/input focus/recent input defer reload", () => {
  const e = makeReloadEnv()
  e.setNow(6.5 * H)
  e.elems.settings.hidden = false
  expect(e.maint.getDeferReason()).toBe("menu-open")
  e.elems.settings.hidden = true; e.elems.todayMenu.hidden = false
  expect(e.maint.getDeferReason()).toBe("menu-open")
  e.elems.todayMenu.hidden = true; e.state.open = "agent-key"
  expect(e.maint.getDeferReason()).toBe("agent-panel-open")
  e.state.open = ""; e.setOpenPicker({ close() {} })
  expect(e.maint.getDeferReason()).toBe("picker-open")
  e.setOpenPicker(null); e.setActiveEl({ tagName: "TEXTAREA", type: "" })
  expect(e.maint.getDeferReason()).toBe("input-focused")
  e.setActiveEl(null); e.listeners.pointerdown()
  expect(e.maint.getDeferReason()).toBe("recent-user-input")
  expect(e.maint.checkNow()).toBe(false)
  expect(e.reloads()).toBe(0)
})

test("7h hard ceiling overrides every avoidance condition simultaneously and reloads only once", () => {
  const e = makeReloadEnv()
  // Stack all avoidance conditions at once and keep them active past 7h
  e.elems.settings.hidden = false
  e.elems.todayMenu.hidden = false
  e.state.open = "panel-open"
  e.setOpenPicker({ close() {} })
  e.setActiveEl({ tagName: "INPUT", type: "text" })
  e.setNow(7 * H - 100)
  e.listeners.pointerdown()
  expect(e.maint.getDeferReason()).toBe("recent-user-input")
  expect(e.maint.checkNow()).toBe(false)
  expect(e.reloads()).toBe(0)
  // Cross hard ceiling with fresh input at the exact same moment
  e.setNow(7 * H + 10)
  e.listeners.keydown()
  expect(e.maint.getDeferReason()).toBe(null)
  expect(e.maint.checkNow()).toBe(true)
  expect(e.reloads()).toBe(1)
  expect(e.maint.reloaded).toBe(true)
  // Never reload twice once latched
  e.setNow(8 * H)
  expect(e.maint.checkNow()).toBe(false)
  expect(e.reloads()).toBe(1)
})

test("hard ceiling stays finite and >= soft threshold under custom override hooks", () => {
  expect(makeReloadEnv({ __AgentOfficeAutoReloadMs: 10 * H }).maint.hardMaxMs).toBe(10 * H)
  expect(makeReloadEnv({ __AgentOfficeAutoReloadHardMs: 2 * H }).maint.hardMaxMs).toBe(7 * H)
  expect(makeReloadEnv({ __AgentOfficeAutoReloadMs: 8 * H, __AgentOfficeAutoReloadHardMs: 6.5 * H }).maint.hardMaxMs).toBe(8 * H)
  expect(makeReloadEnv({ __AgentOfficeAutoReloadMs: 1000, __AgentOfficeAutoReloadHardMs: 1500 }).maint.hardMaxMs).toBe(1500)
})

test("quiet page past 6h soft threshold reloads once and checkbox focus is not text input focus", () => {
  const e = makeReloadEnv()
  e.setNow(6 * H + 31 * 1000)
  expect(e.maint.getDeferReason()).toBe(null)
  expect(e.maint.checkNow()).toBe(true)
  expect(e.reloads()).toBe(1)
  expect(e.maint.checkNow()).toBe(false)
  expect(e.reloads()).toBe(1)

  const e2 = makeReloadEnv()
  e2.setNow(6 * H + 31 * 1000)
  e2.setActiveEl({ tagName: "INPUT", type: "checkbox" })
  expect(e2.maint.getDeferReason()).toBe(null)
  e2.setActiveEl({ tagName: "INPUT", type: "radio" })
  expect(e2.maint.getDeferReason()).toBe(null)
  e2.setActiveEl({ tagName: "INPUT", type: "text" })
  expect(e2.maint.getDeferReason()).toBe("input-focused")
  e2.setActiveEl({ tagName: "DIV", isContentEditable: true })
  expect(e2.maint.getDeferReason()).toBe("input-focused")
  // Hard ceiling overrides even contentEditable focus
  e2.setNow(7 * H)
  expect(e2.maint.getDeferReason()).toBe(null)
}, 8000)

test("non-finite or negative overrides never disable finite hard ceiling and tick stays bounded", () => {
  for (const bad of [Infinity, NaN, -1, 0]) {
    const m = makeReloadEnv({ __AgentOfficeAutoReloadHardMs: bad }).maint
    expect(Number.isFinite(m.hardMaxMs)).toBe(true)
    expect(m.hardMaxMs).toBe(7 * H)
  }
  for (const bad of [Infinity, NaN, -5, 0]) {
    const m = makeReloadEnv({ __AgentOfficeAutoReloadMs: bad }).maint
    expect(m.maxUptimeMs).toBe(6 * H)
    expect(m.hardMaxMs).toBe(7 * H)
  }
  expect(makeReloadEnv({ __AgentOfficeAutoReloadQuietMs: -5 }).maint.inputQuietMs).toBe(30 * 1000)
  expect(makeReloadEnv({ __AgentOfficeAutoReloadQuietMs: 0 }).maint.inputQuietMs).toBe(0)
  const e = makeReloadEnv()
  expect(e.tickMs()).toBeGreaterThanOrEqual(250)
  expect(e.tickMs()).toBeLessThanOrEqual(30000)
}, 8000)

test("location.reload throwing is caught and never escapes or latches reloaded state", () => {
  const e = makeReloadEnv({ location: { reload() { throw new Error("reload blocked") } } })
  e.setNow(7 * H + 5)
  let threw = false
  let ret = null
  try { ret = e.maint.checkNow() } catch { threw = true }
  expect(threw).toBe(false)
  expect(ret).toBe(true)
  expect(e.maint.reloaded).toBe(false)
  expect(String(e.maint.reloadError)).toContain("reload blocked")
}, 8000)
