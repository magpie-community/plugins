/**
 * SenseNova trailing-assistant repair.
 *
 * A request whose last message is a plain assistant message (no tool_calls)
 * is a valid prefill shape for some APIs, but SenseNova's 6.8 flash **lite**
 * models answer it with an empty message (HTTP 200, finish_reason stop, no
 * content and no reasoning), or occasionally reasoning only. Appending an
 * explicit continuation user turn makes the model answer the previous
 * question; an empty user turn is only a partial, model-dependent fix
 * (measured at max_tokens 1024: token-plan flash-lite 4/10 -> 7/10 with an
 * empty turn, raccoon flash-lite 0/10 -> 0/10, both 10/10 with the
 * instruction).
 *
 * Scope: only the 6.8 flash **lite** ids. The non-lite `6.8-flash` models
 * answer the trailing-assistant shape normally (10/10 in the same runs), so
 * their requests are left byte-for-byte as they came. Also only a trailing
 * assistant with no tool calls. The appended text is deliberately generic:
 * "Continue. Answer the previous question." It is a continuation
 * instruction, not an invented user statement.
 */

export function shortModelId(modelId) {
  return String(modelId ?? "").split("/").pop()?.toLowerCase() || "";
}

export function isSenseNovaFlashLite68(modelId) {
  const name = shortModelId(modelId);
  return ["sensenova", "6", "8", "flash", "lite"].every((part) => name.includes(part));
}

export const CONTINUE = "Continue. Answer the previous question.";

/**
 * Append a continuation user turn when the body ends on an assistant message.
 * Returns true when the body was changed.
 */
export function repairTrailingAssistant(body, { modelId = "", enabled = true } = {}) {
  if (!enabled || !isSenseNovaFlashLite68(modelId)) return false;
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const last = messages[messages.length - 1];
  if (!last || typeof last !== "object") return false;
  if (last.role !== "assistant") return false;
  if (Array.isArray(last.tool_calls) && last.tool_calls.length > 0) return false;
  messages.push({ role: "user", content: CONTINUE });
  return true;
}
