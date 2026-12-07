// What every conversation is producing, right now — all of it.
//
// The tracker keeps one record per conversation and keeps it current from two
// places:
//
//  * the live event stream (/api/event): every delta of assistant text and of
//    the model's thinking, every tool call and its output, errors, retries,
//    compactions and status changes, as they happen. This is what makes a
//    window show the newest characters while they are still being written.
//  * the session list (/api/session), every couple of seconds: which
//    conversations exist, their titles and folders, and whether each is still
//    working (time.busy > time.idle) or has finished. It also fills in a
//    conversation from its newest messages, so a window is never empty — not
//    after a restart, not when the stream reconnects and missed a frame.
//
// Nothing is written to disk and nothing leaves the computer.
import { charCount, oneLine, tailChars } from "./util.mjs"

// How much of a conversation is kept in memory for its window. The page shows
// the last N characters of this, N being the user's setting; keeping far more
// means "all of it" can be shown without re-reading OpenCode.
const TEXT_LIMIT = 60_000
const PARTS_LIMIT = 240
// One tool's output, kept whole enough to read a stack trace or a diff.
const OUTPUT_LIMIT = 12_000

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
  if (typeof pick === "string" && pick.trim()) return oneLine(pick, 400)
  if (Array.isArray(pick)) return `${pick.length} item${pick.length === 1 ? "" : "s"}`
  const keys = Object.keys(input)
  return keys.length ? oneLine(keys.join(", "), 240) : ""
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

// A tool's result, as text: the content parts OpenCode sends back, plus
// anything the tool put in metadata worth reading (an exit code, a patch).
function outputOf(d) {
  const bits = []
  const content = d?.content
  if (typeof content === "string") {
    bits.push(content)
  } else if (Array.isArray(content)) {
    for (const c of content) {
      if (typeof c === "string") bits.push(c)
      else if (typeof c?.text === "string") bits.push(c.text)
    }
  }
  const md = d?.metadata
  if (md && typeof md === "object") {
    if (md.files && Array.isArray(md.files)) {
      for (const f of md.files) {
        if (typeof f?.patch === "string" && f.patch.trim()) bits.push(f.patch)
      }
    }
    if (typeof md.output === "string" && md.output.trim()) bits.push(md.output)
    if (typeof md.diff === "string" && md.diff.trim()) bits.push(md.diff)
  }
  const text = bits.join("\n").trim()
  return text.length > OUTPUT_LIMIT ? "…" + text.slice(-OUTPUT_LIMIT) : text
}

