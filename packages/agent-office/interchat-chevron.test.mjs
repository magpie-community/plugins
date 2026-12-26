import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"

const src = readFileSync(new URL("./page/interchat-view.js", import.meta.url), "utf8")

function makeEl(tag) {
  return {
    tagName: tag, attrs: {}, style: {}, children: [], hidden: false, textContent: "", offsetWidth: 180, _listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v) },
    getAttribute(k) { return this.attrs[k] ?? null },
    removeAttribute(k) { delete this.attrs[k] },
    append(...nodes) { this.children.push(...nodes) },
    remove() {},
    addEventListener(type, fn) { this._listeners[type] = fn },
    get innerHTML() { return this._html || "" },
    set innerHTML(v) { this._html = v },
  }
}

function setup(options = {}, withBodyClass = false) {
  const body = { classList: { contains: (c) => withBodyClass && c === "light" } }
  const document = { createElementNS: (_, tag) => makeEl(tag), createElement: (tag) => makeEl(tag), body }
  const ctx = vm.createContext({ console, document, performance: { now: () => 0 } })
  ctx.globalThis = ctx
  vm.runInContext(src, ctx, { filename: "interchat-view.js" })
  const stage = makeEl("div")
  const view = ctx.AgentOfficeInterchat.createView(stage, options)
  view.setEnabled(true, [], null)
  return { ctx, view, stage }
}

const groupOf = (stage, cls) => stage.children[0].children.find(el => el.getAttribute("class") === cls)
const tubesOf = (stage) => groupOf(stage, "interchat-chevron-group").children.filter(el => el.getAttribute("class") === "interchat-tube" && el.style.display !== "none")
const coresOf = (stage) => groupOf(stage, "interchat-core-group").children.filter(el => el.getAttribute("class") === "interchat-core" && el.style.display !== "none")

function parseTf(tf) {
  const m = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\) scale\(([\d.]+) ([\d.]+)\)/.exec(tf || "")
  if (!m) throw new Error("Unexpected transform: " + tf)
  return { x: Number(m[1]), y: Number(m[2]), angle: Number(m[3]), sx: Number(m[4]), sy: Number(m[5]) }
}

function runFanout(view, kind = "delegate_work") {
  const wall = 1_700_000_000_000
  const specs = [
    { key: "lead", title: "Chief", x: 130, y: 360 },
    { key: "a1", title: "研发", x: 1130, y: 90 },
    { key: "a2", title: "前端", x: 1130, y: 270 },
    { key: "a3", title: "测试", x: 1130, y: 450 },
    { key: "a4", title: "运维", x: 1130, y: 630 },
  ]
  const clean = specs.map(a => ({ ...a, at: wall, inter: [] }))
  view.setEnabled(false, clean, null)
  view.setEnabled(true, clean, null)
  const full = specs.map(a => ({
    ...a,
    inter: a.key === "lead" ? ["研发", "前端", "测试", "运维"].map(p => ({ dir: "out", peer: p, kind, at: wall })) : [],
  }))
  view.sync(full, { wallNow: wall, now: 1000 })
  return specs.map(a => ({ key: a.key, x: a.x, y: a.y, visible: true }))
}

const stubScene = { setInteractions: () => ({ degraded: [] }) }

test("settings defaults preserved: animate false, maxBands 0, speed 1 (0.25-4 clamp)", () => {
  const { view } = setup()
  assert.deepEqual(JSON.parse(JSON.stringify(view.getSettings())), { animate: false, maxBands: 0, speed: 1 })
  view.setSettings({ speed: 99 }); assert.equal(view.getSettings().speed, 4)
  view.setSettings({ speed: 0.05 }); assert.equal(view.getSettings().speed, 0.25)
  view.setSettings({ speed: "bad" }); assert.equal(view.getSettings().speed, 1)
})

test("dual-layer neon tubes share transforms and static positions never move", () => {
  const { view, stage } = setup()
  const anchors = runFanout(view)
  view.frame(anchors, { now: 1000, scene: stubScene, width: 1280, height: 720 })
  const tubes = tubesOf(stage), cores = coresOf(stage)
  assert.ok(tubes.length >= 30)
  assert.equal(tubes.length, cores.length)
  for (let i = 0; i < tubes.length; i++) {
    assert.equal(tubes[i].getAttribute("transform"), cores[i].getAttribute("transform"))
    assert.equal(tubes[i].getAttribute("stroke-width"), "3.8")
    assert.equal(cores[i].getAttribute("stroke-width"), "1.5")
    assert.equal(tubes[i].getAttribute("stroke-linejoin"), "miter")
  }
  const t1 = tubes.map(el => el.getAttribute("transform"))
  view.frame(anchors, { now: 1666, scene: stubScene, width: 1280, height: 720 })
  assert.deepEqual(tubes.map(el => el.getAttribute("transform")), t1)
})

