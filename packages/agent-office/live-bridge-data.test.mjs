import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import vm from "node:vm"

const appCode = readFileSync(new URL("./page/app.js", import.meta.url), "utf8")

function loadBlockSource(code = appCode) {
  const a = code.indexOf("  // ---- reading live.js ---------------------------------------------------")
  const b = code.indexOf("  function snapshot(now) {", a)
  if (a < 0 || b <= a) throw new Error("reading live.js section boundaries missing")
  return code.slice(a, b)
}

function makeHarness(opts = {}) {
  const hostTextRef = { t: opts.initialText || ("globalThis.AgentOfficeLive = " + JSON.stringify({ written: 1000, seq: 1 }) + "\n") }
  let rpcHandler = null
  let messageListener = null
  let fakePerf = 1000
  const selfEcho = !!opts.selfEcho
  const appendedScripts = []
  const refreshCalls = []
  const rpcRequests = []
  const ctxRef = { ctx: null }
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    window: null,
    URL, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer,
    performance: { now: () => fakePerf },
    setTimeout, clearTimeout,
    location: { href: "http://page.test/index.html" },
    magpie: { visible: opts.visible !== false },
    state: { loaded: false, snap: null },
    refresh: (arg) => { refreshCalls.push(arg) },
    addEventListener: (type, fn) => { if (type === "message") messageListener = fn },
    document: {
      createElement: (tag) => ({ tag, src: "", onload: null, onerror: null, remove() { this.removed = true } }),
      head: {
        append: (s) => {
          appendedScripts.push(s)
          setTimeout(() => {
            vm.runInContext("globalThis.AgentOfficeLive = { written: 4000, fallback: true }", ctxRef.ctx)
            if (s.onload) s.onload()
          }, 0)
        },
      },
    },
  }
  const parentObj = selfEcho ? null : {
    postMessage: (msg) => {
      rpcRequests.push(msg)
      if (opts.manualReply) return
      const res = rpcHandler ? rpcHandler(msg) : { result: { type: "text/javascript", data: new TextEncoder().encode(hostTextRef.t).buffer } }
      setTimeout(() => {
        if (messageListener) messageListener({ source: parentObj, data: { magpie: 1, id: msg.id, ...(res.error ? { error: res.error } : { result: res.result }) } })
      }, 0)
    },
  }
  if (selfEcho) {
    sandbox.postMessage = (msg) => {
      rpcRequests.push(msg)
      if (msg.method && messageListener) messageListener({ source: vm.runInContext("parent", ctxRef.ctx), data: msg })
      setTimeout(() => {
        if (messageListener) messageListener({ source: vm.runInContext("parent", ctxRef.ctx), data: { magpie: 1, id: msg.id, result: { type: "text/javascript", data: new TextEncoder().encode(hostTextRef.t).buffer } } })
      }, 0)
    }
    sandbox.parent = sandbox
  } else {
    sandbox.parent = parentObj
  }
  if (opts.noBridge) sandbox.parent = sandbox // standalone page: parent === window
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  const ctx = vm.createContext(sandbox)
  ctxRef.ctx = ctx
  vm.runInContext(loadBlockSource(), ctx, { filename: "live-block.js" })
  return {
    ctx, sandbox, appendedScripts, refreshCalls, rpcRequests,
    setText: (t) => { hostTextRef.t = t },
    setRpc: (fn) => { rpcHandler = fn },
    advancePerf: (ms) => { fakePerf += ms },
    emitMessage: (ev) => { if (messageListener) messageListener(ev) },
    load: () => vm.runInContext("load()", ctx),
    stats: () => vm.runInContext("globalThis.__AgentOfficeLiveLoad", ctx),
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test("bridge asset channel loads JSON without adding <script> tags and skips unchanged bytes", async () => {
  expect(loadBlockSource()).not.toMatch(/\bfetch\(/)
  const h = makeHarness()
  await h.load()
  const st1 = h.stats()
  expect(h.sandbox.state.loaded).toBe(true)
  expect(h.sandbox.state.snap.written).toBe(1000)
  expect(st1.channel).toBe("bridge-asset")
  expect(st1.parsed).toBe(1)
  expect(st1.scriptLoads).toBe(0)
  expect(h.appendedScripts.length).toBe(0)
  expect(h.sandbox.AgentOfficeLive.written).toBe(1000)
  expect(h.refreshCalls.length).toBe(1)
  await h.load()
  expect(h.stats().unchanged).toBe(1)
  expect(h.stats().parsed).toBe(1)
  expect(h.refreshCalls.length).toBe(1)
  h.setText("globalThis.AgentOfficeLive = " + JSON.stringify({ written: 2000, seq: 2 }) + "\n")
  await h.load()
  expect(h.sandbox.state.snap.written).toBe(2000)
  expect(h.stats().parsed).toBe(2)
  expect(h.refreshCalls.length).toBe(2)
  expect(h.appendedScripts.length).toBe(0)
  expect(h.rpcRequests.every((r) => r.method === "asset" && r.magpie === 1)).toBe(true)
})

test("no host bridge (parent === window) loads fixed-URL script directly without RPC timeout and at 1s cadence", async () => {
  const h = makeHarness({ noBridge: true })
  expect(vm.runInContext("parent === window", h.ctx)).toBe(true)
  expect(vm.runInContext("LIVE_POLL_MS", h.ctx)).toBe(1000)

  const t0 = Date.now()
  await h.load()
  const dt = Date.now() - t0
  expect(dt).toBeLessThan(500) // must NOT wait for the 2.5s asset RPC timeout on standalone pages
  expect(h.rpcRequests.length).toBe(0) // never attempts asset RPC when there is no host bridge
  expect(h.appendedScripts.length).toBe(1)
  expect(h.appendedScripts[0].src).toBe("live.js") // fixed address, no ?t= cache buster
  expect(h.sandbox.state.snap.written).toBe(4000)
  expect(h.sandbox.state.loaded).toBe(true)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)

  // Subsequent looks 1s apart each load the script immediately: no 5s throttle
  h.advancePerf(1000)
  await h.load()
  h.advancePerf(1000)
  await h.load()
  expect(h.appendedScripts.length).toBe(3)
  expect(h.stats().scriptLoads).toBe(3)
  expect(h.stats().channel).toBe("script-fallback")
  expect(h.rpcRequests.length).toBe(0)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
}, 8000)

test("only the balanced JSON object is parsed; trailing script text is never executed", async () => {
  const h = makeHarness()
  h.setText("globalThis.AgentOfficeLive = {\"written\":3000,\"note\":\"} { string brace\"}; globalThis.__pwned = { ran: true };\n")
  await h.load()
  expect(h.sandbox.state.snap.written).toBe(3000)
  expect(h.sandbox.state.snap.note).toBe("} { string brace")
  expect(vm.runInContext("typeof globalThis.__pwned", h.ctx)).toBe("undefined")
  h.setText("globalThis.AgentOfficeLive = {broken json}\n")
  await h.load()
  expect(h.sandbox.state.snap.written).toBe(3000)
  expect(h.appendedScripts.length).toBe(0)
})

test("asset fallback: No such call or repeated failures switch to fixed-URL script", async () => {
  const h2 = makeHarness()
  h2.setRpc(() => ({ error: "No such call: asset" }))
  await h2.load()
  await sleep(20)
  expect(h2.appendedScripts.length).toBe(1)
  expect(h2.appendedScripts[0].src).toBe("live.js")
  expect(h2.stats().channel).toBe("script-fallback")
  expect(h2.stats().scriptLoads).toBe(1)
  expect(h2.sandbox.state.snap.written).toBe(4000)
  const h3 = makeHarness()
  h3.setRpc(() => ({ error: "disk busy" }))
  await h3.load()
  await sleep(20)
  expect(h3.appendedScripts.length).toBe(1)
})

test("script fallback path has no 5s throttle and loads on each 1s poll without wedging loading", async () => {
  const h = makeHarness()
  h.setRpc(() => ({ error: "No such call: asset" }))
  await h.load()
  await sleep(20)
  expect(h.appendedScripts.length).toBe(1)
  expect(h.sandbox.state.loaded).toBe(true)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)

  // Once sticky fallback is on (No such call), every subsequent poll loads script without 5s throttle
  h.advancePerf(1000)
  await h.load()
  await sleep(20)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
  h.advancePerf(1000)
  await h.load()
  await sleep(20)
  expect(h.appendedScripts.length).toBe(3)
  expect(h.stats().scriptLoads).toBe(3)
  expect(h.appendedScripts.every((s) => s.src === "live.js")).toBe(true)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
}, 8000)

