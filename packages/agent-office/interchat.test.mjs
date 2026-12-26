import { test } from "bun:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { readDsh, toolLine, INTER_MAX } from "./lib/readers.mjs"
import "./page/model.js"

const now = Date.parse("2026-12-16T12:00:00Z")
const event = (type, data, time = now) => ({ type, time, data })
const read = (events) => readDsh(events.map((e) => JSON.stringify(e)).join("\n"), "session-test", { now })

test("PTC dispatch start records an outbound delegation without the goal body", () => {
  const s = read([event("tool/ptc-dispatch-start", { subCallId: "call-1", name: "delegate_work", arguments: { to: "Review Agent", goal: "private goal text" } })])
  assert.equal(s.inter.length, 1)
  assert.equal(s.inter[0].dir, "out")
  assert.equal(s.inter[0].peer, "Review Agent")
  assert.equal(s.inter[0].kind, "delegate_work")
  assert.ok(!s.step.includes("private goal text"))
})

test("PTC dispatch result fills the work reference and clears pending", () => {
  const s = read([
    event("tool/ptc-dispatch-start", { subCallId: "call-1", name: "delegate_work", arguments: { to: "Review Agent", goal: "private goal text" } }),
    event("tool/ptc-dispatch", { subCallId: "call-1", content: "Delegated work #W42 to Review Agent." }, now + 1000),
  ])
  assert.equal(s.inter[0].workRef, "#W42")
  assert.equal(s.pending.length, 0)
})

test("top-level delegate_work also records direction and work reference", () => {
  const s = read([
    event("tool/call", { callId: "call-2", name: "delegate_work", arguments: { to: "My Agent", goal: "private goal text" } }),
    event("tool/result", { message: { toolCallId: "call-2", content: "Delegated work #W43 to My Agent." } }, now + 1000),
  ])
  assert.equal(s.inter[0].dir, "out")
  assert.equal(s.inter[0].peer, "My Agent")
  assert.equal(s.inter[0].workRef, "#W43")
})

test("bot-origin user messages become inbound activity without counting as user turns", () => {
  const s = read([
    event("user/message", {
      source: { kind: "bot", role: "reply", senderName: "Review Agent" },
      content: [{ type: "text", text: "[Work #W44 completed by Review Agent]" }],
    }),
  ])
  assert.equal(s.inter.length, 1)
  assert.equal(s.inter[0].dir, "in")
  assert.equal(s.inter[0].kind, "reply")
  assert.equal(s.inter[0].peer, "Review Agent")
  assert.equal(s.inter[0].workRef, "#W44")
  assert.equal(s.turns, 0)
})

test("non-delegation tools and malformed bot sources are ignored safely", () => {
  const s = read([
    event("tool/call", { callId: "call-3", name: "read_file", arguments: { file_path: "a.txt" } }),
    event("user/message", { source: { kind: "bot" }, content: "no sender" }),
    event("tool/ptc-dispatch", { content: "orphan result" }),
  ])
  assert.equal(s.inter.length, 1)
  assert.equal(s.inter[0].peer, "")
  assert.equal(s.inter[0].workRef, "")
})

test("interchat history is bounded to twelve events", () => {
  const events = []
  for (let i = 0; i < INTER_MAX + 5; i++) events.push(event("tool/call", { callId: "call-" + i, name: "note_bot", arguments: { to: "My Agent", note: "private note" } }))
  const s = read(events)
  assert.equal(s.inter.length, INTER_MAX)
  assert.equal(s.inter[0].kind, "note_bot")
})

test("toolLine keeps work identifiers but not answer or goal bodies", () => {
  assert.equal(toolLine("delegate_work", { to: "My Agent", goal: "private goal text" }), "delegate_work · My Agent")
  assert.equal(toolLine("answer_work", { work_id: "W45", answer: "private answer text" }), "answer_work · W45")
  assert.equal(toolLine("read_file", { file_path: "a.txt", target: "My Agent" }), "read_file · a.txt")
})

test("panel reset clears the interchat render signature", () => {
  const app = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")
  assert.match(app, /delete P\.inter\.dataset\.sig/)
})

test("the package declares interchat off by default", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  assert.equal(pkg.magpie.options.interchat, false)
})

