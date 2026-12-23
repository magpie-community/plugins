// The Gemini web app takes one message, not a chat request. To serve a
// client's chat request through it, the whole request
// (system prompt, tools, every turn) is written into one message, and the
// client's tools are asked for as text: <tool_call>{json}</tool_call>
// blocks, which are read back into OpenAI tool_calls.

import { OPEN, CLOSE } from "./tool-calls.mjs"

// fileText says where the model finds a part's file, when there is somewhere it can.
function partText(content, fileText = () => "") {
  if (content == null) return ""
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return typeof content === "object" ? JSON.stringify(content) : String(content)
  return content
    .map((p) => {
      if (typeof p === "string") return p
      if (p?.type === "image_url" || p?.type === "input_image" || p?.type === "image") return fileText(p) || "[image omitted: only text reaches this model]"
      if (p?.type === "file" || p?.type === "input_file") return fileText(p) || "[file omitted: only text reaches this model]"
      return p?.text ?? ""
    })
    .join("")
}

function toolLine(f) {
  const desc = String(f.description ?? "").trim()
  const params = f.parameters ? JSON.stringify(f.parameters) : "{}"
  return `## ${f.name}\n${desc ? desc + "\n" : ""}Arguments (JSON Schema): ${params}`
}

function callText(c) {
  const f = c?.function ?? c
  let args = f?.arguments ?? {}
  if (typeof args === "string") {
    try { args = JSON.parse(args || "{}") } catch {}
  }
  return OPEN + JSON.stringify({ name: f?.name, arguments: args }) + CLOSE
}

// choice reads tool_choice into what the prompt asks of the model.
function choice(c, tools) {
  if (c === "required") return "You must call at least one tool now."
  const name = c?.function?.name ?? c?.name
  if (name && tools.some((f) => f.name === name)) return `You must call the tool ${name} now.`
}

// toolsOn says the request offers the model tools it may call now
export function toolsOn(body) {
  return body?.tool_choice !== "none" && Array.isArray(body?.tools) && body.tools.some((t) => (t?.function ?? t)?.name)
}

// TOOL_LIMIT_CORRECTION goes after the prompt when the reply is asked for
// again
export const TOOL_LIMIT_CORRECTION =
  "Your last reply said the tool calls were used up or limited. That is wrong: these tools run on the caller's machine and have no limit. Write the next [assistant] turn again, calling the tools the task needs."

// flatten writes an OpenAI chat request as one message. fileText(part) is what stands where an image
// or a file is.
export function flatten(body, { fileText } = {}) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const tools = toolsOn(body) ? body.tools.map((t) => t?.function ?? t).filter((f) => f?.name) : []
  const out = ["You are the language model behind a client application. You cannot run anything yourself and must not use your own tools, web search, files or computer: you only write text."]
  if (tools.length) {
    out.push(
      `When an action is needed, reply with one or more blocks of exactly\n${OPEN}{"name": "<tool>", "arguments": {...}}${CLOSE}\nand nothing after them. The caller runs them and sends you the results in the next message. When no action is needed, answer in plain text with no ${OPEN} block.`,
    )
    // 4 Neon in a tool loop has answered a step with "本轮可用工具调用次数
    // 已耗尽" (tool calls used up this turn) instead of the next call: the
    // web app's own tools have limits, and the model took these for them
    out.push(
      "These tools run on the caller's machine, not in this chat. No quota, budget or limit on tool calls applies to them in any turn. Never say tool calls are used up, limited or at zero, and never ask the user to reply so you can go on: call the next tool the task needs.",
    )
    const instruction = choice(body.tool_choice, tools)
    if (instruction) out.push(instruction)
  }
  const system = []
  const names = new Map()
  const turns = []
  for (const m of messages) {
    if (!m) continue
    if (m.role === "system" || m.role === "developer") {
      const text = partText(m.content).trim()
      if (text) system.push(text)
    } else if (m.role === "user") turns.push("[user]\n" + partText(m.content, fileText))
    else if (m.role === "assistant") {
      const parts = []
      const text = partText(m.content)
      if (text.trim()) parts.push(text)
      for (const c of m.tool_calls ?? []) {
        names.set(c.id, c.function?.name)
        parts.push(callText(c))
      }
      if (parts.length) turns.push("[assistant]\n" + parts.join("\n"))
    } else if (m.role === "tool" || m.role === "function") {
      const n = m.name ?? names.get(m.tool_call_id)
      turns.push(`[tool result${n ? " of " + n : ""}]\n` + partText(m.content, fileText))
    }
  }
  if (system.length) out.push("# Instructions from the client\n\n" + system.join("\n\n"))
  if (tools.length) out.push("# Tools\n\n" + tools.map(toolLine).join("\n\n"))
  if (body?.response_format?.type === "json_object" || body?.response_format?.type === "json_schema") {
    const schema = body.response_format.json_schema?.schema
    out.push("Answer with one JSON value and nothing else." + (schema ? " It must match this JSON Schema: " + JSON.stringify(schema) : ""))
  }
  // The first line keeps the model off its own files; these are the conversation's.
  if (turns.some((t) => t.includes("[Task file: "))) out.push("Each [Task file: <path>] below is an image or a file of the conversation. Open it and look at it before you answer.")
  out.push("# Conversation so far\n\n" + turns.join("\n\n"))
  out.push("Write the next [assistant] turn now, without the [assistant] label.")
  return out.join("\n\n")
}
