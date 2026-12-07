// What every conversation is producing, right now.
//
// The tracker keeps one small record per conversation and keeps it current
// from two places:
//
//  * the live event stream (/api/event): every delta of assistant text and of
//    the model's thinking, and every tool call, as it happens. This is what
//    makes a window show the newest characters while they are still being
//    written.
//  * the session list (/api/session), every few seconds: which conversations
//    exist, their titles and folders, and whether each is still working
//    (time.busy > time.idle) or has finished. It also fills in a conversation
//    that was already mid-turn when this plugin started, from its last
//    message, so its window isn't empty until the next token.
//
// Nothing is written to disk and nothing leaves the computer.
import { charCount, oneLine } from "./util.mjs"

// How much of a conversation is kept in memory for its window. The page shows
// the last N characters of this; keeping a few thousand means N can be raised
// without a re-read.
const TEXT_LIMIT = 8000
const PARTS_LIMIT = 24

// A tool call, as one line: what the agent is running.
function toolLine(name, input) {
  const n = String(name || "tool")
  const detail = toolDetail(input)
  return detail ? `${n} · ${detail}` : n
}

// Just the interesting part of a tool's input: the command, the path, the
// query — whatever tells the reader what this call is doing.
function toolDetail(input) {
  if (!input || typeof input !== "object") return ""
  const pick =
    input.command ??
    input.filePath ??
    input.path ??
    input.pattern ??
    input.query ??
    input.url ??
    input.description ??
    input.prompt ??
    input.todos ??
    ""
  if (typeof pick === "string" && pick.trim()) return oneLine(pick, 200)
  if (Array.isArray(pick)) return `${pick.length} item${pick.length === 1 ? "" : "s"}`
  const keys = Object.keys(input)
  return keys.length ? oneLine(keys.join(", "), 120) : ""
}

// `session.tool.input.ended` sends the input as a JSON string, `called` sends
// it as an object; accept both.
function inputOf(d) {
  if (d?.input && typeof d.input === "object") return d.input
  if (typeof d?.text === "string" && d.text.trim()) {
    try {
      const parsed = JSON.parse(d.text)
      if (parsed && typeof parsed === "object") return parsed
    } catch {}
  }
  return null
}

function textOf(part) {
  if (!part || typeof part !== "object") return ""
  if (typeof part.text === "string") return part.text
  if (typeof part.content === "string") return part.content
  if (Array.isArray(part.content)) return part.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("")
  return ""
}