test("sticky fallback after 3 consecutive asset failures stops asset RPCs and never wedges", async () => {
  const h = makeHarness()
  h.setRpc(() => ({ error: "disk busy" }))
  await h.load()
  await sleep(20)
  expect(h.appendedScripts.length).toBe(1) // immediate fallback on initial failure (no prior snapshot)
  expect(vm.runInContext("assetChannelBroken", h.ctx)).toBe(false)
  h.advancePerf(1000)
  await h.load() // fail 2: not sticky yet, state.loaded already true so stays on bridge for now
  h.advancePerf(1000)
  await h.load() // fail 3: sticky fallback engaged and immediately loads via script
  await sleep(20)
  expect(h.appendedScripts.length).toBe(2)
  expect(vm.runInContext("assetChannelBroken", h.ctx)).toBe(true)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)

  // Sticky fallback polls load script every 1s and never send more asset RPCs
  const rpcBefore = h.rpcRequests.length
  h.advancePerf(1000)
  await h.load()
  await sleep(20)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
  h.advancePerf(1000)
  await h.load()
  await sleep(20)
  expect(h.appendedScripts.length).toBe(4)
  expect(h.rpcRequests.length).toBe(rpcBefore)
  expect(vm.runInContext("pendingAssetCalls.size", h.ctx)).toBe(0)
}, 8000)

