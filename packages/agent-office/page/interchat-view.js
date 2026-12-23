(function (global) {
  "use strict"

  const LIMITS = Object.freeze({ groups: 4, participants: 12, recipients: 4 })
  const TTL_MS = 9000
  const MAX_EVENT_AGE_MS = 10000
  const FANOUT_WINDOW_MS = 800
  const CLOCK_SKEW_MS = 2000
  const SVG_NS = "http://www.w3.org/2000/svg"
  const normalizeName = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase()
  const eventId = (sourceKey, event) => [sourceKey, event?.dir || "", normalizeName(event?.peer), event?.kind || "", event?.workRef || "", event?.at || 0].join("|")
  const visibleAnchor = (anchor) => !!anchor && anchor.visible !== false

  function titleIndex(list) {
    const index = new Map()
    for (const agent of Array.isArray(list) ? list : []) {
      if (!agent || typeof agent.key !== "string") continue
      const key = normalizeName(agent.title)
      if (!key) continue
      const prior = index.get(key)
      if (!prior || Number(agent.at || 0) > Number(prior.at || 0)) index.set(key, agent)
    }
    return index
  }

  class InterchatModel {
    constructor(options = {}) {
      this.ttl = Number(options.ttl) > 0 ? Number(options.ttl) : TTL_MS
      this.maxAge = Number(options.maxAge) > 0 ? Number(options.maxAge) : MAX_EVENT_AGE_MS
      this.reset()
    }

    reset() {
      this.initialized = false
      this.baselineOnNextIngest = false
      this.seen = new Set()
      this.groups = []
    }

    baseline(list, deferNext) {
      const wasInitialized = this.initialized
      const nextSeen = new Set()
      let hasNewEvent = false
      for (const agent of Array.isArray(list) ? list : []) {
        for (const event of Array.isArray(agent?.inter) ? agent.inter : []) {
          const id = eventId(agent.key, event)
          if (!this.seen.has(id)) hasNewEvent = true
          nextSeen.add(id)
        }
      }
      this.seen = nextSeen
      this.groups = []
      // A stale re-baseline defers one fresh ingest (W2044). A baseline that
      // already contains new events is itself fresh and must not swallow C.
      this.baselineOnNextIngest = deferNext ?? (wasInitialized && !hasNewEvent)
      this.initialized = true
    }

    clear() { this.groups = [] }

    prune(now) {
      this.groups = this.groups.filter((group) => group.expiresAt > now)
      return this.groups
    }

    participants(groups = this.groups) {
      const keys = new Set()
      for (const group of groups) {
        if (group.senderKey) keys.add(group.senderKey)
        for (const recipient of group.recipients) if (recipient.key) keys.add(recipient.key)
      }
      return keys
    }

    ingest(list, options = {}) {
      const wallNow = Number.isFinite(options.wallNow) ? options.wallNow : Date.now()
      const now = Number.isFinite(options.now) ? options.now : 0
      if (!this.initialized) { this.baseline(list); return [] }
      if (this.baselineOnNextIngest) {
        this.baseline(list, false)
        return []
      }
      this.prune(now)
      const byTitle = titleIndex(list)
      const byKey = new Map((Array.isArray(list) ? list : []).map((agent) => [agent.key, agent]))
      const events = []
      for (const agent of Array.isArray(list) ? list : []) {
        for (const event of Array.isArray(agent?.inter) ? agent.inter : []) events.push({ agent, event })
      }
      events.sort((a, b) => Number(a.event?.at || 0) - Number(b.event?.at || 0))
      for (const { agent, event } of events) {
        const id = eventId(agent.key, event)
        if (this.seen.has(id)) continue
        this.seen.add(id)
        const at = Number(event?.at)
        if (!Number.isFinite(at) || at <= 0) continue
        if (at > wallNow + CLOCK_SKEW_MS || wallNow - at > this.maxAge) continue
        const peer = String(event?.peer || "").trim()
        if (!peer) continue
        const inbound = event.dir === "in"
        const peerAgent = byTitle.get(normalizeName(peer))
        const sender = inbound ? peerAgent : agent
        const receiver = inbound ? agent : peerAgent
        const senderKey = sender?.key || null
        const receiverKey = receiver?.key || null
        const anchorKey = senderKey || receiverKey
        if (!anchorKey) continue
        const kind = String(event.kind || "interchat")
        const groupId = (senderKey || "missing:" + normalizeName(peer)) + "|" + kind
        const recipientId = receiverKey || "missing:" + normalizeName(peer)
        let group = this.groups.find((item) => item.id === groupId && now - item.lastEventAt <= FANOUT_WINDOW_MS)
        if (!group) {
          if (this.groups.length >= LIMITS.groups) this.groups.shift()
          const keys = this.participants()
          if (senderKey) keys.add(senderKey)
          if (receiverKey) keys.add(receiverKey)
          if (keys.size > LIMITS.participants) continue
          group = {
            id: groupId, kind, senderKey, senderTitle: sender?.title || peer,
            recipients: [], overflow: 0, startedAt: now, lastEventAt: now,
            expiresAt: now + this.ttl,
          }
          this.groups.push(group)
        }
        group.lastEventAt = now
        group.expiresAt = now + this.ttl
        const existing = group.recipients.find((item) => item.id === recipientId)
        const recipient = {
          id: recipientId, key: receiverKey, title: receiver?.title || peer,
          dir: inbound ? "in" : "out", workRef: event.workRef || "", at,
        }
        if (existing) Object.assign(existing, recipient)
        else if (group.recipients.length < LIMITS.recipients) {
          const keys = this.participants()
          if (senderKey) keys.add(senderKey)
          if (receiverKey) keys.add(receiverKey)
          if (keys.size > LIMITS.participants) group.overflow++
          else group.recipients.push(recipient)
        } else group.overflow++
      }
      return this.groups
    }

    facing(now, reducedMotion = false) {
      this.prune(now)
      if (reducedMotion) return {}
      const facing = {}
      for (const group of this.groups) {
        const targets = group.recipients.filter((item) => item.key).slice(0, LIMITS.recipients)
        if (group.senderKey && targets.length) facing[group.senderKey] = { targets: targets.map((item) => item.key) }
        if (!group.senderKey) continue
        for (const recipient of targets) facing[recipient.key] = { targets: [group.senderKey] }
      }
      return facing
    }

    view(now, reducedMotion = false) {
      this.prune(now)
      return { groups: this.groups.slice(), facing: this.facing(now, reducedMotion) }
    }
  }

  function groupLabel(group) {
    const names = group.recipients.slice(0, 2).map((item) => item.title)
    const extra = group.overflow + Math.max(0, group.recipients.length - names.length)
    if (extra > 0) names.push("+" + extra)
    if (!names.length) names.push("?")
    const work = group.recipients.find((item) => item.workRef)?.workRef || ""
    return group.senderTitle + " → " + names.join(", ") + " · " + group.kind + (work ? " · " + work : "")
  }

  function shouldDrawBand(group, groupCount, anchors) {
    const recipients = group.recipients.filter((item) => item.key)
    if (!recipients.length) return false
    if (recipients.length > 1 || group.overflow > 0 || groupCount > 1) return true
    const sender = anchors.get(group.senderKey)
    const receiver = anchors.get(recipients[0].key)
    return !!((sender && !visibleAnchor(sender)) || (receiver && !visibleAnchor(receiver)))
  }

  // 赛车路径指引色板：青蓝进行中 / 绿完成 / 橙红失败 / 琥珀排队
  // 赛车路径指引光带：灯管双层箭头 + 连续能量流束 + 波涌节奏 + 到达脉冲
  const BAND_STYLE = Object.freeze({
    bandWidth: 18,
    bandCoreWidth: 9,
    auraWidth: 32,
    chevronD: "M-8 -7.2 L11 0 L-8 7.2",
    tubeWidth: 3.8,
    coreWidth: 1.5,
    coreWidthBoost: 1.0,
    spacing: 38,
    shortSpacing: 30,
    speedPxPerSec: 130,
    queueSpeedFactor: 0.32,
    senderRim: 46,
    receiverRim: 44,
    insetStart: 4,
    insetEnd: 8,
    curveSamples: 80,
    maxChevrons: 384,
    maxBeads: 640,
    loopPx: 260,
    wavesPerCorridor: 2,
    stretchX: 0.34,
    rippleMax: 16,
    colors: Object.freeze({ active: "#22d3ee", done: "#10b981", fail: "#ff4d2e", queue: "#f59e0b" }),
  })

  function bandTone(kind) {
    if (/cancel|error|timeout/i.test(kind)) return "fail"
    if (/queue|wait/i.test(kind)) return "queue"
    if (/answer|reply|done|success/i.test(kind)) return "done"
    return "active"
  }

  function bandColor(kind) {
    return BAND_STYLE.colors[bandTone(kind)]
  }

  function hexRgb(hex) {
    const n = parseInt(hex.slice(1), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }

  function mixWhite(hex, ratio) {
    const [r, g, b] = hexRgb(hex)
    const m = (v) => Math.round(v + (255 - v) * ratio)
    return "rgb(" + m(r) + "," + m(g) + "," + m(b) + ")"
  }

  function mixDark(hex, ratio) {
    const [r, g, b] = hexRgb(hex)
    const m = (v) => Math.round(v * (1 - ratio))
    return "rgb(" + m(r) + "," + m(g) + "," + m(b) + ")"
  }

  // 64 级细粒色阶（RGB 步进 <4，视觉无级连续），消灭「一颗白一颗青」的量化跳白
  const PALETTE_STEPS = 64
  const CORE_PALETTES = Object.fromEntries(Object.entries(BAND_STYLE.colors).map(([tone, hex]) => [
    tone, Array.from({ length: PALETTE_STEPS }, (_, i) => mixWhite(hex, 0.12 + (i / (PALETTE_STEPS - 1)) * 0.76)),
  ]));
  const CORE_LIGHT_PALETTES = Object.fromEntries(Object.entries(BAND_STYLE.colors).map(([tone, hex]) => [
    tone, Array.from({ length: PALETTE_STEPS }, (_, i) => mixDark(hex, 0.42 - (i / (PALETTE_STEPS - 1)) * 0.2)),
  ]));
  const TUBE_PALETTES = Object.fromEntries(Object.entries(BAND_STYLE.colors).map(([tone, hex]) => [
    tone, { dark: hex, light: mixDark(hex, 0.22) },
  ]));

  const mod = (value, span) => ((value % span) + span) % span
  const smoothstep = (x) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t) }

  // 统一浪涌能量场：前缘锐利、后方指数渐隐拖尾 + 次级余波，周期 spacingWave
  function surgeEnergy(behind, spacingWave) {
    const center = spacingWave * 0.12
    const dMain = behind - center
    const sigmaMain = dMain < 0 ? spacingWave * 0.12 : spacingWave * 0.28
    const main = Math.pow(Math.exp(-(dMain * dMain) / (2 * sigmaMain * sigmaMain)), 1.35)
    const dEcho = behind - spacingWave * 0.56
    const echo = 0.2 * Math.exp(-(dEcho * dEcho) / (2 * Math.pow(spacingWave * 0.11, 2)))
    return Math.min(1, 0.06 + 0.94 * main + echo)
  }

  // 弧长查找表：弯道上也严格等距，不按参数 t 挤压
  function buildArcCurve(x1, y1, cx, cy, x2, y2, samples) {
    const px = new Float64Array(samples + 1), py = new Float64Array(samples + 1), cum = new Float64Array(samples + 1)
    for (let i = 0; i <= samples; i++) {
      const t = i / samples, u = 1 - t
      px[i] = u * u * x1 + 2 * u * t * cx + t * t * x2
      py[i] = u * u * y1 + 2 * u * t * cy + t * t * y2
      if (i) cum[i] = cum[i - 1] + Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1])
    }
    return { px, py, cum, length: cum[samples], samples }
  }

  function quadPoint(x1, y1, cx, cy, x2, y2, t) {
    const u = 1 - t
    return [u * u * x1 + 2 * u * t * cx + t * t * x2, u * u * y1 + 2 * u * t * cy + t * t * y2]
  }

  // 精确截取二次贝塞尔走廊子段 [t0, t1]：streak 在子段内 pathLength 归一，dash 循环严格无缝
  function corridorSubPath(x1, y1, cx, cy, x2, y2, t0, t1) {
    const a = quadPoint(x1, y1, cx, cy, x2, y2, t0)
    const b = quadPoint(x1, y1, cx, cy, x2, y2, t1)
    const m = quadPoint(x1, y1, cx, cy, x2, y2, (t0 + t1) / 2)
    const qx = 2 * m[0] - 0.5 * (a[0] + b[0])
    const qy = 2 * m[1] - 0.5 * (a[1] + b[1])
    return "M" + a[0].toFixed(1) + " " + a[1].toFixed(1) + " Q" + qx.toFixed(1) + " " + qy.toFixed(1) + " " + b[0].toFixed(1) + " " + b[1].toFixed(1)
  }

  function pointAt(curve, s) {
    const target = Math.max(0, Math.min(curve.length, s))
    let lo = 0, hi = curve.samples
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (curve.cum[mid] <= target) lo = mid; else hi = mid }
    const seg = curve.cum[hi] - curve.cum[lo] || 1
    const f = (target - curve.cum[lo]) / seg
    const x = curve.px[lo] + (curve.px[hi] - curve.px[lo]) * f
    const y = curve.py[lo] + (curve.py[hi] - curve.py[lo]) * f
    const angle = Math.atan2(curve.py[hi] - curve.py[lo], curve.px[hi] - curve.px[lo]) * 180 / Math.PI
    return { x, y, angle }
  }

  function createView(container, options = {}) {
    const doc = global.document
    if (!doc || !container) throw new Error("interchat view needs a DOM container")
    // 用户设置：animate=chevron 流动动效开关（默认关=静态箭头）；maxBands=同屏光带
    // 数量上限（默认 0=无上限——用户选无上限）。两者都从 opts 传入（宿主设置面板落点）。
    const clampSpeed = (v) => Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(4, Math.max(0.25, Number(v))) : 1
    const settings = {
      animate: options.animate === true,
      maxBands: Number(options.maxBands) > 0 ? Math.floor(Number(options.maxBands)) : 0,
      speed: clampSpeed(options.speed),
    }
    const model = new InterchatModel()
    const svg = doc.createElementNS(SVG_NS, "svg")
    svg.setAttribute("class", "interchat-bands")
    const defs = doc.createElementNS(SVG_NS, "defs")
    defs.innerHTML = '<filter id="interchat-glow" x="-35%" y="-35%" width="170%" height="170%" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="2.4" result="tight"/><feGaussianBlur in="SourceGraphic" stdDeviation="8" result="wide"/><feComponentTransfer in="wide" result="halo"><feFuncA type="linear" slope="0.48"/></feComponentTransfer><feMerge><feMergeNode in="halo"/><feMergeNode in="tight"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
    svg.append(defs)
    svg.setAttribute("aria-hidden", "true")
    svg.style.display = "none"
    const layer = doc.createElement("div")
    layer.className = "interchat-layer"
    layer.hidden = true
    container.append(svg, layer)
    // 1) 极淡底轨（无滤镜，提供平滑曲线骨架）
    const paths = Array.from({ length: 16 }, () => {
      const path = doc.createElementNS(SVG_NS, "path")
      path.setAttribute("class", "interchat-band")
      path.setAttribute("fill", "none")
      path.style.display = "none"
      svg.append(path)
      return path
    })
    // 2) 微光粒子层（无滤镜细点，呼应参考图 LED 灯珠层次；无滤镜所以便宜）
    const beadsGroup = doc.createElementNS(SVG_NS, "g")
    beadsGroup.setAttribute("class", "interchat-bead-group")
    svg.append(beadsGroup)
    const beads = []
    for (let i = 0; i < BAND_STYLE.maxBeads; i++) {
      const c = doc.createElementNS(SVG_NS, "circle")
      c.setAttribute("class", "interchat-bead")
      c.setAttribute("r", "1.25")
      c.style.display = "none"
      beadsGroup.append(c)
      beads.push(c)
    }
    // 3) 发光主体层：流动能量光芯 streak + 外管灯管色层 + 到达脉冲环，整组共享一次霓虹滤镜
    const glowGroup = doc.createElementNS(SVG_NS, "g")
    glowGroup.setAttribute("class", "interchat-chevron-group")
    glowGroup.setAttribute("filter", "url(#interchat-glow)")
    svg.append(glowGroup)
    const makeChevronPath = (cls, width) => {
      const p = doc.createElementNS(SVG_NS, "path")
      p.setAttribute("class", cls)
      p.setAttribute("d", BAND_STYLE.chevronD)
      p.setAttribute("fill", "none")
      p.setAttribute("stroke-width", String(width))
      p.setAttribute("stroke-linejoin", "miter")
      p.setAttribute("stroke-miterlimit", "10")
      p.setAttribute("stroke-linecap", "butt")
      p.style.display = "none"
      return p
    }
    // 预建 16 组底带线性渐变（尾淡头亮的半透明渐层）
    const makeGradient = (id) => {
      const g = doc.createElementNS(SVG_NS, "linearGradient")
      g.setAttribute("id", id)
      g.setAttribute("gradientUnits", "userSpaceOnUse")
      const stops = [0, 0.5, 1].map((offset) => {
        const s = doc.createElementNS(SVG_NS, "stop")
        s.setAttribute("offset", String(offset))
        g.append(s)
        return s
      })
      defs.append(g)
      return { g, stops }
    }
    const bedGrads = Array.from({ length: 16 }, (_, i) => makeGradient("interchat-bed-grad-" + i))
    const coreGrads = Array.from({ length: 16 }, (_, i) => makeGradient("interchat-core-grad-" + i))
    const ribbonLayer = (cls, w) => Array.from({ length: 16 }, () => {
      const p = doc.createElementNS(SVG_NS, "path")
      p.setAttribute("class", cls)
      p.setAttribute("fill", "none")
      p.setAttribute("stroke-width", String(w))
      p.setAttribute("stroke-linecap", "round")
      p.style.display = "none"
      glowGroup.append(p)
      return p
    })
    const auras = ribbonLayer("interchat-aura", BAND_STYLE.auraWidth)
    const ribbonBeds = ribbonLayer("interchat-ribbon-bed", BAND_STYLE.bandWidth)
    const innerBands = ribbonLayer("interchat-ribbon-core", BAND_STYLE.bandCoreWidth)
    const streaks = Array.from({ length: 16 }, () => {
      const s = doc.createElementNS(SVG_NS, "path")
      s.setAttribute("class", "interchat-streak")
      s.setAttribute("fill", "none")
      s.setAttribute("stroke-width", String(BAND_STYLE.bandCoreWidth))
      s.setAttribute("stroke-linecap", "round")
      s.setAttribute("pathLength", "1000")
      s.style.display = "none"
      glowGroup.append(s)
      return s
    })
    const chevrons = []
    for (let i = 0; i < BAND_STYLE.maxChevrons; i++) {
      const p = makeChevronPath("interchat-tube", BAND_STYLE.tubeWidth)
      glowGroup.append(p)
      chevrons.push(p)
    }
    const ripples = Array.from({ length: BAND_STYLE.rippleMax }, () => {
      const c = doc.createElementNS(SVG_NS, "circle")
      c.setAttribute("class", "interchat-ripple")
      c.setAttribute("fill", "none")
      c.setAttribute("stroke-width", "2")
      c.style.display = "none"
      glowGroup.append(c)
      return c
    })
    // 4) 亮芯层（无滤镜，锐利灯管芯，压在外管色层之上）
    const coreGroup = doc.createElementNS(SVG_NS, "g")
    coreGroup.setAttribute("class", "interchat-core-group")
    svg.append(coreGroup)
    const cores = []
    for (let i = 0; i < BAND_STYLE.maxChevrons; i++) {
      const p = makeChevronPath("interchat-core", BAND_STYLE.coreWidth)
      coreGroup.append(p)
      cores.push(p)
    }
    const bubbles = Array.from({ length: LIMITS.groups }, () => {
      const node = doc.createElement("div")
      node.className = "interchat-bubble"
      node.hidden = true
      layer.append(node)
      return node
    })
    const halos = Array.from({ length: LIMITS.participants }, () => {
      const node = doc.createElement("span")
      node.className = "interchat-halo"
      node.hidden = true
      layer.append(node)
      return node
    })
    function detectLightTheme() {
      try {
        if (doc.body && doc.body.classList && doc.body.classList.contains("light")) return true
        if (typeof global.getComputedStyle === "function") {
          const bg = global.getComputedStyle(container).backgroundColor || ""
          const m = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\)/.exec(bg)
          if (m) {
            const a = m[4] === undefined ? 1 : Number(m[4])
            if (a > 0.5) return (Number(m[1]) * 0.299 + Number(m[2]) * 0.587 + Number(m[3]) * 0.114) / 255 > 0.62
          }
        }
      } catch {}
      return false
    }
    let enabled = false
    let lastScene = null
    let lastFlowNow = null
    const flowTravel = { active: 0, queue: 0 }
    let facingSignature = ""

    function clearFacing(scene) {
      if (lastScene && lastScene !== scene) lastScene.setInteractions?.({ groups: [], reducedMotion: true })
      if (scene) scene.setInteractions?.({ groups: [], reducedMotion: true })
      lastScene = scene || null
      facingSignature = "{}"
    }

    function clear() {
      lastFlowNow = null
      flowTravel.active = 0
      flowTravel.queue = 0
      model.clear()
      layer.hidden = true
      svg.style.display = "none"
      for (const arr of [paths, auras, ribbonBeds, innerBands, streaks, ripples, chevrons, cores, beads]) for (const el of arr) el.style.display = "none"
      for (const node of [...bubbles, ...halos]) node.hidden = true
    }

    return {
      model,
      getSettings() { return { ...settings } },
      getFlowTravel() { return { ...flowTravel } },
      getLoopPx() { return BAND_STYLE.loopPx },
      setSettings(patch = {}) {
        if (typeof patch.animate === "boolean") settings.animate = patch.animate
        if (patch.maxBands !== undefined) settings.maxBands = Number(patch.maxBands) > 0 ? Math.floor(Number(patch.maxBands)) : 0
        if (patch.speed !== undefined) settings.speed = clampSpeed(patch.speed)
      },
      setEnabled(value, list, scene) {
        const next = !!value
        if (enabled !== next) {
          enabled = next
          model.reset()
          clear()
          clearFacing(scene)
          if (enabled) model.baseline(list)
        } else if (!enabled) clear()
      },
      baseline(list) { model.baseline(list, false); clear() },
      suspend(scene) { clear(); clearFacing(scene) },
      sync(list, options = {}) {
        if (!enabled) return
        model.ingest(list, { wallNow: options.wallNow, now: options.now, reducedMotion: options.reducedMotion })
      },
      frame(anchorsList, options = {}) {
        const scene = options.scene
        if (lastScene && lastScene !== scene) lastScene.setInteractions?.({ groups: [], reducedMotion: true })
        if (!enabled || options.hidden) { clear(); clearFacing(scene); return }
        const now = Number.isFinite(options.now) ? options.now : global.performance?.now?.() || Date.now()
        const reduced = !!options.reducedMotion
        const view = model.view(now, reduced)
        const status = scene?.setInteractions?.({ groups: view.groups, reducedMotion: reduced }) || { degraded: view.groups.map((group) => group.id) }
        lastScene = scene || null
        facingSignature = JSON.stringify(view.groups.map((group) => group.id))
        const anchors = new Map((anchorsList || []).map((item) => [item.key, item]))
        const width = Number(options.width) || 1
        const height = Number(options.height) || 1
        const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value))
        let pathIndex = 0
        let bubbleIndex = 0
        let haloIndex = 0
        let chevUsed = 0
        let beadUsed = 0
        const lightTheme = detectLightTheme()
        const lanePoints = []
        const haloKeys = new Set()
        for (const group of view.groups) {
          const recipients = group.recipients.filter((item) => item.key)
          const fade = Math.max(0, Math.min(1, (group.expiresAt - now) / 450))
          const ready = status.ready === group.id
          const moving = status.moving === group.id
          const degraded = !scene || reduced || (status.degraded || []).includes(group.id)
          const drawBand = shouldDrawBand(group, view.groups.length, anchors)
          if (drawBand) {
            const tone = bandTone(group.kind)
            const corePalette = lightTheme ? CORE_LIGHT_PALETTES[tone] : CORE_PALETTES[tone]
            const tubeColor = TUBE_PALETTES[tone][lightTheme ? "light" : "dark"]
            const color = BAND_STYLE.colors[tone]
            const queued = tone === "queue"
            const settled = tone === "done" || tone === "fail"
            const animateNow = settings.animate && !reduced
            // 连续 rAF 积分相位：速度带轻微呼吸律动（±12%），切速度/切静态/reducedMotion 不瞬移
            const dtSec = lastFlowNow === null ? 0 : Math.min(0.1, Math.max(0, (now - lastFlowNow) / 1000))
            lastFlowNow = now
            if (animateNow && !settled) {
              const speedMul = queued ? BAND_STYLE.queueSpeedFactor : 1
              flowTravel[queued ? "queue" : "active"] += dtSec * BAND_STYLE.speedPxPerSec * settings.speed * speedMul
            }
            const travelPx = !settled ? flowTravel[queued ? "queue" : "active"] : 0
            const filterValue = degraded ? "none" : "url(#interchat-glow)"
            if (glowGroup.getAttribute("filter") !== filterValue) glowGroup.setAttribute("filter", filterValue)
            glowGroup.setAttribute("opacity", lightTheme ? "0.82" : "1")
            // 先为本组所有接收者建曲线，保证近端净空遮罩对所有分支对称（互不因绘制顺序不同而交错）
            const laneGeoms = []
            for (const recipient of recipients) {
              const from = anchors.get(group.senderKey)
              const to = anchors.get(recipient.key)
              if (!from || !to) continue
              const fcx = clamp(from.x, 12, width - 12), fcy = clamp(from.y, 12, height - 12)
              const tcx = clamp(to.x, 12, width - 12), tcy = clamp(to.y, 12, height - 12)
              const cdx = tcx - fcx, cdy = tcy - fcy
              const cdist = Math.hypot(cdx, cdy) || 1
              const ux = cdx / cdist, uy = cdy / cdist
              const x1 = fcx + ux * BAND_STYLE.senderRim, y1 = fcy + uy * BAND_STYLE.senderRim
              const x2 = tcx - ux * BAND_STYLE.receiverRim, y2 = tcy - uy * BAND_STYLE.receiverRim
              const dx = x2 - x1, dy = y2 - y1
              const hyp = Math.hypot(dx, dy) || 1
              const bend = Math.min(44, hyp * 0.075)
              const cx = (x1 + x2) / 2 - dy / hyp * bend
              const cy = (y1 + y2) / 2 + dx / hyp * bend
              const curve = buildArcCurve(x1, y1, cx, cy, x2, y2, BAND_STYLE.curveSamples)
              laneGeoms.push({ x1, y1, cx, cy, x2, y2, tcx, tcy, curve })
            }
            const otherSamples = laneGeoms.map(g => {
              const pts = []
              for (let s = 0; s <= g.curve.length; s += 12) pts.push(pointAt(g.curve, s))
              return pts
            })
            let laneIdx = -1
            for (let gi = 0; gi < laneGeoms.length; gi++) {
              const lg = laneGeoms[gi]
              const x1 = lg.x1, y1 = lg.y1, cx = lg.cx, cy = lg.cy, x2 = lg.x2, y2 = lg.y2, tcx = lg.tcx, tcy = lg.tcy, curve = lg.curve
              if (pathIndex >= paths.length) break
              if (settings.maxBands !== 0 && pathIndex >= settings.maxBands) continue
              laneIdx++
              const path = paths[pathIndex]
              const streak = streaks[pathIndex]
              const ripple = ripples[pathIndex]
              pathIndex++
              const laneSlot = pathIndex - 1
              const aura = auras[laneSlot]
              const bed = ribbonBeds[laneSlot]
              const innerBand = innerBands[laneSlot]
              const d = "M" + x1.toFixed(1) + " " + y1.toFixed(1) + " Q" + cx.toFixed(1) + " " + cy.toFixed(1) + " " + x2.toFixed(1) + " " + y2.toFixed(1)
              // 三层发光底带：柔光外晕 + 半透明尾淡头亮渐层主带 + 高亮内芯轨
              const setBandLayer = (el, grad, stopsOp, stopCol) => {
                if (el.getAttribute("d") !== d) el.setAttribute("d", d)
                el.setAttribute("stroke", "url(#" + grad.g.getAttribute("id") + ")")
                el.setAttribute("stroke-opacity", String(fade))
                el.style.display = ""
                if (grad.g.getAttribute("x1") !== String(x1)) {
                  grad.g.setAttribute("x1", String(x1.toFixed(1)))
                  grad.g.setAttribute("y1", String(y1.toFixed(1)))
                  grad.g.setAttribute("x2", String(tcx.toFixed(1)))
                  grad.g.setAttribute("y2", String(tcy.toFixed(1)))
                }
                for (let s = 0; s < 3; s++) {
                  grad.stops[s].setAttribute("stop-color", stopCol || color)
                  grad.stops[s].setAttribute("stop-opacity", String(stopsOp[s]))
                }
              }
              const baseDim = degraded ? 0.5 : 1
              const bandTint = lightTheme ? mixDark(color, 0.1) : mixDark(color, 0.12)
              setBandLayer(aura, bedGrads[laneSlot], [0.05, 0.08, 0.12].map(v => v * baseDim * (lightTheme ? 0.4 : 1)), bandTint)
              setBandLayer(bed, bedGrads[laneSlot], [0.07, 0.14, 0.22].map(v => v * baseDim * (lightTheme ? 0.8 : 1)), bandTint)
              setBandLayer(innerBand, coreGrads[laneSlot], [0.07, 0.13, 0.2].map(v => v * baseDim * (lightTheme ? 0.55 : 1)), color)
              if (path.getAttribute("d") !== d) path.setAttribute("d", d)
              if (path.getAttribute("stroke") !== color) path.setAttribute("stroke", color)
              path.setAttribute("stroke-width", "2.2")
              path.setAttribute("stroke-linecap", "round")
              path.setAttribute("stroke-opacity", String((lightTheme ? 0.24 : (degraded ? 0.12 : 0.2)) * fade))
              path.setAttribute("filter", "none")
              path.style.display = ""

              const s0 = BAND_STYLE.insetStart
              const s1 = Math.max(s0 + 24, curve.length - BAND_STYLE.insetEnd)
              const span = s1 - s0
              if (span < 30) continue

              // 全局归一化相位：所有车道共享同一 phase01（travelPx / loopPx），推进 loopPx 后整屏所有元素逐字节复原
              const phase01 = mod(travelPx / BAND_STYLE.loopPx, 1)
              const nominal = span < 220 ? BAND_STYLE.shortSpacing : BAND_STYLE.spacing
              const count = Math.max(4, Math.round(span / nominal))
              const spacingWave = BAND_STYLE.loopPx / BAND_STYLE.wavesPerCorridor

              // 1) 流动能量光芯 streak（dash 周期 = span / wavesPerCorridor，与 phase01 同步，回绕无缝）
              const subD = corridorSubPath(x1, y1, cx, cy, x2, y2, (s0 / curve.length), (s1 / curve.length))
              if (streak.getAttribute("d") !== subD) streak.setAttribute("d", subD)
              if (streak.getAttribute("stroke") !== color) streak.setAttribute("stroke", color)
              streak.setAttribute("pathLength", String(span.toFixed(4)))
              const dashPeriod = span / BAND_STYLE.wavesPerCorridor
              const dashLen = dashPeriod * 0.46
              streak.setAttribute("stroke-dasharray", dashLen.toFixed(2) + " " + (dashPeriod - dashLen).toFixed(2))
              // dash 中心对齐箭头亮度波峰（crestU = phase01 - headFrac），底带与箭头同节奏起伏
              const crestU = mod(phase01 - (spacingWave * 0.12) / BAND_STYLE.loopPx, 1 / BAND_STYLE.wavesPerCorridor)
              streak.setAttribute("stroke-dashoffset", (-mod(crestU * span - dashLen * 0.5, dashPeriod)).toFixed(3))
              streak.setAttribute("stroke-opacity", String((animateNow && !settled && !degraded ? 0.26 : 0.12) * fade * (lightTheme ? 0.55 : 1)))
              streak.style.display = ""

              // 2) 到达端能量注入脉冲环（与波列同频；静态/reduced 时为柔和静环）
              ripple.setAttribute("cx", tcx.toFixed(1))
              ripple.setAttribute("cy", tcy.toFixed(1))
              if (ripple.getAttribute("stroke") !== color) ripple.setAttribute("stroke", color)
              if (animateNow && !settled && !degraded) {
                const rp = mod(phase01 * BAND_STYLE.wavesPerCorridor, 1)
                const life = rp < 0.85 ? rp / 0.85 : 1
                const r = 24 + 20 * life
                const op = rp < 0.85 ? 0.64 * Math.pow(1 - life, 1.3) : 0
                ripple.setAttribute("r", r.toFixed(2))
                ripple.setAttribute("stroke-opacity", (op * fade).toFixed(3))
                ripple.style.display = op > 0.005 ? "" : "none"
              } else {
                ripple.setAttribute("r", "30")
                ripple.setAttribute("stroke-opacity", String((degraded ? 0.16 : 0.32) * fade))
                ripple.style.display = ""
              }

              // 3) 导轨微光灯珠（固定节点、随能量波经过点亮，呼应参考图 LED 灯珠）
              const beadTotal = count * 2
              for (let b = 0; b < beadTotal && beadUsed < beads.length; b++) {
                const bead = beads[beadUsed++]
                const bAlong = (b + 0.5) / beadTotal * span
                const bp = pointAt(curve, s0 + bAlong)
                let bEnergy = 0.18 + 0.3 * (bAlong / span)
                if (animateNow && !settled) {
                  const behindB = mod((phase01 - bAlong / span) * BAND_STYLE.loopPx, spacingWave)
                  bEnergy = surgeEnergy(behindB, spacingWave)
                }
                const btf = "translate(" + bp.x.toFixed(1) + "," + bp.y.toFixed(1) + ")"
                if (bead.getAttribute("transform") !== btf) bead.setAttribute("transform", btf)
                const bFill = corePalette[Math.max(0, Math.min(PALETTE_STEPS - 1, Math.round(bEnergy * (PALETTE_STEPS - 1))))]
                if (bead.getAttribute("fill") !== bFill) bead.setAttribute("fill", bFill)
                bead.setAttribute("opacity", String((degraded ? 0.15 : (lightTheme ? 0.35 : 0.5) * bEnergy) * fade))
                bead.style.display = ""
              }

              // 4) 双层灯管箭头（外管色层 + 内亮芯）＋ 切向速度拉伸 ＋ 前向透视大小梯度
              for (let k = 0; k < count; k++) {
                if (chevUsed >= chevrons.length) break
                const u = mod(k / count + phase01, 1)
                const along = u * span
                const fadePx = Math.min(36, span * 0.14)
                const edgeEnv = smoothstep(Math.min(along, span - along) / fadePx)
                const pt = pointAt(curve, s0 + along)
                const ptX = pt.x, ptY = pt.y
                // 空间净空遮罩：只与物理曲线距离有关、与相位无关；近端重叠区平滑隐去，杜绝交叉编织纹
                let clearD = 999
                for (let j = 0; j < otherSamples.length; j++) {
                  if (j === gi) continue
                  const pts = otherSamples[j]
                  for (let p = 0; p < pts.length; p++) {
                    const dxp = pts[p].x - ptX, dyp = pts[p].y - ptY
                    if (Math.abs(dxp) < 30 && Math.abs(dyp) < 30) {
                      const d2 = dxp * dxp + dyp * dyp
                      if (d2 < clearD * clearD) clearD = Math.sqrt(d2)
                    }
                  }
                }
                const coneOp = smoothstep((clearD - 24) / 14)
                if (coneOp < 0.03 || edgeEnv < 0.01) continue
                // 确认可见后再分配池位，杜绝跳过时遗留上一帧的残留节点
                const idx = chevUsed++
                const tube = chevrons[idx]
                const core = cores[idx]
                const cone = 1

                let energy = 0.3 + 0.35 * u
                if (animateNow && !settled) {
                  // 主波（前锐后缓拖尾）＋ 次级余波：连续宽波群，消灭离散单颗白点
                  const behind = mod((phase01 - u) * BAND_STYLE.loopPx, spacingWave)
                  energy = surgeEnergy(behind, spacingWave)
                } else if (settled && animateNow) {
                  energy = 0.55 + 0.18 * Math.sin(now * 0.002 - u * 3)
                }

                const sizeTaper = 0.88 + 0.22 * u
                const baseScale = (0.94 + 0.14 * energy) * sizeTaper
                const sx = baseScale * cone * (1 + BAND_STYLE.stretchX * Math.max(0, energy - 0.35) / 0.65)
                const sy = baseScale * cone * (1 - 0.04 * energy)
                const tf = "translate(" + pt.x.toFixed(2) + " " + pt.y.toFixed(2) + ") rotate(" + pt.angle.toFixed(2) + ") scale(" + sx.toFixed(3) + " " + sy.toFixed(3) + ")"
                if (tube.getAttribute("transform") !== tf) tube.setAttribute("transform", tf)
                if (core.getAttribute("transform") !== tf) core.setAttribute("transform", tf)
                const tubeOp = (degraded ? 0.6 : Math.pow(0.2 + 0.8 * energy, 1.45)) * edgeEnv * coneOp * fade * (lightTheme ? 0.92 : 1)
                tube.setAttribute("stroke-opacity", tubeOp.toFixed(3))
                if (tube.getAttribute("stroke") !== tubeColor) tube.setAttribute("stroke", tubeColor)
                tube.style.display = ""

                const coreOp = (degraded ? 0.5 : (0.1 + 0.9 * Math.pow(energy, 1.25))) * edgeEnv * coneOp * fade
                core.setAttribute("stroke-opacity", coreOp.toFixed(3))
                const cIdx = Math.max(0, Math.min(PALETTE_STEPS - 1, Math.round(energy * (PALETTE_STEPS - 1))))
                const cColor = degraded ? tubeColor : corePalette[cIdx]
                if (core.getAttribute("stroke") !== cColor) core.setAttribute("stroke", cColor)
                core.style.display = ""
              }
            }
            if (pathIndex > 3) for (let i = 0; i < pathIndex; i++) paths[i].setAttribute("stroke-opacity", String(0.1 * fade))
          }
          const anchorKeys = [group.senderKey, ...recipients.map((item) => item.key)].filter(Boolean)
          for (const key of anchorKeys) {
            const anchor = anchors.get(key)
            if (!visibleAnchor(anchor) || haloKeys.has(key) || haloIndex >= halos.length) continue
            haloKeys.add(key)
            const halo = halos[haloIndex++]
            halo.style.transform = "translate3d(" + anchor.x + "px," + anchor.y + "px,0) translate(-50%,-45%)"
            halo.style.opacity = String(0.75 * fade)
            halo.hidden = false
          }
          const anchor = anchorKeys.map((key) => anchors.get(key)).find(visibleAnchor)
          if (anchor && bubbleIndex < bubbles.length && (!moving || ready || degraded)) {
            const bubble = bubbles[bubbleIndex++]
            const label = groupLabel(group)
            if (bubble._icLabel !== label) {
              bubble.textContent = label
              bubble._icLabel = label
              const estW = [...label].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 11.5 : 6.7), 18)
              bubble._icHalfW = Math.max(90, (bubble.offsetWidth || estW) / 2 + 12)
            }
            bubble.hidden = false
            const halfW = bubble._icHalfW || 100
            const x = clamp(anchor.x, halfW, Math.max(halfW, width - halfW))
            const y = clamp(anchor.y - BAND_STYLE.senderRim - 6, 28, height - 8)
            bubble.style.transform = "translate3d(" + x + "px," + y + "px,0) translate(-50%,-100%)"
            bubble.style.opacity = String(fade)
            bubble.hidden = false
          }
        }
        for (let i = pathIndex; i < paths.length; i++) { paths[i].style.display = "none"; auras[i].style.display = "none"; ribbonBeds[i].style.display = "none"; innerBands[i].style.display = "none"; streaks[i].style.display = "none"; ripples[i].style.display = "none" }
        for (let i = chevUsed; i < chevrons.length; i++) { chevrons[i].style.display = "none"; cores[i].style.display = "none" }
        for (let i = beadUsed; i < beads.length; i++) beads[i].style.display = "none"
        for (let i = bubbleIndex; i < bubbles.length; i++) bubbles[i].hidden = true
        for (let i = haloIndex; i < halos.length; i++) halos[i].hidden = true
        const active = view.groups.length > 0
        svg.style.display = active ? "" : "none"
        layer.hidden = !active
      },
      dispose() { clear(); svg.remove(); layer.remove() },
    }
  }

  global.AgentOfficeInterchat = { InterchatModel, createView, eventId, normalizeName, shouldDrawBand, groupLabel, bandColor, BAND_STYLE, LIMITS, TTL_MS, MAX_EVENT_AGE_MS }
})(globalThis)
