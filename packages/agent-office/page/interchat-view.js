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

  function bandColor(kind) {
    if (/cancel|error/i.test(kind)) return "#ef4444"
    if (/answer|reply/i.test(kind)) return "#10b981"
    if (/note|post/i.test(kind)) return "#94a3b8"
    return "#60a5fa"
  }

  function createView(container) {
    const doc = global.document
    if (!doc || !container) throw new Error("interchat view needs a DOM container")
    const model = new InterchatModel()
    const svg = doc.createElementNS(SVG_NS, "svg")
    svg.setAttribute("class", "interchat-bands")
    svg.setAttribute("aria-hidden", "true")
    svg.style.display = "none"
    const layer = doc.createElement("div")
    layer.className = "interchat-layer"
    layer.hidden = true
    container.append(svg, layer)
    const paths = Array.from({ length: 16 }, () => {
      const path = doc.createElementNS(SVG_NS, "path")
      path.setAttribute("class", "interchat-band")
      path.setAttribute("fill", "none")
      path.style.display = "none"
      svg.append(path)
      return path
    })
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
    let enabled = false
    let lastScene = null
    let facingSignature = ""

    function clearFacing(scene) {
      if (lastScene && lastScene !== scene) lastScene.setInteractions?.({ groups: [], reducedMotion: true })
      if (scene) scene.setInteractions?.({ groups: [], reducedMotion: true })
      lastScene = scene || null
      facingSignature = "{}"
    }

    function clear() {
      model.clear()
      layer.hidden = true
      svg.style.display = "none"
      for (const path of paths) path.style.display = "none"
      for (const node of [...bubbles, ...halos]) node.hidden = true
    }

    return {
      model,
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
        const haloKeys = new Set()
        for (const group of view.groups) {
          const recipients = group.recipients.filter((item) => item.key)
          const fade = Math.max(0, Math.min(1, (group.expiresAt - now) / 450))
          const ready = status.ready === group.id
          const moving = status.moving === group.id
          const degraded = !scene || reduced || (status.degraded || []).includes(group.id)
          const drawBand = shouldDrawBand(group, view.groups.length, anchors)
          if (drawBand) {
            for (const recipient of recipients) {
              const from = anchors.get(group.senderKey)
              const to = anchors.get(recipient.key)
              if (!from || !to || pathIndex >= paths.length) continue
              const path = paths[pathIndex++]
              const x1 = clamp(from.x, 12, width - 12), y1 = clamp(from.y, 12, height - 12)
              const x2 = clamp(to.x, 12, width - 12), y2 = clamp(to.y, 12, height - 12)
              const dx = x2 - x1, dy = y2 - y1
              const bend = Math.min(70, Math.hypot(dx, dy) * 0.12) || 18
              const cx = (x1 + x2) / 2 - dy / (Math.hypot(dx, dy) || 1) * bend
              const cy = (y1 + y2) / 2 + dx / (Math.hypot(dx, dy) || 1) * bend
              path.setAttribute("d", "M" + x1 + " " + y1 + " Q" + cx + " " + cy + " " + x2 + " " + y2)
              path.setAttribute("stroke", bandColor(group.kind))
              path.setAttribute("opacity", String(0.32 * fade))
              path.style.display = ""
            }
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
            if (bubble.textContent !== label) bubble.textContent = label
            const x = clamp(anchor.x, 70, Math.max(70, width - 70))
            const y = clamp(anchor.y - 18, 34, height - 8)
            bubble.style.transform = "translate3d(" + x + "px," + y + "px,0) translate(-50%,-100%)"
            bubble.style.opacity = String(fade)
            bubble.hidden = false
          }
        }
        for (let i = pathIndex; i < paths.length; i++) paths[i].style.display = "none"
        for (let i = bubbleIndex; i < bubbles.length; i++) bubbles[i].hidden = true
        for (let i = haloIndex; i < halos.length; i++) halos[i].hidden = true
        const active = view.groups.length > 0
        svg.style.display = active ? "" : "none"
        layer.hidden = !active
      },
      dispose() { clear(); svg.remove(); layer.remove() },
    }
  }

  global.AgentOfficeInterchat = { InterchatModel, createView, eventId, normalizeName, shouldDrawBand, groupLabel, LIMITS, TTL_MS, MAX_EVENT_AGE_MS }
})(globalThis)