test("bridge RPC message filtering ignores wrong source, tag, unknown ids and non-reply payloads", async () => {
  const h = makeHarness({ manualReply: true })
  // Stray messages before any request must be harmless
  h.emitMessage({ source: {}, data: { magpie: 1, id: "assetLive999", result: { data: new ArrayBuffer(0) } } })
  h.emitMessage({ source: vm.runInContext("parent", h.ctx), data: { magpie: 1, id: "assetLive999", result: { data: new ArrayBuffer(0) } } })
  expect(h.stats().assetErrors).toBe(0)

  const p = h.load()
  const req = h.rpcRequests[0]
  expect(req.method).toBe("asset")
  const par = vm.runInContext("parent", h.ctx)
  const goodRes = { type: "text/javascript", data: new TextEncoder().encode("globalThis.AgentOfficeLive = {\"written\":7777}\n").buffer }

  // Wrong source
  h.emitMessage({ source: {}, data: { magpie: 1, id: req.id, result: goodRes } })
  // Wrong protocol tag
  h.emitMessage({ source: par, data: { magpie: 0, id: req.id, result: goodRes } })
  // Wrong id prefix
  h.emitMessage({ source: par, data: { magpie: 1, id: "otherPrefix", result: goodRes } })
  // Neither result nor error
  h.emitMessage({ source: par, data: { magpie: 1, id: req.id } })

  expect(h.stats().parsed).toBe(0)
  expect(vm.runInContext("pendingAssetCalls.size", h.ctx)).toBe(1)

  // Genuine reply resolves it; late duplicate is ignored after removal from pending map
  h.emitMessage({ source: par, data: { magpie: 1, id: req.id, result: goodRes } })
  await p
  expect(h.sandbox.state.snap.written).toBe(7777)
  expect(h.stats().parsed).toBe(1)
  h.emitMessage({ source: par, data: { magpie: 1, id: req.id, result: goodRes } })
  expect(h.stats().parsed).toBe(1)
  expect(vm.runInContext("pendingAssetCalls.size", h.ctx)).toBe(0)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
}, 8000)

test("asset RPC timeout rejects cleanly, releases loading, cleans pending map and ignores late reply", async () => {
  const h = makeHarness({ manualReply: true })
  const t0 = Date.now()
  await h.load()
  const dt = Date.now() - t0
  expect(dt).toBeGreaterThanOrEqual(2400)
  expect(dt).toBeLessThan(6000)
  expect(h.stats().lastError).toContain("asset timeout")
  expect(h.stats().assetErrors).toBeGreaterThanOrEqual(1)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
  expect(vm.runInContext("pendingAssetCalls.size", h.ctx)).toBe(0)

  const par = vm.runInContext("parent", h.ctx)
  const reqId = h.rpcRequests[0].id
  h.emitMessage({ source: par, data: { magpie: 1, id: reqId, result: { type: "text/javascript", data: new TextEncoder().encode("globalThis.AgentOfficeLive = {\"written\":8888}").buffer } } })
  expect(h.stats().parsed).toBe(0)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
}, 10000)