export function createTracker({ client, log = () => {}, pollMs = 4000, keepFinishedMs = 90_000 } = {}) {
  /** @type {Map<string, any>} */
  const sessions = new Map()
  let connected = false
  let lastEventAt = 0
  let lastError = ""
  let serviceUrl = ""
  let version = ""
  let changedAt = Date.now()

  function blank(id) {
    return {
      id,
      title: "",
      directory: "",
      dirName: "",
      model: "",
      provider: "",
      agent: "",
      parentID: "",
      live: false,
      outcome: "",
      parts: [],
      updatedAt: 0,
      startedAt: 0,
      endedAt: 0,
      tokens: null,
      seenAt: Date.now()
    }
  }

  function ensure(id) {
    let s = sessions.get(id)
    if (!s) {
      s = blank(id)
      sessions.set(id, s)
    }
    return s
  }

  function touch() {
    changedAt = Date.now()
  }

  // A conversation that is writing text or running a tool is working, whether
  // or not the session list has said so yet (it is polled every few seconds,
  // and a busy subagent may not be in the first page of it).
  function markWorking(s) {
    if (!s.live) {
      s.live = true
      s.endedAt = 0
      if (!s.startedAt) s.startedAt = Date.now()
    }
    s.updatedAt = Date.now()
  }

  // Keep a conversation's kept text bounded: drop whole older parts first, then
  // cut the oldest remaining part's head, so the newest characters always
  // survive.
  function trim(s) {
    let total = s.parts.reduce((n, p) => n + p.text.length, 0)
    while (total > TEXT_LIMIT && s.parts.length > 1) {
      total -= s.parts[0].text.length
      s.parts.shift()
    }
    if (s.parts.length > PARTS_LIMIT) s.parts.splice(0, s.parts.length - PARTS_LIMIT)
    if (s.parts.length === 1 && s.parts[0].text.length > TEXT_LIMIT) {
      s.parts[0].text = Array.from(s.parts[0].text).slice(-TEXT_LIMIT).join("")
    }
  }

  function push(s, key, kind, delta, name) {
    if (!delta) return
    let part = s.parts.find((p) => p.key === key)
    if (!part) {
      part = { key, kind, name, text: "" }
      s.parts.push(part)
    }
    part.text += delta
    if (name && part.name !== name) part.name = name
    s.updatedAt = Date.now()
    trim(s)
  }

  // A part that is complete and known whole (text.ended, reasoning.ended, a
  // tool's input): set it rather than append, so a missed delta is repaired.
  function setPart(s, key, kind, text, name) {
    if (!text) return
    let part = s.parts.find((p) => p.key === key)
    if (!part) {
      part = { key, kind, name, text: "" }
      s.parts.push(part)
    }
    part.text = text
    if (name) part.name = name
    s.updatedAt = Date.now()
    trim(s)
  }

  // The name of a tool part already seen, so a later event without a name (the
  // stream sends it only once, on input.started) does not lose it.
  function partName(s, key) {
    const part = s.parts.find((p) => p.key === key)
    return (part && part.name) || ""
  }

  // Fill a conversation that is already mid-turn from its last message, so its
  // window shows something before the next token arrives.
  function seedFromMessage(s, msg) {
    if (!msg || msg.type !== "assistant") return
    const content = Array.isArray(msg.content) ? msg.content : []
    for (let i = 0; i < content.length; i++) {
      const part = content[i]
      const type = part?.type
      const key = `${msg.id}:${part?.id || i}`
      if (type === "text") {
        const t = textOf(part)
        if (t) setPart(s, key, "text", t)
      } else if (type === "reasoning") {
        const t = textOf(part)
        if (t) setPart(s, key, "reasoning", t)
      } else if (type === "tool") {
        const state = part.state || {}
        const line = toolLine(part.name, state.input)
        setPart(s, `tool:${part.id || key}`, "tool", line, part.name)
      }
    }
    if (msg.time?.created) s.startedAt = msg.time.created
  }

  function applySession(s, row) {
    if (!row || !row.id) return
    if (row.title && row.title !== s.title) s.title = row.title
    const dir = row.location?.directory || row.directory || ""
    if (dir && dir !== s.directory) {
      s.directory = dir
      s.dirName = dir.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || dir
    }
    const model = row.model
    if (model && typeof model === "object") {
      s.model = model.id || ""
      s.provider = model.providerID || ""
    } else if (typeof model === "string") s.model = model
    if (row.parentID || row.parent_id) s.parentID = row.parentID || row.parent_id
    if (row.outcome) s.outcome = row.outcome
    const t = row.time || {}
    const busy = Number(t.busy) || 0
    const idle = Number(t.idle) || 0
    const wasLive = s.live
    s.live = busy > idle
    if (s.live) {
      s.endedAt = 0
      if (!wasLive || !s.startedAt) s.startedAt = busy
    } else if (wasLive) {
      s.endedAt = idle || Date.now()
    }
    if (t.updated) s.updatedAt = Math.max(s.updatedAt, t.updated)
    s.seenAt = Date.now()
  }

  // Every few seconds: the session list, then the last message of each live
  // conversation that has no text yet (a turn that began before the plugin).
  let polling = false
  async function poll({ seeds = true } = {}) {
    if (polling) return
    polling = true
    try {
      const rows = await client.sessions(60)
      for (const row of rows) applySession(ensure(row.id), row)
      // forget conversations nothing has said anything about for a while
      const cutoff = Date.now() - Math.max(keepFinishedMs, 10 * 60_000)
      for (const [id, s] of sessions) {
        if (!s.live && s.updatedAt && s.updatedAt < cutoff) sessions.delete(id)
      }
      if (seeds) {
        const need = [...sessions.values()].filter((s) => s.live && s.parts.length === 0).slice(0, 8)
        await Promise.all(
          need.map(async (s) => {
            try {
              const msgs = await client.messages(s.id, 2)
              const assistant = msgs.find((m) => m.type === "assistant") || msgs[0]
              seedFromMessage(s, assistant)
            } catch (e) {
              // a conversation may end between the list and this read
            }
          })
        )
      }
      lastError = ""
    } catch (e) {
      lastError = e?.message || String(e)
    } finally {
      polling = false
      touch()
    }
  }

  // One event from /api/event.
  function onEvent(ev) {
    const type = ev?.type
    const d = ev?.data
    if (!type || !d) return
    lastEventAt = Date.now()
    if (type === "server.connected") {
      connected = true
      touch()
      return
    }
    const id = d.sessionID
    if (!id) return
    const s = ensure(id)
    // Anything that streams from a conversation means it is working right now.
    if (type !== "session.idle" && type !== "session.error" && type !== "session.step.ended" && type !== "session.usage.updated") {
      markWorking(s)
    }
    switch (type) {
      case "session.step.started": {
        s.live = true
        s.endedAt = 0
        s.startedAt = d.started || Date.now()
        if (d.agent) s.agent = d.agent
        if (d.model && typeof d.model === "object") {
          s.model = d.model.id || s.model
          s.provider = d.model.providerID || s.provider
        }
        // A new step is a new assistant message: its text parts start empty,
        // and the previous message's are history. Keep them but don't grow
        // them further.
        s.parts = s.parts.filter((p) => p.kind === "tool").slice(-4)
        s.updatedAt = Date.now()
        break
      }
      case "session.text.started":
        setPart(s, `${d.assistantMessageID}:${d.ordinal}:text`, "text", "", undefined)
        break
      case "session.text.delta":
        push(s, `${d.assistantMessageID}:${d.ordinal}:text`, "text", d.delta)
        break
      case "session.text.ended":
        setPart(s, `${d.assistantMessageID}:${d.ordinal}:text`, "text", d.text)
        break
      case "session.reasoning.started":
        setPart(s, `${d.assistantMessageID}:${d.ordinal}:reasoning`, "reasoning", "", undefined)
        break
      case "session.reasoning.delta":
        push(s, `${d.assistantMessageID}:${d.ordinal}:reasoning`, "reasoning", d.delta)
        break
      case "session.reasoning.ended":
        setPart(s, `${d.assistantMessageID}:${d.ordinal}:reasoning`, "reasoning", d.text)
        break
      case "session.tool.input.started":
        // The input streams in; show the tool by name at once.
        setPart(s, `tool:${d.id}`, "tool", d.name || "tool", d.name)
        break
      case "session.tool.input.ended":
      case "session.tool.called": {
        const name = d.name || d.input?.name || partName(s, `tool:${d.id}`) || "tool"
        const line = toolLine(name, inputOf(d))
        setPart(s, `tool:${d.id}`, "tool", line, name)
        break
      }
      case "session.tool.success":
      case "session.tool.failed": {
        const name = d.name || partName(s, `tool:${d.id}`) || "tool"
        // leave the call line as it is; a failure is worth showing
        if (d.metadata?.status && d.metadata.status !== "completed") {
          const line = `${toolLine(name, inputOf(d))} → ${d.metadata.status}`
          setPart(s, `tool:${d.id}`, "tool", line, name)
        }
        break
      }
      case "session.step.ended":
        if (d.tokens) s.tokens = d.tokens
        s.updatedAt = Date.now()
        break
      case "session.usage.updated":
        if (d.tokens) s.tokens = d.tokens
        break
      case "session.idle":
      case "session.error":
        s.live = false
        s.endedAt = Date.now()
        if (type === "session.error" && d.error) s.outcome = "failed"
        s.updatedAt = Date.now()
        break
      default:
        return
    }
    touch()
  }

  // The page's payload: live conversations first, then the ones that just
  // finished, each with the text it produced — cut to the last `truncate`
  // characters, so a wall of 20 conversations is a few KB, not a few MB.
  function snapshot({ keepFinishedMs: keep = keepFinishedMs, truncate = 0, maxWindows = 0 } = {}) {
    const now = Date.now()
    const rows = []
    for (const s of sessions.values()) {
      // Live, or ended recently. A conversation that streamed text but never
      // said it was idle stays for the same window, so a window does not blink
      // out between the last token and the end of the turn.
      const last = s.endedAt || s.updatedAt || 0
      const fresh = s.live || (last > 0 && now - last <= keep) || (last === 0 && now - s.seenAt < 60_000)
      if (!fresh) continue
      const parts = s.parts
        .filter((p) => p.text && p.text.trim())
        .map((p) => ({ kind: p.kind, name: p.name || "", text: p.text }))
      const total = parts.reduce((n, p) => n + charCount(p.text), 0)
      // Cut the whole conversation to its last `truncate` characters, walking
      // parts from the newest back, so the newest text is never dropped.
      let shown = parts
      if (truncate > 0 && total > truncate) {
        let budget = truncate
        const kept = []
        for (let i = parts.length - 1; i >= 0 && budget > 0; i--) {
          const p = parts[i]
          const chars = Array.from(p.text)
          if (chars.length <= budget) {
            kept.unshift(p)
            budget -= chars.length
          } else {
            // A cut lands anywhere, often inside a run of newlines; leading
            // whitespace would show as blank lines under the "…" that says the
            // head is missing, so drop it. If nothing is left, keep walking
            // back so the card is not nearly empty.
            const tail = chars.slice(chars.length - budget).join("").replace(/^\s+/, "")
            if (tail) {
              kept.unshift({ ...p, text: tail })
              budget = 0
            }
          }
        }
        shown = kept
      }
      rows.push({
        id: s.id,
        title: s.title || s.dirName || s.id,
        directory: s.directory,
        dirName: s.dirName,
        model: s.model,
        provider: s.provider,
        agent: s.agent,
        parent: Boolean(s.parentID),
        live: s.live,
        outcome: s.outcome,
        parts: shown,
        chars: total,
        truncated: shown.length !== parts.length || (truncate > 0 && total > truncate),
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
        endedAt: s.endedAt,
        tokens: s.tokens
      })
    }
    rows.sort((a, b) => {
      if (a.live !== b.live) return a.live ? -1 : 1
      // Live cards keep the order they started in, so a busy wall does not
      // shuffle columns every second; finished ones are newest first.
      if (a.live) return (a.startedAt || a.updatedAt) - (b.startedAt || b.updatedAt)
      return (b.endedAt || b.updatedAt) - (a.endedAt || a.updatedAt)
    })
    // A wall of forty conversations is unreadable and heavy; the option caps it.
    // Dropping the tail keeps every live one and the freshest finished ones.
    const shown = maxWindows > 0 ? rows.slice(0, maxWindows) : rows
    return {
      sessions: shown,
      live: shown.filter((r) => r.live).length,
      connected,
      lastEventAt,
      error: lastError,
      serviceUrl,
      version,
      now
    }
  }

  let stream = null
  let streamCtl = null
  let timer = null
  let stopped = false

  async function start() {
    stopped = false
    try {
      const svc = await client.discover({ force: true })
      if (svc) {
        serviceUrl = svc.url
        version = svc.version || ""
      }
    } catch {}
    await poll({ seeds: true })
    streamCtl = new AbortController()
    stream = client.events({
      signal: streamCtl.signal,
      onEvent,
      onOpen: () => {
        connected = true
        touch()
        // a stream that just (re)connected missed whatever went by: re-seed
        poll({ seeds: true }).catch(() => {})
      },
      onError: (e) => {
        connected = false
        lastError = e?.message || String(e)
        touch()
      }
    })
    timer = setInterval(() => {
      if (stopped) return
      poll({ seeds: true }).catch(() => {})
    }, pollMs)
    timer.unref?.()
    return snapshot()
  }

  async function stop() {
    stopped = true
    if (timer) clearInterval(timer)
    timer = null
    // Abort, don't just forget: the client's reconnect loop only ends when its
    // signal fires, and a test (or a reload) must not leave a live stream behind.
    try {
      streamCtl?.abort()
    } catch {}
    streamCtl = null
    try {
      await stream
    } catch {}
    stream = null
  }

  // Resolves when the snapshot differs from `since`, or after `ms` — the SSE
  // handler's way of not writing a frame a second when nothing moved.
  async function waitForChange(since, ms) {
    const deadline = Date.now() + ms
    while (!stopped && Date.now() < deadline) {
      if (changedAt > since) return true
      await new Promise((r) => setTimeout(r, 120))
    }
    return changedAt > since
  }

  return {
    start,
    stop,
    poll,
    onEvent,
    snapshot,
    waitForChange,
    get changedAt() {
      return changedAt
    },
    get connected() {
      return connected
    },
    sessions
  }
}
