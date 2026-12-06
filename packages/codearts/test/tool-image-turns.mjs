// Synthetic structure of a 17-request host trace. No real prompts, paths,
// image bytes, credentials or request IDs from the local archive are retained.
export const imagePart = number => ({
  type: "image_url", image_url: { url: `https://offline.invalid/tool-image-${number}.png` },
})

export function imageReadResult(number, { name = "read", result = "Image read successfully" } = {}) {
  const id = `offline-read-${number}`
  return [
    { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: {
      name, arguments: JSON.stringify({ path: `offline-image-${number}.png` }),
    } }] },
    { role: "tool", tool_call_id: id, content: result },
    { role: "user", content: [imagePart(number)] },
  ]
}

export function toolImageTurnRequests() {
  const messages = [{ role: "system", content: "offline environment" }, { role: "user", content: "Create an animation." }]
  const requests = [structuredClone(messages)]
  const steps = ["write", "shell", "shell", "read", "shell", "read", "shell", "read",
    "edit", "edit", "edit", "edit", "edit", "shell", "read", "shell"]
  for (const [index, name] of steps.entries()) {
    if (name === "read") messages.push(...imageReadResult(index))
    else messages.push(
      { role: "assistant", content: null, tool_calls: [{ id: `offline-tool-${index}`, type: "function", function: { name, arguments: "{}" } }] },
      { role: "tool", tool_call_id: `offline-tool-${index}`, content: "ok" },
    )
    requests.push(structuredClone(messages))
  }
  return requests
}
