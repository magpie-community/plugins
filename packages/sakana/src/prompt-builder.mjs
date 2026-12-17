import { getModelContextWindow } from "./constants.mjs"

export function estimateTokenCount(text) {
  if (!text) return 0
  return Math.ceil(String(text).length / 3.5)
}

function extractMessageText(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        if (part?.type === "text" && typeof part.text === "string") return part.text
        if (part?.type === "input_text" && typeof part.text === "string") return part.text
        return ""
      })
      .filter(Boolean)
      .join("\n")
  }
  if (content && typeof content === "object") {
    return JSON.stringify(content)
  }
  return ""
}

function normalizeTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return []
  return tools
    .map((t) => {
      if (t?.type === "function" && t.function) {
        return {
          name: t.function.name,
          description: t.function.description || "",
          parameters: t.function.parameters || { type: "object", properties: {} },
        }
      }
      if (t?.type === "function" && t.name) {
        return {
          name: t.name,
          description: t.description || "",
          parameters: t.parameters || { type: "object", properties: {} },
        }
      }
      return null
    })
    .filter((t) => t && t.name)
}

function buildToolInstructions(tools, toolChoice) {
  const formatted = normalizeTools(tools)
  if (formatted.length === 0) return ""
  if (toolChoice === "none") return ""

  let choiceRule = ""
  if (toolChoice === "required") {
    choiceRule = "\n6. You MUST call at least one tool from the list above."
  } else if (toolChoice && typeof toolChoice === "object") {
    const forcedName = toolChoice.function?.name || toolChoice.name
    if (forcedName) {
      choiceRule = `\n6. You MUST call the tool named "${forcedName}".`
    }
  }

  return [
    "\n\n# TOOLS AVAILABLE",
    "You have access to the following tools:",
    JSON.stringify(formatted, null, 2),
    "",
    "# TOOL CALLING FORMAT (MANDATORY)",
    "To call a tool, output a JSON object wrapped EXACTLY in <tool_call> tags:",
    "",
    "<tool_call>",
    '{"name": "tool_name", "arguments": {"param_name": "value"}}',
    "</tool_call>",
    "",
    "CRITICAL RULES:",
    "1. ONLY use <tool_call>...</tool_call> tags for tool calling.",
    "2. You may call multiple tools by outputting multiple <tool_call> blocks.",
    "3. Do NOT output extra prose after <tool_call> blocks.",
    "4. The JSON inside <tool_call> MUST be valid JSON.",
    `5. NEVER invent tool names — use ONLY names from TOOLS AVAILABLE.${choiceRule}`,
    "",
  ].join("\n")
}

/**
 * Repair dangling tool_calls / tool responses so conversation history stays coherent.
 */
function repairMessages(messages) {
  if (!Array.isArray(messages)) return []
  const repaired = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (!msg || typeof msg !== "object") continue
    repaired.push(msg)

    if (msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      const nextToolIds = new Set()
      let j = i + 1
      while (j < messages.length && (messages[j]?.role === "tool" || messages[j]?.role === "function")) {
        if (messages[j].tool_call_id) nextToolIds.add(messages[j].tool_call_id)
        j++
      }
      for (const tc of msg.tool_calls) {
        if (tc?.id && !nextToolIds.has(tc.id)) {
          repaired.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.function?.name || "tool",
            content: "[tool result omitted]",
          })
        }
      }
    }
  }
  return repaired
}

function formatMessageEntry(msg, allMessages, index) {
  const contentStr = extractMessageText(msg.content)

  if (msg.role === "user") {
    return `User: ${contentStr}`
  }

  if (msg.role === "assistant") {
    let body = contentStr
    if (msg.reasoning_content) {
      body = `<think>\n${msg.reasoning_content}\n</think>\n${body}`
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        const rawArgs = tc?.function?.arguments
        let parsedArgs = {}
        if (typeof rawArgs === "string") {
          try {
            parsedArgs = JSON.parse(rawArgs)
          } catch {
            parsedArgs = {}
          }
        } else if (rawArgs && typeof rawArgs === "object") {
          parsedArgs = rawArgs
        }
        const block = `<tool_call>\n${JSON.stringify({
          name: tc?.function?.name || "",
          arguments: parsedArgs,
        })}\n</tool_call>`
        body = body ? `${body}\n${block}` : block
      }
    }
    return `Assistant: ${body.trim()}`
  }

  if (msg.role === "tool" || msg.role === "function") {
    let toolName = msg.name || ""
    if (!toolName && msg.tool_call_id) {
      for (let j = index - 1; j >= 0; j--) {
        const prev = allMessages[j]
        if (prev?.role === "assistant" && Array.isArray(prev.tool_calls)) {
          const hit = prev.tool_calls.find((tc) => tc.id === msg.tool_call_id)
          if (hit?.function?.name) {
            toolName = hit.function.name
            break
          }
        }
      }
    }
    return `Tool Response (${toolName || "tool"}): ${contentStr}`
  }

  return `${msg.role || "user"}: ${contentStr}`
}

/**
 * Convert OpenAI chat completion request body into a single Sakana prompt string,
 * respecting the model's context window.
 */
export function buildSakanaPrompt(body, { toolBridgeEnabled = true, modelId = "fugu-max" } = {}) {
  const repaired = repairMessages(body?.messages || [])
  const systemParts = []
  const convoEntries = []

  for (let i = 0; i < repaired.length; i++) {
    const msg = repaired[i]
    if (msg.role === "system" || msg.role === "developer") {
      const text = extractMessageText(msg.content)
      if (text) systemParts.push(text)
    } else {
      convoEntries.push(formatMessageEntry(msg, repaired, i))
    }
  }

  const tools = toolBridgeEnabled ? body?.tools : []
  const toolInstructions = buildToolInstructions(tools, body?.tool_choice)
  const systemBlock = [systemParts.join("\n\n").trim(), toolInstructions.trim()].filter(Boolean).join("\n\n")

  const contextLimit = getModelContextWindow(modelId)
  const maxPromptTokens = Math.max(4096, contextLimit - 16_384)
  const systemTokens = estimateTokenCount(systemBlock)
  let remainingTokens = Math.max(2048, maxPromptTokens - systemTokens)

  // Keep the most recent turns that fit inside the context budget
  const kept = []
  for (let i = convoEntries.length - 1; i >= 0; i--) {
    const entry = convoEntries[i]
    const tokens = estimateTokenCount(entry)
    if (kept.length > 0 && tokens > remainingTokens) break
    kept.unshift(entry)
    remainingTokens -= tokens
  }

  const parts = []
  if (systemBlock) {
    parts.push(`[System Instructions]\n${systemBlock}`)
  }
  if (kept.length > 0) {
    parts.push(kept.join("\n\n"))
  }

  const finalPrompt = parts.join("\n\n").trim() || "Hello"
  return {
    prompt: finalPrompt,
    promptTokens: estimateTokenCount(finalPrompt),
    hasBridgedTools: Boolean(toolInstructions),
    normalizedTools: normalizeTools(tools),
  }
}
