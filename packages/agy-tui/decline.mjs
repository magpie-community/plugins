export const TOOL_OFF_PROMPT =
  "Your last reply was empty. The built-in tool you called is turned off in this session, so that call did not run. " +
  "This is not the user refusing access to the project, and there is no need to ask for workspace access or permission. " +
  "Continue with the tools you were given: make the tool call you need with one of them, or give your answer."

export const PDF_PATH_OFF_PROMPT =
  "Your last reply was empty. The file path you tried to use was denied because it is outside this turn's workspace or was not attached in this turn. " +
  "Do not retry that path. Use only the PDF attachment path provided for this turn with read_file, or continue with the other tools you were given, or give your answer. " +
  "If you need another file, ask the user to attach it."

export const MAX_TOOL_OFF = 2

const READY = "? for shortcuts"
const BUSY = "esc to cancel"
const YES = /^[ \t>]*1\.\s+Yes\b/
const NO = /^[ \t>]*\d+\.\s+No, (?:deny|cancel)\b/
// only a read of a file outside the workspace is a path rejection: a
// command's preview may quote "allow access to this file", and a write's
// prompt says "Allow write access to this file?"
const READ = /(?:^|\b)(?:read|reading|access to (?:this|the) (?:file|path|folder))\b/i
const WRITE = /\b(?:write|edit|modify|create|delete|save|overwrite)\b/i
const OUTSIDE = /\bnon-workspace\b/i

const sentences = (text) => String(text ?? "").split(/(?<=[.?!])\s+|\n/).map((s) => s.trim()).filter(Boolean)

export function approvalOf(screen) {
  const text = String(screen ?? "")
  const lines = text.split("\n").map((line) => line.trimEnd())
  // the last approval block on screen: an earlier list that happens to
  // hold "1. Yes" must not move the question or pick the wrong options
  let yes = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!YES.test(lines[i])) continue
    if (lines.slice(i + 1, i + 9).some((line) => NO.test(line))) {
      yes = i
      break
    }
  }
  if (yes < 0) return null
  const no = lines.findIndex((line, i) => i > yes && i <= yes + 8 && NO.test(line))
  if (no < 0) return null
  const head = lines.slice(0, yes).findLastIndex((line) => /^\s*●/.test(line))
  const question = lines.slice(head < 0 ? Math.max(0, yes - 4) : head, yes)
    .map((line) => line.trim().replace(/\s*\(ctrl\+o to expand\)$/, ""))
    .filter(Boolean)
    .join("\n")
  const last = sentences(question).at(-1) ?? ""
  const options = lines.slice(yes, no + 1)
    .map((line) => line.replace(/^[ \t>]*\d+\.\s+/, "").trim())
    .join("\n")
  return {
    question: question || "agy asked to approve one of its own tools",
    rejection: READ.test(last) && !WRITE.test(last) && OUTSIDE.test(options) ? "path" : "tool",
  }
}

export function promptAfterDenial({ pdfMode = false, rejection = "tool" } = {}) {
  return pdfMode && rejection === "path" ? PDF_PATH_OFF_PROMPT : TOOL_OFF_PROMPT
}

export function declineState({ withTools = false, pdfMode = false, maxToolOff = MAX_TOOL_OFF, streamed = false } = {}) {
  const limit = Number.isFinite(maxToolOff) && maxToolOff >= 0 ? Math.floor(maxToolOff) : MAX_TOOL_OFF
  return Object.freeze({
    phase: "running",
    withTools: Boolean(withTools),
    pdfMode: Boolean(pdfMode),
    maxToolOff: limit,
    retries: 0,
    declined: Object.freeze([]),
    streamed: Boolean(streamed),
    lastApproval: null,
    lastRejection: "tool",
    finished: false,
    finishReason: "",
  })
}

const freezeState = (state, changes = {}) => Object.freeze({
  ...state,
  ...changes,
  declined: changes.declined ? Object.freeze([...changes.declined]) : state.declined,
})

const result = (state, action) => ({
  state,
  action: action ? Object.freeze(action) : null,
})

const waiting = (state, reason) => result(state, { kind: "wait", reason })

function finish(state, reason, includeDeclinedNote = false) {
  const next = freezeState(state, { phase: "finished", finished: true, finishReason: reason })
  return result(next, { kind: "finish", reason, declined: next.declined, includeDeclinedNote })
}

function afterDenial(state) {
  if (!state.withTools) return finish(state, "no-tools", true)
  if (state.streamed) return finish(state, "streamed", true)
  if (state.retries >= state.maxToolOff) return finish(state, "retry-limit", true)
  const next = freezeState(state, { phase: "continued", retries: state.retries + 1 })
  return result(next, {
    kind: "continue",
    retry: next.retries,
    text: promptAfterDenial({ pdfMode: state.pdfMode, rejection: state.lastRejection }),
  })
}

function approval(state, event) {
  const found = event.screen ? approvalOf(event.screen) : null
  const rejection = event.rejection === "path" || found?.rejection === "path" ? "path" : "tool"
  const question = String(event.question ?? found?.question ?? "agy asked to approve one of its own tools").trim()
  const key = `${rejection}\n${question}`
  if (state.lastApproval === key && (state.phase === "deny" || state.phase === "await-ready")) {
    return waiting(state, state.phase === "deny" ? "denial" : "ready")
  }
  const next = freezeState(state, {
    phase: "deny",
    declined: [...state.declined, question],
    lastApproval: key,
    lastRejection: rejection,
    streamed: state.streamed || Boolean(event.streamed),
  })
  return result(next, { kind: "deny", note: question, rejection })
}

export function declineStep(state, event = {}) {
  if (!state || state.finished) return result(state, null)
  const kind = event.kind ?? event.type
  if (event.streamed === true && !state.streamed) state = freezeState(state, { streamed: true })

  if (kind === "denied") {
    const next = freezeState(state, { phase: "await-ready" })
    return waiting(next, "ready")
  }
  if (kind === "approval") return approval(state, event)

  if (kind === "ready") {
    // index.mjs's ready() already means READY and not BUSY; the screen it
    // passes is checked here too, so a fresh approval still wins
    if (event.screen !== undefined) {
      const text = String(event.screen ?? "")
      if (approvalOf(text)) return approval(state, { kind: "approval", screen: text })
      if (text.includes(BUSY)) return waiting(state, "ready")
    }
    if (state.phase === "deny" || state.phase === "await-ready") return afterDenial(state)
    return waiting(state, "answer")
  }

  if (kind === "screen") {
    const text = String(event.text ?? event.screen ?? "")
    const found = approvalOf(text)
    if (found) {
      const key = `${found.rejection}\n${found.question}`
      if (state.lastApproval === key && (state.phase === "deny" || state.phase === "await-ready")) {
        return waiting(state, state.phase === "deny" ? "denial" : "ready")
      }
      return approval(state, { kind: "approval", screen: text, streamed: Boolean(event.streamed) })
    }
    const ready = event.ready !== false && text.includes(READY) && !text.includes(BUSY)
    if (ready) {
      if (state.phase === "deny" || state.phase === "await-ready") return afterDenial(state)
      return waiting(state, "answer")
    }
    return waiting(state, state.phase === "await-ready" || state.phase === "deny" ? "ready" : "answer")
  }

  return waiting(state, state.phase === "await-ready" || state.phase === "deny" ? "ready" : "answer")
}