test("energy wave forms continuous smooth neighbor gradient (no isolated on/off dots)", () => {
  const { view, stage } = setup({ animate: true })
  const anchors = runFanout(view)
  view.frame(anchors, { now: 1000, scene: stubScene, width: 1280, height: 720 })
  const els = coresOf(stage)
  const ops = els.map(el => Number(el.getAttribute("stroke-opacity")))
  assert.ok(ops.filter(o => o > 0.4).length >= 6, "bright wave group present")
  // Neighbor chevrons within the same lane transition smoothly: adjacent opacity delta stays bounded
  const lane0 = ops.slice(0, 10)
  let maxJump = 0
  for (let i = 1; i < lane0.length; i++) maxJump = Math.max(maxJump, Math.abs(lane0[i] - lane0[i - 1]))
  assert.ok(maxJump < 0.5, "max neighbor opacity jump should be <0.5 for smooth wave, got " + maxJump.toFixed(3))
  const colors = new Set(els.map(el => el.getAttribute("stroke")))
  assert.ok(colors.size >= 5, "continuous 64-step color gradient, distinct colors=" + colors.size)
})

test("flow is continuous with rAF dt and speed multiplier scales travel linearly (phase-travel measured)", () => {
  const travelOver = (speed, tStart, tEnd) => {
    const { view } = setup({ animate: true, speed })
    const anchors = runFanout(view)
    const opts = { scene: stubScene, width: 1280, height: 720 }
    view.frame(anchors, { ...opts, now: 1000 })
    view.frame(anchors, { ...opts, now: tStart })
    const trA = view.getFlowTravel().active
    view.frame(anchors, { ...opts, now: tEnd })
    return view.getFlowTravel().active - trA
  }
  const d20 = travelOver(1, 1016, 1036)
  const d40 = travelOver(1, 1016, 1056)
  assert.ok(d20 > 1, "20ms travel > 1px: " + d20)
  assert.ok(Math.abs(d40 / d20 - 2) < 0.02, "40ms/20ms phase travel ratio ~2: " + (d40 / d20).toFixed(4))
  const d20x2 = travelOver(2, 1016, 1036)
  assert.ok(Math.abs(d20x2 / d20 - 2) < 0.02, "speed 2x travel ratio ~2: " + (d20x2 / d20).toFixed(4))
})

test("switching speed or animate off freezes in place without teleporting to origin phase", () => {
  const { view, stage } = setup({ animate: true, speed: 1 })
  const anchors = runFanout(view)
  const opts = { scene: stubScene, width: 1280, height: 720 }
  view.frame(anchors, { ...opts, now: 1000 })
  view.frame(anchors, { ...opts, now: 1300 }) // travel advanced
  view.setSettings({ animate: false })
  view.frame(anchors, { ...opts, now: 1320 })
  const a = tubesOf(stage).map(el => { const p = parseTf(el.getAttribute("transform")); return [p.x, p.y] })
  view.frame(anchors, { ...opts, now: 1900 })
  const b = tubesOf(stage).map(el => { const p = parseTf(el.getAttribute("transform")); return [p.x, p.y] })
  assert.deepEqual(b, a, "turning animation off freezes at current spot")
  assert.ok(Math.abs(a[10][0] - 174.53) > 15, "frozen position is mid-flow, not reset to t=0 phase")
})