test("model aggregates peers and keeps the feature off by default", () => {
  const M = globalThis.AgentOfficeModel
  const inter = [
    { dir: "out", kind: "delegate_work", peer: "Review Agent", workRef: "#W46", at: now - 2000 },
    { dir: "in", kind: "reply", peer: "Review Agent", workRef: "#W46", at: now - 1000 },
    { dir: "out", kind: "note_bot", peer: "My Agent", workRef: "", at: now },
  ]
  const summary = M.interSummary(inter)
  assert.equal(summary.length, 2)
  assert.equal(summary[0].peer, "My Agent")
  assert.equal(summary[1].in, 1)
  assert.equal(summary[1].out, 1)
  const snap = { sessions: [{ key: "s1", agent: "dsh", title: "Session", updated: now, phase: "done", inter }] }
  assert.equal(M.DEFAULTS.interchat, false)
  assert.equal(M.agents(snap, now, { interchat: false })[0].inter, undefined)
  assert.equal(M.agents(snap, now, { interchat: true })[0].inter.length, 3)
})

test("the package declares the interchat scene off by default", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  assert.equal(pkg.magpie.options.interchatScene, false)
})

test("the scene overlay module is bounded and expiring", () => {
  const src = readFileSync(new URL("./page/interchat-view.js", import.meta.url), "utf8")
  assert.match(src, /LIMITS = Object\.freeze\(\{ groups: 4, participants: 12, recipients: 4 \}\)/)
  assert.match(src, /TTL_MS = 9000/)
  assert.match(src, /global\.AgentOfficeInterchat/)
})

test("the scene switch is gated on the interchat panel switch", () => {
  const app = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")
  assert.match(app, /optInterScene"\)\.disabled = !view\.interchat/)
})

test("light-trail ribbon options default to static, unlimited bands, and 1x speed", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  assert.equal(pkg.magpie.options.interchatAnimate, false)
  assert.equal(pkg.magpie.options.interchatMaxBands, 0)
  assert.equal(pkg.magpie.options.interchatSpeed, 1)
  const M = globalThis.AgentOfficeModel
  assert.equal(M.DEFAULTS.interchatAnimate, false)
  assert.equal(M.DEFAULTS.interchatMaxBands, 0)
  assert.equal(M.DEFAULTS.interchatSpeed, 1)
  for (const lang of ["en", "zh-CN", "zh-TW", "de", "ja"]) {
    const w = M.text(lang)
    assert.ok(w.interchatAnimate && w.interchatMaxBands && w.interchatSpeed)
  }
})

test("settings menu declares and wires animate / maxBands / speed controls", () => {
  const html = readFileSync(new URL("./page/index.html", import.meta.url), "utf8")
  assert.match(html, /id="optInterAnimate"/)
  assert.match(html, /id="optInterMaxBands"[^>]*min="0"/)
  assert.match(html, /id="optInterSpeed"[^>]*min="0\.25"[^>]*max="4"/)
  const app = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")
  assert.match(app, /setSettings\?\.\(\{ animate: view\.interchatAnimate, maxBands: view\.interchatMaxBands, speed: view\.interchatSpeed \}\)/)
  assert.match(app, /interchatAnimate: view\.interchatAnimate, interchatMaxBands: view\.interchatMaxBands, interchatSpeed: view\.interchatSpeed/)
})

test("interchat-view settings clamp speed to 0.25-4 and keep animate off by default", async () => {
  const vm = await import("node:vm")
  const src = readFileSync(new URL("./page/interchat-view.js", import.meta.url), "utf8")
  const makeEl = () => ({ attrs: {}, style: {}, children: [], hidden: false, setAttribute(k, v) { this.attrs[k] = String(v) }, getAttribute(k) { return this.attrs[k] ?? null }, append(...n) { this.children.push(...n) }, remove() {} })
  const document = { createElementNS: () => makeEl(), createElement: () => makeEl(), body: { classList: { contains: () => false } } }
  const ctx = vm.createContext({ console, document, performance: { now: () => 0 } })
  ctx.globalThis = ctx
  vm.runInContext(src, ctx)
  const view = ctx.AgentOfficeInterchat.createView(makeEl())
  assert.equal(view.getSettings().animate, false)
  assert.equal(view.getSettings().maxBands, 0)
  assert.equal(view.getSettings().speed, 1)
  view.setSettings({ speed: 10, maxBands: -3, animate: true })
  assert.equal(view.getSettings().speed, 4)
  assert.equal(view.getSettings().maxBands, 0)
  assert.equal(view.getSettings().animate, true)
  view.setSettings({ speed: 0.05 })
  assert.equal(view.getSettings().speed, 0.25)
})
