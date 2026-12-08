// The continuation carrier for a chat that ends on the assistant's own
// words. legacyView drops thinking blocks, but this also accepts a
// Chat shape that still carries them, so a thinking block never becomes a
// 400 on the way to agy.
export const CONTINUE_NOTE = "(system note: the last message above is part of your own reply; continue exactly from where it stops, and do not repeat it.)"

// assistantTextOf is an assistant message's visible text, skipping thinking
// metadata, or null when it carries a tool or another non-text block.
export function assistantTextOf(message) {
  if (!message || message.role !== "assistant") return null
  if (typeof message.content === "string") return message.content
  if (!Array.isArray(message.content)) return null
  let text = ""
  for (const block of message.content) {
    if (!block) return null
    if (block.type === "thinking" || block.type === "redacted_thinking") continue
    if (block.type !== "text" || typeof block.text !== "string") return null
    text += block.text
  }
  return text
}

// visibleSegments is the visible text of an assistant message, a block at a
// time, or null when it carries a tool or another non-text block.
function visibleSegments(message) {
  if (!message || message.role !== "assistant") return null
  if (typeof message.content === "string") return [message.content]
  if (!Array.isArray(message.content)) return null
  const pieces = []
  for (const block of message.content) {
    if (!block) return null
    if (block.type === "thinking" || block.type === "redacted_thinking") continue
    if (block.type !== "text" || typeof block.text !== "string") return null
    pieces.push(block.text)
  }
  return pieces
}

// joinVisible joins in order: a space only where neither side already has
// whitespace at the join.
function joinVisible(pieces) {
  return pieces.reduce((text, more) => text + (text && !/\s$/.test(text) && !/^\s/.test(more) ? " " : "") + more, "")
}

// continued returns a new array: the chat with the continuation note after
// a trailing run of assistant messages that are visible words alone. The run
// becomes one assistant message with only its visible text, thinking and
// redacted_thinking dropped. A run with an unanswered call, a non-text
// block, an empty last message, or no user before it is left as it is for
// the caller to refuse.
export function continued(messages) {
  if (!Array.isArray(messages)) return messages
  if (process.env.AGY_TUI_PREFILL === "0") return [...messages]
  if (!messages.length) return [...messages]
  const last = messages.at(-1)
  if (last?.role !== "assistant") return [...messages]

  let start = messages.length
  while (start > 0 && messages[start - 1]?.role === "assistant") {
    const message = messages[start - 1]
    if (Array.isArray(message.tool_calls) && message.tool_calls.length) return [...messages]
    if (visibleSegments(message) === null) return [...messages]
    start--
  }
  if (!assistantTextOf(last).trim()) return [...messages]
  if (!messages.some((message) => message?.role === "user")) return [...messages]
  const pieces = messages.slice(start).flatMap((message) => visibleSegments(message)).filter((piece) => piece !== "")
  const text = joinVisible(pieces)
  if (!text.trim()) return [...messages]
  return [...messages.slice(0, start), { role: "assistant", content: text }, { role: "user", content: CONTINUE_NOTE }]
}