test("decodeAssetBytes accepts Uint8Array, DataView, byte arrays, nested arrays and UTF-8 BOM", async () => {
  const h = makeHarness()
  const enc = new TextEncoder()
  const mk = (n) => enc.encode("globalThis.AgentOfficeLive = " + JSON.stringify({ written: n }) + "\n")
  const cases = [
    { n: 101, wrap: (u) => ({ data: u }) },
    { n: 102, wrap: (u) => ({ data: new DataView(u.buffer, u.byteOffset, u.byteLength) }) },
    { n: 103, wrap: (u) => ({ data: Array.from(u) }) },
    { n: 104, wrap: (u) => ({ data: { data: Array.from(u) } }) },
    { n: 105, wrap: () => ({ data: enc.encode("\uFEFFglobalThis.AgentOfficeLive = " + JSON.stringify({ written: 105 }) + "\n") }) },
  ]
  let expectParsed = 1
  await h.load()
  for (const c of cases) {
    h.setRpc(() => ({ result: c.wrap(mk(c.n)) }))
    await h.load()
    expect(h.sandbox.state.snap.written).toBe(c.n)
    expect(h.stats().parsed).toBe(expectParsed + 1)
    expectParsed++
    expect(vm.runInContext("loading", h.ctx)).toBe(false)
  }
}, 8000)

test("load() never rejects when bridge throws synchronously, and skips polling while hidden", async () => {
  const h = makeHarness()
  h.sandbox.parent = { postMessage() { throw new Error("bridge gone") } }
  await h.load()
  await sleep(20)
  expect(vm.runInContext("loading", h.ctx)).toBe(false)
  expect(h.stats().assetErrors).toBe(1)
  expect(h.sandbox.state.loaded).toBe(true) // initial failure rendered via fallback script

  // document.hidden directly gates looking() inside the extracted block
  const h2 = makeHarness()
  h2.sandbox.document.hidden = true
  await h2.load()
  expect(h2.rpcRequests.length).toBe(0)
  h2.sandbox.document.hidden = false
  await h2.load()
  expect(h2.rpcRequests.length).toBe(1)

  // Initial magpie.visible=false sets shown=false for the block
  const h3 = makeHarness({ visible: false })
  await h3.load()
  expect(h3.rpcRequests.length).toBe(0)
  expect(h3.stats().polls).toBe(0)
}, 8000)
test("point4 counter resets on unchanged success between isolated timeouts (no sticky latch)", async () => {
  const h = makeHarness() // bridge host, initial load succeeds first
  await h.load()
  expect(h.sandbox.state.loaded).toBe(true)
  expect(vm.runInContext("consecutiveAssetFails", h.ctx)).toBe(0)
  const unchangedBefore = h.stats().unchanged

  // One timeout (counter -> 1), then a SUCCESSFUL read returning the SAME bytes as last time (unchanged branch)
  h.setRpc(() => ({ error: "disk busy" }))
  await h.load()
  await sleep(10)
  expect(vm.runInContext("consecutiveAssetFails", h.ctx)).toBe(1)
  // restore default good response with identical host text (unchanged content!)
  h.setRpc(() => ({ result: { type: "text/javascript", data: new TextEncoder().encode("globalThis.AgentOfficeLive = " + JSON.stringify({ written: 1000, seq: 1 }) + "\n").buffer } }))
  await h.load()
  expect(h.stats().unchanged).toBe(unchangedBefore + 1) // proves we hit the unchanged early-return branch
  expect(vm.runInContext("consecutiveAssetFails", h.ctx)).toBe(0) // point 4: counter must reset on unchanged success

  // Repeat 4 more separated timeout+unchanged-success cycles: counter must never accumulate to 3
  for (let i = 0; i < 4; i++) {
    h.setRpc(() => ({ error: "disk busy" }))
    await h.load()
    await sleep(10)
    expect(vm.runInContext("consecutiveAssetFails", h.ctx)).toBe(1)
    expect(vm.runInContext("assetChannelBroken", h.ctx)).toBe(false)
    h.setRpc(() => ({ result: { type: "text/javascript", data: new TextEncoder().encode("globalThis.AgentOfficeLive = " + JSON.stringify({ written: 1000, seq: 1 }) + "\n").buffer } }))
    await h.load()
    expect(vm.runInContext("consecutiveAssetFails", h.ctx)).toBe(0)
    expect(vm.runInContext("assetChannelBroken", h.ctx)).toBe(false)
  }
  expect(vm.runInContext("assetChannelBroken", h.ctx)).toBe(false)
}, 8000)

test("auto reload (6h soft / 7h hard ceiling and maintenance hooks) is completely removed", () => {
  for (const sym of ["AUTO_RELOAD", "autoReload", "checkAutoReload", "__AgentOfficeMaintenance", "__AgentOfficeAutoReload", "location.reload", "hardMaxMs"]) {
    expect(appCode).not.toContain(sym)
  }
  expect(appCode).not.toContain("SCRIPT_FALLBACK_INTERVAL_MS")
  expect(appCode).not.toContain("lastScriptLoadAt")
})
