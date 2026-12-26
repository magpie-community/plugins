import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import vm from "node:vm"

const readLocal = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8")
const src = readLocal("./page/interchat-view.js")

function loadApi(doc) {
  const ctx = vm.createContext({ console, performance: { now: () => 0 }, ...(doc ? { document: doc } : {}) })
  ctx.globalThis = ctx
  vm.runInContext(src, ctx, { filename: "interchat-view.js" })
  return ctx.AgentOfficeInterchat
}
const API = loadApi()

const NOW = Date.now()
const agent = (key, title, inter = []) => ({ key, title, session: "session-" + key, inter, at: NOW })

function makeDom(stageW = 1280, stageH = 720, boxW = 300) {
  const makeEl = (tag) => {
    const el = {
      tagName: tag, attrs: {}, style: {}, children: [], hidden: false, textContent: "", title: "",
      setAttribute(k, v) { this.attrs[k] = String(v) },
      getAttribute(k) { return this.attrs[k] ?? null },
      removeAttribute(k) { delete this.attrs[k] },
      append(...nodes) { this.children.push(...nodes) },
      remove() {}, addEventListener() {},
      get innerHTML() { return this._html || "" },
      set innerHTML(v) { this._html = v },
    }
    Object.defineProperty(el, "offsetWidth", { get() { return el.hidden ? 0 : boxW } })
    Object.defineProperty(el, "offsetHeight", { get() { return el.hidden ? 0 : 24 } })
    return el
  }
  const doc = {
    documentElement: { lang: "zh-CN" },
    createElement: makeEl, createElementNS: (_, t) => makeEl(t),
    body: { classList: { contains: () => false } },
  }
  const api = loadApi(doc)
  const stage = makeEl("div")
  stage.clientWidth = stageW
  stage.clientHeight = stageH
  return { stage, view: api.createView(stage, { animate: false }) }
}

test("bubble label keeps group room truncated to first 8 chars, short kind and #W ref, full detail on hover", () => {
  const g = {
    senderTitle: "前端工程师 · 企微AI销售助手开发群", kind: "reply", overflow: 0,
    recipients: [{ key: "b", title: "需求分析师 · 企微AI销售助手开发群", workRef: "#W1234" }],
  }
  const label = API.groupLabel(g, "zh-CN")
  assert.equal(label, "前端工程师 → 需求分析师 · 企微AI销售助手… · 返回 · #W1234")
  assert.equal(API.titleLabelOf("安全审计 · 企微AI销售助手开发群"), "安全审计 · 企微AI销售助手…")
  assert.ok(!label.includes("开发群"), "room part truncated only, not omitted")
  const oldLabel = g.senderTitle + " → " + g.recipients[0].title + " · " + g.kind + " · #W1234"
  assert.ok(oldLabel.includes("企微AI销售助手开发群") && oldLabel.length >= 55 && label.length <= 42, "old untruncated label was >=55 chars and overflowed 280px; room-preserving label <=42 chars")
  assert.ok(API.groupFullLabel(g).includes("需求分析师 · 企微AI销售助手开发群") && API.groupFullLabel(g).includes("reply"))
  assert.equal(API.groupLabel(g, "en"), "前端工程师 → 需求分析师 · 企微AI销售助手… · reply · #W1234")
});

test("runtime envelopes (room/handoff/resume/continue/update from You or DS Bot) never create bubbles even with keys or workMap", () => {
  const m = new API.InterchatModel()
  const seed = [agent("chief", "Chief"), agent("me", "前端工程师 · 企微AI销售助手开发群")]
  m.baseline(seed)
  m.ingest([{ ...agent("chief", "Chief"), inter: [{ dir: "out", kind: "delegate_work", peer: "前端工程师", workRef: "#W1234", at: NOW }] }], { now: 1000, wallNow: NOW })
  m.clear()
  const list = [
    { ...agent("me", "前端工程师 · 企微AI销售助手开发群"), inter: [
      { dir: "in", kind: "handoff", peer: "DS Bot", workRef: "#W1234", peerKey: "ds", fromKey: "ds", at: NOW },
      { dir: "in", kind: "room", peer: "You", peerKey: "other", fromKey: "other", at: NOW },
      { dir: "in", kind: "continue", peer: "You", at: NOW },
      { dir: "in", kind: "resume", peer: "DS Bot", at: NOW },
      { dir: "in", kind: "update", peer: "You", at: NOW },
      { dir: "in", kind: "task-handoff", peer: "", workRef: "#W1234", at: NOW },
    ] },
    agent("ds", "DS Bot"),
    agent("other", "另一个会话"),
  ]
  m.ingest(list, { now: 2000, wallNow: NOW })
  assert.equal(m.groups.length, 0)
});

