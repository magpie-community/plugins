/**
 * SenseNova trailing-assistant repair.
 *
 * A request whose last message is a plain assistant message (no tool_calls)
 * is a valid prefill shape for some APIs, but SenseNova's 6.8 flash models
 * answer it with an empty message (HTTP 200, finish_reason stop, empty
 * content), or occasionally reasoning only. Appending an explicit user turn
 * makes the model answer the previous question; an empty user turn does not
 * (measured: empty user still 3/3 empty on flash-lite).
 *
 * Scope: only SenseNova 6.8 flash model ids, only a trailing assistant with no
 * tool calls, and only when no other repair has already appended a user turn.
 * The appended text is deliberately generic: "Continue. Answer the previous
 * question." It is a continuation instruction, not an invented user statement.
 */

export function shortModelId(modelId) {
  return String(modelId ?? "").split("/").pop()?.toLowerCase() || "";
}

export function isSenseNovaFlash68(modelId) {
  const name = shortModelId(modelId);
  return ["sensenova", "6", "8", "flash"].every((part) => name.includes(part));
}

export const CONTINUE = "Continue. Answer the previous question.";

/**
 * Append a continuation user turn when the body ends on an assistant message.
 * Returns true when the body was changed.
 */
export function repairTrailingAssistant(body, { modelId = "", enabled = true } = {}) {
  if (!enabled || !isSenseNovaFlash68(modelId)) return false;
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const last = messages[messages.length - 1];
  if (!last || typeof last !== "object") return false;
  if (last.role !== "assistant") return false;
  if (Array.isArray(last.tool_calls) && last.tool_calls.length > 0) return false;
  messages.push({ role: "user", content: CONTINUE });
  return true;
}