/**
 * Raccoon trailing-assistant repair.
 *
 * A chat whose last message is a plain assistant message (no tool_calls) is a
 * valid prefill shape for some APIs, but Raccoon's `sn-sensenova-6-8-flash-lite`
 * answers it with a silent empty reply: HTTP 200, `finish_reason: stop`, no
 * content and no reasoning. Measured on this machine, 6 of 6 replies empty.
 * Appending an explicit continuation user turn makes the model answer
 * (6/6 answered in the same run). The same shape is fixed for
 * `sensenova-token-plan/sensenova-6.8-flash-lite` in packages/sensenova
 * (plugins#2367); this is the raccoon half, which is a separate plugin.
 *
 * Scope: only the `sn-sensenova-6-8-flash-lite` ids, and only a trailing
 * assistant with no tool calls. The non-lite `sn-sensenova-6-8-flash` answers
 * the shape normally and is left byte-for-byte as it came. The appended text
 * is deliberately generic: "Continue. Answer the previous question." It is a
 * continuation instruction, not an invented user statement.
 */

export function shortModelId(modelId) {
  return String(modelId ?? "").split("/").pop()?.toLowerCase() || ""
}

const FLASH_LITE_IDS = new Set(["sn-sensenova-6-8-flash-lite"])

export function isRaccoonSensenovaFlashLite68(modelId) {
  // Exact short id measured with the silent empty reply; an id-parts test
  // would also match never-measured ids like sensenova-v6-flash-lite-8k.
  return FLASH_LITE_IDS.has(shortModelId(modelId))
}

export const CONTINUE = "Continue. Answer the previous question."

/**
 * Append a continuation user turn when the body ends on an assistant message.
 * Returns true when the body was changed.
 */
export function repairTrailingAssistant(body, { modelId = "", enabled = true } = {}) {
  if (!enabled || !isRaccoonSensenovaFlashLite68(modelId)) return false
  const messages = body?.messages
  if (!Array.isArray(messages) || messages.length === 0) return false
  const last = messages[messages.length - 1]
  if (!last || typeof last !== "object") return false
  if (last.role !== "assistant") return false
  if (Array.isArray(last.tool_calls) && last.tool_calls.length > 0) return false
  messages.push({ role: "user", content: CONTINUE })
  return true
}
