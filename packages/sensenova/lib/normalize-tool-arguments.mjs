/**
 * SenseNova tool-call argument shape normalization.
 *
 * SenseNova's OpenAI-compatible `/v1/chat/completions` rejects a
 * `tool_calls[].function.arguments` value that is an object, array, number or
 * boolean with an exact Go error: `cannot unmarshal ... into ... arguments of
 * type string`. OpenAI-compatible clients send the value as a JSON string;
 * when a client accidentally sends a parsed object, stringify it here so the
 * request reaches the vendor in the shape its schema requires.
 *
 * Scope: this is intentionally narrow. Only assistant tool-call arguments are
 * touched; already-string values, missing arguments, other message fields and
 * non-SenseNova model ids are left byte-for-byte alone. A model filter is
 * passed in by the caller, so this module has no provider-specific id list.
 */

/** Last path segment of a model id, lower-cased. */
export function shortModelId(modelId) {
  return String(modelId ?? "").split("/").pop()?.toLowerCase() || "";
}

/** True for the SenseNova 6.8 flash models this fix was measured on. */
export function isSenseNovaFlash68(modelId) {
  const name = shortModelId(modelId);
  return ["sensenova", "6", "8", "flash"].every((part) => name.includes(part));
}

/**
 * Normalize tool-call arguments in place (the caller parsed the JSON body).
 * Returns the number of arguments values changed.
 */
export function stringifyToolArguments(body, { modelId = "", enabled = true } = {}) {
  if (!enabled || !isSenseNovaFlash68(modelId)) return 0;
  const messages = body?.messages;
  if (!Array.isArray(messages)) return 0;
  let changed = 0;
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const calls = message.tool_calls;
    if (!Array.isArray(calls)) continue;
    for (const call of calls) {
      const fn = call?.function;
      if (!fn || typeof fn !== "object") continue;
      const args = fn.arguments;
      if (typeof args === "string" || args === undefined) continue;
      // JSON.stringify(undefined) is undefined; null stays JSON "null".
      const text = JSON.stringify(args);
      if (typeof text !== "string") continue;
      fn.arguments = text;
      changed++;
    }
  }
  return changed;
}