test("bubble CSS allows elastic width up to min(420px, viewport-24px) with hidden overflow and ellipsis, and asset stamps are fresh", () => {
  const css = readLocal("./page/style.css")
  const rule = css.split(/\r?\n/).find(l => l.includes(".interchat-bubble {")) || ""
  for (const need of ["box-sizing: border-box", "width: max-content", "max-width: min(420px, calc(100% - 24px))", "overflow: hidden", "text-overflow: ellipsis", "white-space: nowrap"]) {
    assert.ok(rule.includes(need), "missing CSS property: " + need)
  }
  const html = readLocal("./page/index.html")
  for (const f of ["style.css", "interchat-view.js"]) {
    const want = createHash("sha256").update(Buffer.from(readLocal("./page/" + f), "utf8")).digest("hex").slice(0, 12)
    assert.ok(html.includes(f + "?v=" + want), "index.html cache stamp fresh for " + f)
  }
});

test("cross-batch and recipient dedup fixes: cross-batch >4.5s same delegation merges; ask_back/answer out empty peer does not duplicate recipients; bandTone covers real roles", () => {
  // 1) cross-batch 6000ms
  {
    const m = new API.InterchatModel()
    const list = [agent("A", "Bot A"), agent("B", "Bot B")]
    m.baseline(list)
    m.ingest([{ ...list[0], inter: [{ dir: "out", kind: "delegate_work", peer: "Bot B", workRef: "#W3", at: NOW }] }, list[1]], { now: 1000, wallNow: NOW })
    m.ingest([list[0], { ...list[1], inter: [{ dir: "in", kind: "request", peer: "Bot A", workRef: "#W3", at: NOW + 5900 }] }], { now: 7000, wallNow: NOW + 5900 })
    assert.equal(m.groups.length, 1)
  }
  // 2) out ask_back / answer_work with peer="" and workRef
  {
    const m = new API.InterchatModel()
    const base = [agent("A", "Bot A"), agent("B", "Bot B")]
    m.baseline(base)
    m.ingest([{ ...base[0], inter: [{ dir: "out", kind: "delegate_work", peer: "Bot B", workRef: "#W4", at: NOW }] }, base[1]], { now: 1000, wallNow: NOW })
    m.clear()
    m.ingest([{ ...base[0], inter: [{ dir: "in", kind: "ask_back", peer: "Bot B", workRef: "#W4", peerKey: "B", at: NOW + 100 }] }, { ...base[1], inter: [{ dir: "out", kind: "ask_back", peer: "", workRef: "#W4", at: NOW + 110 }] }], { now: 2000, wallNow: NOW + 110 })
    assert.equal(m.groups.length, 1)
    assert.equal(m.groups[0].recipients.length, 1)
    assert.ok(!API.groupLabel(m.groups[0], "zh-CN").includes("Bot A, Bot A"))
  }
  // 3) bandTone mapping
  const tones = { delegate_work: "active", request: "active", report: "done", reply: "done", stopped: "fail", cancelled: "fail", cancel_work: "fail", queue: "queue", ask_back: "active", answer_work: "active", kickoff: "active", goal: "active" }
  for (const [k, v] of Object.entries(tones)) assert.equal(API.bandTone(k), v, "bandTone(" + k + ")")
})

test("computeBubbleLayout keeps bubbles inside viewport and view measures offsetWidth after unhiding", () => {
  const left = API.computeBubbleLayout({ x: 10, y: 5, boxW: 260, boxH: 24, stageW: 1280, stageH: 720 })
  assert.ok(left.x - 130 >= 0)
  const right = API.computeBubbleLayout({ x: 1275, y: 718, boxW: 260, boxH: 24, stageW: 1280, stageH: 720 })
  assert.ok(right.x + 130 <= 1280 && right.y - 24 >= 0 && right.y <= 720)

  const { stage, view } = makeDom(1280, 720, 300)
  const list = [agent("A", "前端工程师 · 群A"), agent("B", "需求分析师 · 群A")]
  view.setEnabled(true, list, null)
  view.sync([list[0], { ...list[1], inter: [{ dir: "in", kind: "reply", peer: "前端工程师", workRef: "#W1234", peerKey: "A", at: NOW }] }], { wallNow: NOW, now: 1000 })
  view.frame([{ key: "A", x: 30, y: 300, visible: true }, { key: "B", x: 1200, y: 300, visible: true }], { now: 1016, width: 1280, height: 720, scene: { setInteractions: () => ({}) } })
  const b = stage.children[1].children.find(el => el.className === "interchat-bubble" && !el.hidden)
  assert.ok(b)
  assert.equal(b._icHalfW, 150)
  assert.ok(b.style.transform.startsWith("translate3d(152.00px,"), "measured halfW=150 + margin 2 used, got " + b.style.transform)
  assert.ok(b.title.includes("群A"))
});