function errTextOf(error) {
  if (!error) return ""
  if (typeof error === "string") return error
  if (typeof error.message === "string") return error.message
  if (typeof error.name === "string") return error.name
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

export function createTracker({ client, log = () => {}, pollMs = 2000, keepFinishedMs = 90_000 } = {}) {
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
      // The moment anything about this conversation last changed, and what it
      // was. This is what a card's "last change" line reads.
      lastChangeAt: 0,
      lastChangeKind: "",
      step: 0,
      // The newest assistant message seen from the stream, so the poll only
      // re-reads a conversation whose messages have actually moved on.
      newestMsg: "",
      seedMsg: "",
      seededAt: 0,
      tokens: null,
      cost: 0,
      retry: null,
      error: "",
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

  function markChange(s, kind) {
    s.lastChangeAt = Date.now()
    s.lastChangeKind = kind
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
    let total = s.parts.reduce((n, p) => n + p.text.length + (p.output ? p.output.length : 0), 0)
    while (total > TEXT_LIMIT && s.parts.length > 1) {
      total -= s.parts[0].text.length + (s.parts[0].output ? s.parts[0].output.length : 0)
      s.parts.shift()
    }
    if (s.parts.length > PARTS_LIMIT) s.parts.splice(0, s.parts.length - PARTS_LIMIT)
    if (s.parts.length === 1 && s.parts[0].text.length > TEXT_LIMIT) {
      s.parts[0].text = s.parts[0].text.slice(-TEXT_LIMIT)
    }
  }

  function push(s, key, kind, delta, name) {
    if (!delta) return
    let part = s.parts.find((p) => p.key === key)
    if (!part) {
      part = { key, kind, name, text: "", at: 0 }
      s.parts.push(part)
    }
    part.text += delta
    if (name && part.name !== name) part.name = name
    part.at = Date.now()
    s.updatedAt = Date.now()
    markChange(s, kind)
    trim(s)
  }

  // A part that is complete and known whole (text.ended, reasoning.ended, a
  // tool's input): set it rather than append, so a missed delta is repaired.
  function setPart(s, key, kind, text, name) {
    if (!text) return
    let part = s.parts.find((p) => p.key === key)
    if (!part) {
      part = { key, kind, name, text: "", at: 0 }
      s.parts.push(part)
    }
    part.text = text
    if (name) part.name = name
    part.at = Date.now()
    s.updatedAt = Date.now()
    markChange(s, kind)
    trim(s)
  }
  // A part that is not streamed text: a status line, an error, a tool result.
  function note(s, key, kind, text, extra = {}) {
    if (!text) return
    let part = s.parts.find((p) => p.key === key)
    if (!part) {
      part = { key, kind, text: "", at: 0 }
      s.parts.push(part)
    }
    part.kind = kind
    part.text = text
    part.at = Date.now()
    Object.assign(part, extra)
    s.updatedAt = Date.now()
    markChange(s, kind)
    trim(s)
  }

  // The name of a tool part already seen, so a later event without a name (the
  // stream sends it only once, on input.started) does not lose it.
  function partName(s, key) {
    const part = s.parts.find((p) => p.key === key)
    return (part && part.name) || ""
  }

  // Attach a tool's result to the call line, keeping the line itself.
  function setOutput(s, key, output, status) {
    const part = s.parts.find((p) => p.key === key)
    if (!part) return
    if (output) part.output = output
    if (status) part.status = status
    part.at = Date.now()
    s.updatedAt = Date.now()
    markChange(s, "tool")
    trim(s)
  }

  // Fill a conversation from its newest messages — everything already said,
  // not only the last assistant turn: a restart or a reconnect must not lose
  // the user's prompt or the answer so far.
  function seedFromMessages(s, msgs) {
    if (!Array.isArray(msgs) || msgs.length === 0) return
    let first = 0
    for (const msg of msgs) {
      const content = Array.isArray(msg?.content) ? msg.content : []
      if (msg?.type === "user") {
        const t = textOf(msg) || (typeof msg?.text === "string" ? msg.text : "")
        if (t && t.trim()) {
          const key = `user:${msg.id}`
          if (!s.parts.some((p) => p.key === key)) {
            setPart(s, key, "user", t)
            const part = s.parts.find((p) => p.key === key)
            if (part) part.at = msg.time?.created || Date.now()
          }
        }
        if (msg.time?.created && (!s.startedAt || msg.time.created < s.startedAt)) s.startedAt = msg.time.created
        continue
      }
      if (msg?.type !== "assistant") continue
      for (let i = 0; i < content.length; i++) {
        const part = content[i]
        const type = part?.type
        const key = `${msg.id}:${part?.id || i}`
        const at = part?.time?.start ?? msg.time?.created ?? 0
        if (type === "text") {
          const t = textOf(part)
          if (t) {
            setPart(s, key, "text", t)
            const p = s.parts.find((x) => x.key === key)
            if (p) p.at = part?.time?.end || at || p.at
          }
        } else if (type === "reasoning") {
          const t = textOf(part)
          if (t) {
            setPart(s, key, "reasoning", t)
            const p = s.parts.find((x) => x.key === key)
            if (p) p.at = part?.time?.end || at || p.at
          }
        } else if (type === "tool") {
          const state = part.state || {}
          const line = toolLine(part.name, state.input)
          const tkey = `tool:${part.id || key}`
          setPart(s, tkey, "tool", line, part.name)
          const out = outputOf({ content: state.content, metadata: state.metadata })
          setOutput(s, tkey, out, state.status === "error" ? "error" : state.status === "running" ? "running" : "done")
          const p = s.parts.find((x) => x.key === tkey)
          if (p) p.at = part?.time?.start || at || p.at
        }
      }
      if (msg.time?.created && (!s.startedAt || msg.time.created < s.startedAt)) s.startedAt = msg.time.created
      if (msg.time?.completed) s.updatedAt = Math.max(s.updatedAt, msg.time.completed)
      first++
    }
    if (first && !s.lastChangeAt) markChange(s, "seed")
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
    if (row.agent) s.agent = row.agent
    if (row.parentID || row.parent_id) s.parentID = row.parentID || row.parent_id
    if (row.outcome) s.outcome = row.outcome
    if (row.tokens) s.tokens = row.tokens
    if (typeof row.cost === "number") s.cost = row.cost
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

  // Every couple of seconds: the session list, then the newest messages of each
  // live conversation, so the window is complete even for a turn that began
  // before the plugin or whose frames were missed while the stream reconnected.
  let polling = false
  async function poll({ seeds = true } = {}) {
    if (polling) return
    polling = true
    try {
      const rows = await client.sessions(80)
      for (const row of rows) applySession(ensure(row.id), row)
      // forget conversations nothing has said anything about for a while
      const cutoff = Date.now() - Math.max(keepFinishedMs, 10 * 60_000)
      for (const [id, s] of sessions) {
        if (!s.live && s.updatedAt && s.updatedAt < cutoff) sessions.delete(id)
      }
      if (seeds) {
        // Seed a live conversation that has nothing yet, and repair one from
        // its messages after a reconnect (the stream missed whatever went by
        // while it was down). While the stream is up, its deltas are the
        // newest thing there is, so re-reading would only add churn.
        const need = [...sessions.values()]
          .filter((s) => s.live && (s.parts.length === 0 || (!connected && s.updatedAt > s.seededAt)))
          .slice(0, 8)
        await Promise.all(
          need.map(async (s) => {
            try {
              const msgs = await client.messages(s.id, 6)
              seedFromMessages(s, msgs)
              const last = msgs[msgs.length - 1]
              if (last?.id) s.seedMsg = last.id
              s.seededAt = Date.now()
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
    // Events that are not about one conversation's content still say the
    // machine is alive.
    const id = d.sessionID || d.form?.sessionID
    if (!id) return
    const s = ensure(id)
    if (d.assistantMessageID && d.assistantMessageID !== s.newestMsg) s.newestMsg = d.assistantMessageID
    // Anything that streams from a conversation means it is working right now.
    if (
      type !== "session.idle" &&
      type !== "session.error" &&
      type !== "session.step.ended" &&
      type !== "session.step.failed" &&
      type !== "session.usage.updated" &&
      type !== "session.usage.recorded" &&
      type !== "session.execution.succeeded" &&
      type !== "session.execution.failed" &&
      type !== "session.execution.interrupted"
    ) {
      markWorking(s)
    }
    switch (type) {
      case "session.created":
      case "session.renamed": {
        if (d.title) s.title = d.title
        if (d.agent) s.agent = d.agent
        if (d.model && typeof d.model === "object") {
          s.model = d.model.id || s.model
          s.provider = d.model.providerID || s.provider
        }
        s.updatedAt = Date.now()
        break
      }
      case "session.agent.selected":
        if (d.agent) s.agent = d.agent
        break
      case "session.model.selected":
        if (d.model && typeof d.model === "object") {
          s.model = d.model.id || s.model
          s.provider = d.model.providerID || s.provider
        }
        break
      case "session.execution.started":
        s.live = true
        s.endedAt = 0
        if (!s.startedAt) s.startedAt = Date.now()
        s.updatedAt = Date.now()
        break
      case "session.execution.succeeded":
        s.live = false
        s.endedAt = Date.now()
        s.outcome = "succeeded"
        s.retry = null
        s.updatedAt = Date.now()
        break
      case "session.execution.interrupted":
        s.live = false
        s.endedAt = Date.now()
        s.outcome = "interrupted"
        s.retry = null
        s.updatedAt = Date.now()
        break
      case "session.execution.failed": {
        s.live = false
        s.endedAt = Date.now()
        s.outcome = "failed"
        s.error = errTextOf(d.error) || s.error
        note(s, `error:${d.error?.type || "exec"}`, "error", s.error)
        break
      }
      case "session.step.started": {
        s.live = true
        s.endedAt = 0
        s.startedAt = d.started || Date.now()
        s.step++
        if (d.agent) s.agent = d.agent
        if (d.model && typeof d.model === "object") {
          s.model = d.model.id || s.model
          s.provider = d.model.providerID || s.provider
        }
        // A new step is a new assistant message, but the card is a transcript:
        // the prose and thinking of the earlier steps stay. `trim` keeps the
        // whole thing inside the memory budget.
        s.parts = s.parts.filter((p) => p.text || p.output)
        trim(s)
        s.updatedAt = Date.now()
        break
      }
      case "session.step.first-token":
        break
      case "session.step.streamed":
        s.updatedAt = Date.now()
        break
      case "session.step.ended":
        if (d.tokens) s.tokens = d.tokens
        if (typeof d.cost === "number") s.cost = d.cost
        if (d.finish === "error") s.outcome = "failed"
        s.updatedAt = Date.now()
        break
      case "session.step.failed": {
        if (d.tokens) s.tokens = d.tokens
        if (typeof d.cost === "number") s.cost = d.cost
        s.error = errTextOf(d.error) || s.error
        s.outcome = "failed"
        note(s, `error:${d.assistantMessageID || "step"}`, "error", s.error || "the step failed")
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
        setOutput(s, `tool:${d.id}`, "", "running")
        break
      case "session.tool.input.delta": {
        // The arguments arrive character by character; show them as they come
        // so a long call is visible before it finishes.
        const key = `tool:${d.id}`
        const name = partName(s, key) || "tool"
        const part = s.parts.find((p) => p.key === key)
        const acc = ((part && part.input) || "") + (d.delta || "")
        const p2 = acc.length > 4000 ? "…" + acc.slice(-4000) : acc
        setPart(s, key, "tool", toolLine(name, parseLoose(p2)), name)
        if (part) part.input = p2
        break
      }
      case "session.tool.input.ended":
      case "session.tool.called": {
        const name = d.name || d.input?.name || partName(s, `tool:${d.id}`) || "tool"
        const line = toolLine(name, inputOf(d))
        setPart(s, `tool:${d.id}`, "tool", line, name)
        const part = s.parts.find((p) => p.key === `tool:${d.id}`)
        if (part) part.input = ""
        break
      }
      case "session.tool.progress": {
        const key = `tool:${d.id}`
        const name = partName(s, key) || "tool"
        const md = d.metadata || {}
        if (typeof md.output === "string" && md.output.trim()) setOutput(s, key, oneLine(md.output, OUTPUT_LIMIT), "running")
        else if (md && Object.keys(md).length) {
          const part = s.parts.find((p) => p.key === key)
          if (part && !part.text) setPart(s, key, "tool", name, name)
        }
        break
      }
      case "session.tool.success": {
        const key = `tool:${d.id}`
        const name = d.name || partName(s, key) || "tool"
        if (!s.parts.some((p) => p.key === key)) setPart(s, key, "tool", toolLine(name, null), name)
        const status = d.metadata?.status === "running" ? "running" : "done"
        setOutput(s, key, outputOf(d), status)
        break
      }
      case "session.tool.failed": {
        const key = `tool:${d.id}`
        const name = d.name || partName(s, key) || "tool"
        if (!s.parts.some((p) => p.key === key)) setPart(s, key, "tool", toolLine(name, null), name)
        const part = s.parts.find((p) => p.key === key)
        const err = errTextOf(d.error)
        const out = [outputOf(d), err].filter(Boolean).join("\n")
        setOutput(s, key, out, "error")
        if (part) part.error = err
        break
      }
      case "session.tool.durable": {
        const key = `tool:${d.id}`
        const name = partName(s, key) || "tool"
        if (!s.parts.some((p) => p.key === key)) setPart(s, key, "tool", name, name)
        break
      }
      case "session.retry.scheduled": {
        const at = Number(d.at) || 0
        s.retry = { attempt: Number(d.attempt) || 0, at, error: errTextOf(d.error) }
        const when = at ? new Date(at).toLocaleTimeString() : ""
        note(
          s,
          "retry",
          "info",
          `${errTextOf(d.error) || "the provider refused"} — retry ${s.retry.attempt || 1}${when ? ` at ${when}` : ""}`
        )
        break
      }
      case "session.compaction.started":
        note(s, `compact:${d.reason || "auto"}:${Date.now()}`, "info", "compacting the context…")
        break
      case "session.compaction.delta":
        push(s, "compact", "info", d.text)
        break
      case "session.compaction.ended":
        if (d.tokens) s.tokens = d.tokens
        note(s, "compact", "info", "context compacted")
        break
      case "session.compaction.failed":
        note(s, "compact", "error", errTextOf(d.error) || "compaction failed")
        break
      case "session.synthetic":
        if (d.text) note(s, `synth:${d.description || d.text.slice(0, 24)}`, "info", d.text)
        break
      case "session.skill.activated":
        if (d.name) note(s, `skill:${d.id || d.name}`, "info", `skill ${d.name}`)
        break
      case "session.shell.started":
        if (d.shell?.command) note(s, `shell:${d.shell.id || Date.now()}`, "tool", `shell · ${oneLine(d.shell.command, 400)}`, { status: "running" })
        break
      case "session.shell.ended": {
        const key = `shell:${d.shell?.id || ""}`
        const out = typeof d.output === "string" ? d.output : outputOf({ content: d.output })
        if (out) setOutput(s, key, out, "done")
        break
      }
      case "session.inbox.delivered": {
        const item = d.item || {}
        if (item.type === "user") {
          const t = textOf(item.payload) || item.payload?.text || ""
          if (t && t.trim()) setPart(s, `user:${d.inboxID}`, "user", t)
        }
        break
      }
      case "session.usage.updated":
      case "session.usage.recorded":
        if (d.tokens) s.tokens = d.tokens
        if (typeof d.cost === "number") s.cost = d.cost
        break
      case "session.idle":
        s.live = false
        s.endedAt = Date.now()
        s.retry = null
        s.updatedAt = Date.now()
        break
      case "session.error":
        s.live = false
        s.endedAt = Date.now()
        s.outcome = "failed"
        s.error = errTextOf(d.error) || s.error
        if (s.error) note(s, `error:${d.error?.type || "session"}`, "error", s.error)
        s.updatedAt = Date.now()
        break
      default:
        return
    }
    touch()
  }

  // A half-written JSON tool input, read as far as it goes, so a streaming
  // `shell` call shows its command rather than a wall of braces.
  function parseLoose(text) {
    const t = String(text || "").trim()
    if (!t) return null
    if (t[0] !== "{" && t[0] !== "[") return { text: t }
    try {
      return JSON.parse(t)
    } catch {}
    const m = t.match(/"(command|filePath|path|pattern|query|url)"\s*:\s*"((?:[^"\\]|\\.)*)/)
    if (m) {
      try {
        return { [m[1]]: JSON.parse(`"${m[2]}"`) }
      } catch {
        return { [m[1]]: m[2] }
      }
    }
    return null
  }

  // The page's payload: live conversations first, then the ones that just
  // finished, each with everything it produced — cut to the last `truncate`
  // characters when the user asked for a tail, whole when they asked for all.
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
        .filter((p) => (p.text && p.text.trim()) || (p.output && p.output.trim()))
        .map((p) => {
          const out = { kind: p.kind, name: p.name || "", text: p.text, at: p.at || 0 }
          if (p.output) out.output = p.output
          if (p.status) out.status = p.status
          if (p.error) out.error = p.error
          return out
        })
      const total = parts.reduce((n, p) => n + charCount(p.text || "") + charCount(p.output || ""), 0)
      // Cut the whole conversation to its last `truncate` characters, walking
      // parts from the newest back, so the newest text is never dropped.
      let shown = parts
      let cut = false
      if (truncate > 0 && total > truncate) {
        cut = true
        let budget = truncate
        const kept = []
        for (let i = parts.length - 1; i >= 0 && budget > 0; i--) {
          const p = parts[i]
          // A tool's output is worth keeping whole when it fits; otherwise its
          // tail is the interesting part (the error, the last line).
          const body = p.output ? p.text + "\n" + p.output : p.text
          const chars = charCount(body)
          if (chars <= budget) {
            kept.unshift(p)
            budget -= chars
          } else {
            // A cut lands anywhere, often inside a run of newlines; leading
            // whitespace would show as blank lines under the "…" that says the
            // head is missing, so drop it.
            const tail = tailChars(body, budget).replace(/^\s+/, "")
            if (tail) {
              kept.unshift({ ...p, text: tail, output: undefined })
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
        truncated: cut || shown.length !== parts.length,
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
        endedAt: s.endedAt,
        lastChangeAt: s.lastChangeAt,
        lastChangeKind: s.lastChangeKind,
        error: s.error || "",
        retry: s.retry,
        tokens: s.tokens,
        cost: s.cost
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