test("arrival ripple rings render and animate only when animate on, reducedMotion disables filter", () => {
  const { view, stage } = setup({ animate: true })
  const anchors = runFanout(view)
  const glow = groupOf(stage, "interchat-chevron-group")
  view.frame(anchors, { now: 1000, scene: stubScene, width: 1280, height: 720 })
  const shownAt1 = glow.children.filter(el => el.getAttribute("class") === "interchat-ripple" && el.style.display !== "none")
  assert.ok(shownAt1.length >= 2, "ripples visible, got " + shownAt1.length)
  view.frame(anchors, { now: 1400, reducedMotion: true, scene: stubScene, width: 1280, height: 720 })
  assert.equal(glow.getAttribute("filter"), "none")
  const tubesA = tubesOf(stage).map(el => parseTf(el.getAttribute("transform")))
  view.frame(anchors, { now: 1900, reducedMotion: true, scene: stubScene, width: 1280, height: 720 })
  const tubesB = tubesOf(stage).map(el => parseTf(el.getAttribute("transform")))
  assert.deepEqual(tubesB.map(p => [p.x, p.y]), tubesA.map(p => [p.x, p.y]))
})

test("light theme uses dark high-contrast cores instead of white", () => {
  const { view, stage } = setup({ animate: false }, true)
  const anchors = runFanout(view)
  view.frame(anchors, { now: 1000, scene: stubScene, width: 1280, height: 720 })
  for (const c of coresOf(stage)) {
    assert.ok(c.getAttribute("stroke").startsWith("rgb("), "light core color=" + c.getAttribute("stroke"))
    const m = /rgb\((\d+),(\d+),(\d+)\)/.exec(c.getAttribute("stroke"))
    assert.ok(Number(m[1]) + Number(m[2]) + Number(m[3]) < 600, "core not near-white in light theme")
  }
})

test("seamless global loop: advancing travel by exactly LOOP_PX restores identical screen state across all lanes", () => {
  const { view, stage } = setup({ animate: true, speed: 1 })
  const anchors = runFanout(view)
  const opts = { scene: stubScene, width: 1280, height: 720 }
  view.frame(anchors, { ...opts, now: 1000 })
  const snap = () => {
    const tubes = tubesOf(stage).map(el => [el.getAttribute("transform"), el.getAttribute("stroke-opacity"), el.getAttribute("stroke")].join("|"))
    const cores = coresOf(stage).map(el => [el.getAttribute("transform"), el.getAttribute("stroke-opacity"), el.getAttribute("stroke")].join("|"))
    return { tubes: tubes.sort(), cores: cores.sort() }
  }
  const base = snap()
  const startTravel = view.getFlowTravel().active
  const goal = startTravel + view.getLoopPx()
  let now = 1000, curTravel = startTravel, guard = 0
  while (curTravel < goal - 1e-7 && guard++ < 1000) {
    const remain = goal - curTravel
    const dtMs = Math.min(50, (remain / 132) * 1000)
    now += dtMs
    view.frame(anchors, { ...opts, now })
    curTravel = view.getFlowTravel().active
  }
  const after = snap()
  assert.deepEqual(after.tubes, base.tubes)
  assert.deepEqual(after.cores, base.cores)
})

test("glowing ribbon bed exists in three layers, inner core 9px, tail-to-head gradient, visible in static default", () => {
  const { view, stage } = setup() // animate=false default
  const anchors = runFanout(view)
  view.frame(anchors, { now: 1000, scene: stubScene, width: 1280, height: 720 })
  const glow = groupOf(stage, "interchat-chevron-group")
  const vis = (cls) => glow.children.filter(el => el.getAttribute("class") === cls && el.style.display !== "none")
  const auras = vis("interchat-aura"), beds = vis("interchat-ribbon-bed"), coresB = vis("interchat-ribbon-core")
  assert.equal(beds.length, 4, "4 fanout glowing ribbon beds")
  assert.equal(auras.length, 4)
  assert.equal(coresB.length, 4)
  assert.equal(beds[0].getAttribute("stroke-width"), "18")
  assert.equal(coresB[0].getAttribute("stroke-width"), "9")
  assert.ok(beds[0].getAttribute("stroke").startsWith("url(#interchat-bed-grad-"))
  // Verify referenced gradient stops have tail-dim -> head-bright opacity gradient and match state color
  const defs = stage.children[0].children[0]
  const gradId = beds[0].getAttribute("stroke").slice(5, -1)
  const grad = defs.children.find(g => g.getAttribute("id") === gradId)
  assert.ok(grad, "gradient element exists in defs")
  const stops = grad.children.map(s => Number(s.getAttribute("stop-opacity")))
  assert.ok(stops[0] < stops[1] && stops[1] < stops[2], "tail-dim head-bright gradient stops: " + stops.join(","))
  assert.ok(stops[2] >= 0.2, "band body visibly present in static mode without overpowering chevrons")
})
