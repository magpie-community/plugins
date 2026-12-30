export const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
export const MAX_CONTINUATION_HOPS = 32

const INTERACTIONS_SUFFIX_RE = /\/interactions(?:[/?#].*)?$/i
const LEVEL_REFUSED_RE =
  /(?:thinking[ _]level\W+(?:(minimal|low|medium|high|xhigh)\W+is not supported|is unsupported\W+thinking_level_(minimal|low|medium|high|xhigh))|(minimal|xhigh)\W+thinking[ _]level\W+(?:is )?(?:not supported|unsupported))/i

const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value)

export function normalizeInteractionsBase(raw) {
  const trimmed = typeof raw === "string" ? raw.trim() : ""
  if (!trimmed) return DEFAULT_BASE_URL
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const stripped = withScheme.replace(/\/+$/, "").replace(INTERACTIONS_SUFFIX_RE, "").replace(/\/+$/, "")
  try {
    const parsed = new URL(stripped)
    if (parsed.hostname.toLowerCase() === "generativelanguage.googleapis.com" && parsed.pathname.replace(/^\/+|\/+$/g, "") === "") {
      return `${stripped}/v1beta`
    }
  } catch {
    return stripped
  }
  return stripped
}

export function isOfficialGoogleBase(baseUrl) {
  try {
    return new URL(normalizeInteractionsBase(baseUrl)).hostname.toLowerCase() === "generativelanguage.googleapis.com"
  } catch {
    return false
  }
}

export function interactionsEndpoint(baseUrl) {
  return `${normalizeInteractionsBase(baseUrl)}/interactions`
}

export function detectClientProtocol(urlString) {
  let pathname = ""
  try {
    pathname = new URL(urlString).pathname
  } catch {
    pathname = String(urlString ?? "").split(/[?#]/, 1)[0]
  }
  const normalized = pathname.replace(/\/+$/, "")
  if (/\/responses$/i.test(normalized)) return "responses"
  if (/\/chat\/completions$/i.test(normalized)) return "chat"
  if (/\/messages$/i.test(normalized)) return "anthropic"
  return null
}

export function buildAuthHeaders(apiKey, authHeader = "x-goog-api-key", extraHeaders = {}) {
  const headers = new Headers()
  if (isRecord(extraHeaders)) {
    for (const [headerName, headerValue] of Object.entries(extraHeaders)) {
      if (typeof headerValue === "string" && headerName.trim()) {
        headers.set(headerName.trim(), headerValue)
      }
    }
  }
  const mode = typeof authHeader === "string" && authHeader.trim() ? authHeader.trim() : "x-goog-api-key"
  const lowerMode = mode.toLowerCase()
  if (apiKey) {
    if (lowerMode === "authorization" || lowerMode === "bearer") {
      const bearerValue = /^bearer\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`
      headers.set("authorization", bearerValue)
    } else {
      headers.set(mode, apiKey)
    }
  }
  headers.set("content-type", "application/json")
  return headers
}

export function geminiGeneration(modelId) {
  const cleaned = String(modelId ?? "")
    .trim()
    .toLowerCase()
    .replace(/^models\//, "")
    .replace(/^google\//, "")
  const match = /^gemini-(\d+)(?:\.(\d+))?/.exec(cleaned)
  return match ? Number(match[1]) : 0
}

export function stripModelPrefix(modelId) {
  return String(modelId ?? "")
    .trim()
    .replace(/^gemini-interactions\//, "")
    .replace(/^models\//, "")
}

export function resolveUpstreamModel(logicalModel, modelMap = {}, customUpstreamMap = {}) {
  const raw = String(logicalModel ?? "").trim()
  const stripped = stripModelPrefix(raw)
  if (isRecord(modelMap)) {
    if (typeof modelMap[raw] === "string" && modelMap[raw].trim()) return modelMap[raw].trim()
    if (typeof modelMap[stripped] === "string" && modelMap[stripped].trim()) return modelMap[stripped].trim()
  }
  if (isRecord(customUpstreamMap)) {
    if (typeof customUpstreamMap[raw] === "string" && customUpstreamMap[raw].trim()) return customUpstreamMap[raw].trim()
    if (typeof customUpstreamMap[stripped] === "string" && customUpstreamMap[stripped].trim()) return customUpstreamMap[stripped].trim()
  }
  return stripped
}

export function interactionsThinkingLevel(modelId, effort) {
  const normalized = String(effort ?? "")
    .trim()
    .toLowerCase()
  if (normalized === "minimal" || normalized === "low" || normalized === "medium" || normalized === "high") {
    return normalized
  }
  if (normalized === "xhigh" || normalized === "max" || normalized === "ultra") {
    const generation = geminiGeneration(modelId)
    if (generation > 0 && generation < 4) return "high"
    return "xhigh"
  }
  return ""
}

export function parseRefusedThinkingLevel(bodyText) {
  const match = LEVEL_REFUSED_RE.exec(String(bodyText ?? ""))
  if (!match) return ""
  return (match[1] || match[2] || match[3] || "").toLowerCase()
}

export function fallbackThinkingLevel(sentLevel, bodyText) {
  const sent = String(sentLevel ?? "").toLowerCase()
  if (sent !== "minimal" && sent !== "xhigh") return ""
  const refused = parseRefusedThinkingLevel(bodyText)
  if (refused && refused !== sent) return ""
  const text = String(bodyText ?? "").toLowerCase()
  const mentionsThinkingLevel = Boolean(refused) || text.includes("thinking_level") || text.includes("thinking level")
  if (!mentionsThinkingLevel) return ""
  if (sent === "minimal") return "low"
  if (sent === "xhigh") return "high"
  return ""
}

const JSON_OBJECT_HINT = "A JSON object, written as JSON text."
const JSON_VALUE_HINT = "A JSON value, written as JSON text. Include the quotes of a JSON string."

function hasMagpieHint(description, hint) {
  return description === hint || description.endsWith(` (${hint})`)
}

function decodeMagpieArguments(value, schema) {
  if (typeof value === "string" && schema?.type === "string" && typeof schema.description === "string") {
    const anyValue = hasMagpieHint(schema.description, JSON_VALUE_HINT)
    if (!anyValue && !hasMagpieHint(schema.description, JSON_OBJECT_HINT)) return value
    try {
      const parsed = JSON.parse(value.trim())
      return anyValue || isRecord(parsed) ? parsed : value
    } catch {
      return value
    }
  }
  if (Array.isArray(value) && schema?.items) {
    return value.map((item) => decodeMagpieArguments(item, schema.items))
  }
  if (isRecord(value) && schema?.properties) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key, decodeMagpieArguments(item, schema.properties[key]),
    ]))
  }
  return value
}

function deepEqualJson(left, right) {
  if (left === right) return true
  if (left === null || right === null || typeof left !== typeof right) return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let idx = 0; idx < left.length; idx += 1) {
      if (!deepEqualJson(left[idx], right[idx])) return false
    }
    return true
  }
  if (typeof left === "object") {
    if (Array.isArray(right)) return false
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false
      if (!deepEqualJson(left[key], right[key])) return false
    }
    return true
  }
  return false
}

function parseJsonObject(value) {
  if (isRecord(value)) return value
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return {}
    try {
      const parsed = JSON.parse(trimmed)
      if (isRecord(parsed)) return parsed
      throw new Error("Tool call arguments must be a JSON object")
    } catch (error) {
      throw new Error(`Invalid tool call JSON arguments: ${error?.message ?? error}`)
    }
  }
  if (value === undefined || value === null) return {}
  throw new Error("Tool call arguments must be a JSON object")
}

function summarizeSteps(steps, tools) {
  let visibleText = ""
  const calls = []
  for (const step of steps) {
    if (!isRecord(step)) continue
    if (step.type === "model_output" && Array.isArray(step.content)) {
      for (const item of step.content) {
        if (item?.type === "text" && typeof item.text === "string") {
          visibleText += item.text
        }
      }
    } else if (step.type === "function_call") {
      const args = isRecord(step.arguments) ? step.arguments : {}
      const schema = tools.find((tool) => tool.name === step.name)?.parameters
      calls.push({
        id: String(step.id ?? ""),
        name: String(step.name ?? ""),
        args,
        decodedArgs: decodeMagpieArguments(args, schema),
      })
    }
  }
  return { visibleText, calls }
}

function turnMatches(record, visibleText, calls) {
  if (!record || record.visibleText !== visibleText || record.calls.length !== calls.length) {
    return false
  }
  for (let idx = 0; idx < record.calls.length; idx += 1) {
    const expected = record.calls[idx]
    const actual = calls[idx]
    if (expected.id !== actual.id || expected.name !== actual.name) return false
    if (!deepEqualJson(expected.args, actual.args) && !deepEqualJson(expected.decodedArgs, actual.args)) return false
  }
  return true
}

function putBounded(map, key, value, maxSize) {
  if (!key) return
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value
    map.delete(oldestKey)
  }
}

export function createTurnMemory({ maxTurns = 512, maxThoughts = 1024 } = {}) {
  const thoughtByItemId = new Map()
  const turnByCallId = new Map()
  const turnByMessageId = new Map()
  const turnBySessionText = new Map()

  function rememberThought(itemId, step, model) {
    if (!itemId || !isRecord(step) || !step.signature) return
    putBounded(thoughtByItemId, itemId, { step, model }, maxThoughts)
  }

  function lookupThought(itemId, model) {
    if (!itemId) return null
    const entry = thoughtByItemId.get(itemId)
    if (!entry || entry.model !== model) return null
    return entry.step
  }

  function rememberTurn({ steps, model, sessionKey = "", messageIds = [], tools = [] }) {
    if (!Array.isArray(steps) || steps.length === 0) return
    const hasThought = steps.some((step) => step?.type === "thought" && typeof step.signature === "string" && step.signature)
    if (!hasThought) return
    const summary = summarizeSteps(steps, tools)
    const record = {
      model,
      steps: steps.map((step) => structuredClone(step)),
      visibleText: summary.visibleText,
      calls: summary.calls,
    }
    for (const call of summary.calls) {
      if (call.id) putBounded(turnByCallId, call.id, record, maxTurns)
    }
    for (const messageId of messageIds) {
      if (messageId) putBounded(turnByMessageId, messageId, record, maxTurns)
    }
    if (summary.visibleText) {
      const scopeKey = `${sessionKey || "*"}\0${summary.visibleText}`
      putBounded(turnBySessionText, scopeKey, record, maxTurns)
      if (sessionKey) {
        putBounded(turnBySessionText, `*\0${summary.visibleText}`, record, maxTurns)
      }
    }
  }

  function lookupTurn({ callIds = [], messageIds = [], visibleText = "", calls = [], sessionKey = "", model = "" }) {
    const candidates = []
    for (const callId of callIds) {
      const found = turnByCallId.get(callId)
      if (found && !candidates.includes(found)) candidates.push(found)
    }
    for (const messageId of messageIds) {
      const found = turnByMessageId.get(messageId)
      if (found && !candidates.includes(found)) candidates.push(found)
    }
    if (visibleText) {
      const scoped = turnBySessionText.get(`${sessionKey || "*"}\0${visibleText}`)
      if (scoped && !candidates.includes(scoped)) candidates.push(scoped)
      if (sessionKey) {
        const wildcard = turnBySessionText.get(`*\0${visibleText}`)
        if (wildcard && !candidates.includes(wildcard)) candidates.push(wildcard)
      }
    }
    for (const candidate of candidates) {
      if (candidate.model === model && turnMatches(candidate, visibleText, calls)) {
        return candidate.steps.map((step) => structuredClone(step))
      }
    }
    return null
  }

  return {
    rememberThought,
    lookupThought,
    rememberTurn,
    lookupTurn,
    size: () => ({
      thoughts: thoughtByItemId.size,
      calls: turnByCallId.size,
      messages: turnByMessageId.size,
      texts: turnBySessionText.size,
    }),
  }
}

function mediaTypeKind(mimeType) {
  const mime = String(mimeType ?? "").toLowerCase()
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("video/")) return "video"
  return "document"
}

function parseDataUrl(urlValue, fallbackKind = "image") {
  const trimmed = String(urlValue ?? "").trim()
  if (!trimmed) return null
  if (trimmed.startsWith("data:")) {
    const commaIndex = trimmed.indexOf(",")
    if (commaIndex < 0) return null
    const meta = trimmed.slice(5, commaIndex)
    const payload = trimmed.slice(commaIndex + 1)
    const parts = meta.split(";").map((part) => part.trim()).filter(Boolean)
    const isBase64 = parts.some((part) => part.toLowerCase() === "base64")
    const mimeType = parts.find((part) => part.includes("/")) || (fallbackKind === "image" ? "image/png" : "application/octet-stream")
    const data = isBase64 ? payload : Buffer.from(decodeURIComponent(payload), "utf8").toString("base64")
    return {
      type: mediaTypeKind(mimeType),
      mime_type: mimeType,
      data,
    }
  }
  return {
    type: fallbackKind,
    uri: trimmed,
  }
}

function appendSystemText(list, content) {
  if (typeof content === "string") {
    if (content) list.push(content)
    return
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === "string" && part) {
        list.push(part)
      } else if (isRecord(part) && typeof part.text === "string" && part.text) {
        list.push(part.text)
      }
    }
  }
}

function toUserContentParts(content) {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : []
  }
  if (!Array.isArray(content)) return []
  const parts = []
  for (const item of content) {
    if (typeof item === "string") {
      if (item) parts.push({ type: "text", text: item })
      continue
    }
    if (!isRecord(item)) continue
    const itemType = String(item.type ?? "")
    if (itemType === "text" || itemType === "input_text" || itemType === "output_text") {
      if (typeof item.text === "string" && item.text) {
        parts.push({ type: "text", text: item.text })
      }
      continue
    }
    if (itemType === "image_url" || itemType === "input_image") {
      const urlValue = typeof item.image_url === "string" ? item.image_url : item.image_url?.url
      const media = parseDataUrl(urlValue, "image")
      if (media) parts.push(media)
      continue
    }
    if (itemType === "input_audio" && isRecord(item.input_audio) && item.input_audio.data) {
      const format = String(item.input_audio.format || "wav").toLowerCase()
      parts.push({
        type: "audio",
        mime_type: format.includes("/") ? format : `audio/${format}`,
        data: String(item.input_audio.data),
      })
      continue
    }
    if (itemType === "input_file" || itemType === "file") {
      const fileObj = itemType === "file" && isRecord(item.file) ? item.file : item
      if (typeof fileObj.file_data === "string" && fileObj.file_data) {
        if (fileObj.file_data.startsWith("data:")) {
          const media = parseDataUrl(fileObj.file_data, "document")
          if (media) parts.push(media)
        } else {
          const mimeType = String(fileObj.mime_type || "application/pdf")
          parts.push({ type: mediaTypeKind(mimeType), mime_type: mimeType, data: fileObj.file_data })
        }
      } else if (typeof fileObj.file_url === "string" && fileObj.file_url) {
        parts.push({ type: "document", uri: fileObj.file_url })
      }
      continue
    }
    if ((itemType === "image" || itemType === "document") && isRecord(item.source)) {
      if (item.source.type === "base64" && item.source.data) {
        const mimeType = String(item.source.media_type || (itemType === "image" ? "image/png" : "application/pdf"))
        parts.push({ type: mediaTypeKind(mimeType), mime_type: mimeType, data: String(item.source.data) })
      } else if (item.source.type === "url" && item.source.url) {
        parts.push({ type: itemType === "image" ? "image" : "document", uri: String(item.source.url) })
      }
    }
  }
  return parts
}

function toToolResultPayload(rawOutput) {
  if (typeof rawOutput === "string") return rawOutput
  if (Array.isArray(rawOutput)) {
    const parts = toUserContentParts(rawOutput)
    const hasNonText = parts.some((part) => part.type !== "text")
    if (hasNonText) return parts
    return parts.map((part) => part.text).join("")
  }
  if (rawOutput === undefined || rawOutput === null) return ""
  return JSON.stringify(rawOutput)
}

function normalizeResponseFormat(rawFormat) {
  if (!isRecord(rawFormat)) return undefined
  const formatType = String(rawFormat.type ?? "")
  if (formatType === "json_object") {
    return { type: "text", mime_type: "application/json" }
  }
  if (formatType === "json_schema") {
    const schema = rawFormat.json_schema?.schema ?? rawFormat.schema
    return {
      type: "text",
      mime_type: "application/json",
      ...(isRecord(schema) ? { schema } : {}),
    }
  }
  return undefined
}

function applyGenerationThinking(genConfig, { modelId, effort, thinkOff, thinking }) {
  if (thinkOff) {
    const mapped = interactionsThinkingLevel(modelId, "minimal")
    if (mapped) genConfig.thinking_level = mapped
    return
  }
  const normalizedEffort = String(effort ?? "").trim().toLowerCase()
  if (normalizedEffort === "none") {
    const mapped = interactionsThinkingLevel(modelId, "minimal")
    if (mapped) genConfig.thinking_level = mapped
    return
  }
  if (normalizedEffort) {
    const mapped = interactionsThinkingLevel(modelId, normalizedEffort)
    if (mapped) {
      genConfig.thinking_level = mapped
      genConfig.thinking_summaries = "auto"
    }
    return
  }
  if (thinking) {
    genConfig.thinking_summaries = "auto"
  }
}

function buildInteractionsFromResponses(body, ctx) {
  const systemParts = []
  if (typeof body.instructions === "string" && body.instructions) {
    systemParts.push(body.instructions)
  }

  const items = typeof body.input === "string" ? [{ role: "user", content: body.input }] : Array.isArray(body.input) ? body.input : []
  const callNames = new Map()
  for (const item of items) {
    if (isRecord(item) && item.type === "function_call") {
      const callId = String(item.call_id || item.id || "")
      const name = String(item.name || "")
      if (callId && name) callNames.set(callId, name)
    }
  }

  const steps = []
  const isAssistantItem = (item) =>
    isRecord(item) &&
    (item.type === "reasoning" ||
      item.type === "function_call" ||
      item.role === "assistant" ||
      (item.type === "message" && item.role === "assistant"))

  let index = 0
  while (index < items.length) {
    const item = items[index]
    if (!isRecord(item)) {
      index += 1
      continue
    }
    if (item.role === "system" || item.role === "developer") {
      appendSystemText(systemParts, item.content)
      index += 1
      continue
    }
    if (item.role === "user" || (item.type === "message" && item.role === "user")) {
      const parts = toUserContentParts(item.content)
      if (parts.length > 0) {
        steps.push({ type: "user_input", content: parts })
      }
      index += 1
      continue
    }
    if (item.type === "function_call_output") {
      const callId = String(item.call_id ?? "").trim()
      if (!callId) throw new Error("interactions: function_call_output is missing required call_id")
      const name = callNames.get(callId)
      steps.push({
        type: "function_result",
        call_id: callId,
        ...(name ? { name } : {}),
        result: toToolResultPayload(item.output),
      })
      index += 1
      continue
    }
    if (isAssistantItem(item)) {
      const run = []
      while (index < items.length && isAssistantItem(items[index])) {
        run.push(items[index])
        index += 1
      }
      const callIds = []
      const messageIds = []
      const calls = []
      let visibleText = ""
      for (const runItem of run) {
        if (runItem.type === "function_call") {
          const callId = String(runItem.call_id || runItem.id || "").trim()
          if (!callId) throw new Error(`interactions: function_call ${runItem.name ?? ""} is missing required call_id`)
          const args = parseJsonObject(runItem.arguments)
          callIds.push(callId)
          calls.push({ id: callId, name: String(runItem.name ?? ""), args })
        } else if (runItem.role === "assistant" || (runItem.type === "message" && runItem.role === "assistant")) {
          if (typeof runItem.id === "string" && runItem.id) messageIds.push(runItem.id)
          const parts = toUserContentParts(runItem.content)
          for (const part of parts) {
            if (part.type === "text") visibleText += part.text
          }
        }
      }
      const cachedTurn = ctx.memory?.lookupTurn({
        callIds,
        messageIds,
        visibleText,
        calls,
        sessionKey: ctx.sessionKey,
        model: ctx.upstreamModel,
      })
      if (cachedTurn) {
        steps.push(...cachedTurn)
        continue
      }
      for (const runItem of run) {
        if (runItem.type === "reasoning") {
          if (calls.length > 0) continue
          const cachedThought = ctx.memory?.lookupThought(runItem.id, ctx.upstreamModel)
          if (cachedThought) steps.push(structuredClone(cachedThought))
          continue
        }
        if (runItem.type === "function_call") {
          const callId = String(runItem.call_id || runItem.id || "").trim()
          steps.push({
            type: "function_call",
            id: callId,
            name: String(runItem.name ?? ""),
            arguments: parseJsonObject(runItem.arguments),
          })
          continue
        }
        const parts = toUserContentParts(runItem.content)
        if (parts.length > 0) {
          steps.push({ type: "model_output", content: parts })
        }
      }
      continue
    }
    index += 1
  }

  const tools = []
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (!isRecord(tool) || tool.type !== "function") continue
      const spec = isRecord(tool.function) ? tool.function : tool
      if (typeof spec.name !== "string" || !spec.name) continue
      tools.push({
        type: "function",
        name: spec.name,
        ...(typeof spec.description === "string" && spec.description ? { description: spec.description } : {}),
        ...(isRecord(spec.parameters) ? { parameters: spec.parameters } : {}),
      })
    }
  }

  const genConfig = {}
  if (Number.isInteger(body.max_output_tokens) && body.max_output_tokens > 0) {
    genConfig.max_output_tokens = body.max_output_tokens
  }
  if (typeof body.temperature === "number") genConfig.temperature = body.temperature
  if (typeof body.top_p === "number") genConfig.top_p = body.top_p
  if (tools.length > 0 && body.tool_choice !== undefined) {
    if (body.tool_choice === "auto" || body.tool_choice === "none") {
      genConfig.tool_choice = body.tool_choice
    } else if (body.tool_choice === "required") {
      genConfig.tool_choice = "any"
    } else if (isRecord(body.tool_choice) && body.tool_choice.type === "function" && typeof body.tool_choice.name === "string") {
      genConfig.tool_choice = { allowed_tools: { mode: "any", tools: [body.tool_choice.name] } }
    }
  }

  const effort = body.reasoning?.effort ?? ctx.headerEffort ?? ""
  applyGenerationThinking(genConfig, {
    modelId: ctx.logicalModel || ctx.upstreamModel,
    effort,
    thinkOff: false,
    thinking: Boolean(body.reasoning),
  })

  const responseFormat = normalizeResponseFormat(body.text?.format)
  return {
    model: ctx.upstreamModel,
    input: steps,
    store: false,
    ...(body.stream ? { stream: true } : {}),
    ...(systemParts.length > 0 ? { system_instruction: systemParts.join("\n\n") } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(Object.keys(genConfig).length > 0 ? { generation_config: genConfig } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
  }
}

function buildInteractionsFromChat(body, ctx) {
  const systemParts = []
  const messages = Array.isArray(body.messages) ? body.messages : []
  const callNames = new Map()
  for (const msg of messages) {
    if (isRecord(msg) && Array.isArray(msg.tool_calls)) {
      for (const toolCall of msg.tool_calls) {
        if (toolCall?.id && toolCall?.function?.name) {
          callNames.set(String(toolCall.id), String(toolCall.function.name))
        }
      }
    }
  }

  const steps = []
  for (const msg of messages) {
    if (!isRecord(msg)) continue
    if (msg.role === "system" || msg.role === "developer") {
      appendSystemText(systemParts, msg.content)
      continue
    }
    if (msg.role === "user") {
      const parts = toUserContentParts(msg.content)
      if (parts.length > 0) steps.push({ type: "user_input", content: parts })
      continue
    }
    if (msg.role === "assistant") {
      const parts = toUserContentParts(msg.content)
      let visibleText = ""
      for (const part of parts) {
        if (part.type === "text") visibleText += part.text
      }
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      const callIds = []
      const calls = []
      for (const toolCall of toolCalls) {
        const callId = String(toolCall?.id ?? "").trim()
        const fnName = String(toolCall?.function?.name ?? "")
        if (!callId) throw new Error(`interactions: tool call ${fnName} is missing required id`)
        const args = parseJsonObject(toolCall?.function?.arguments)
        callIds.push(callId)
        calls.push({ id: callId, name: fnName, args })
      }
      const cachedTurn = ctx.memory?.lookupTurn({
        callIds,
        visibleText,
        calls,
        sessionKey: ctx.sessionKey,
        model: ctx.upstreamModel,
      })
      if (cachedTurn) {
        steps.push(...cachedTurn)
        continue
      }
      if (parts.length > 0) {
        steps.push({ type: "model_output", content: parts })
      }
      for (const call of calls) {
        steps.push({
          type: "function_call",
          id: call.id,
          name: call.name,
          arguments: call.args,
        })
      }
      continue
    }
    if (msg.role === "tool") {
      const callId = String(msg.tool_call_id ?? "").trim()
      if (!callId) throw new Error("interactions: tool message is missing required tool_call_id")
      const name = (typeof msg.name === "string" && msg.name) || callNames.get(callId)
      steps.push({
        type: "function_result",
        call_id: callId,
        ...(name ? { name } : {}),
        result: toToolResultPayload(msg.content),
      })
    }
  }

  const tools = []
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (!isRecord(tool) || tool.type !== "function" || !isRecord(tool.function)) continue
      if (typeof tool.function.name !== "string" || !tool.function.name) continue
      tools.push({
        type: "function",
        name: tool.function.name,
        ...(typeof tool.function.description === "string" && tool.function.description ? { description: tool.function.description } : {}),
        ...(isRecord(tool.function.parameters) ? { parameters: tool.function.parameters } : {}),
      })
    }
  }

  const genConfig = {}
  const maxTokens = body.max_completion_tokens ?? body.max_tokens
  if (Number.isInteger(maxTokens) && maxTokens > 0) genConfig.max_output_tokens = maxTokens
  if (typeof body.temperature === "number") genConfig.temperature = body.temperature
  if (typeof body.top_p === "number") genConfig.top_p = body.top_p
  if (typeof body.stop === "string" && body.stop) {
    genConfig.stop_sequences = [body.stop]
  } else if (Array.isArray(body.stop)) {
    const stops = body.stop.filter((entry) => typeof entry === "string" && entry)
    if (stops.length > 0) genConfig.stop_sequences = stops
  }
  if (tools.length > 0 && body.tool_choice !== undefined) {
    if (body.tool_choice === "auto" || body.tool_choice === "none") {
      genConfig.tool_choice = body.tool_choice
    } else if (body.tool_choice === "required") {
      genConfig.tool_choice = "any"
    } else if (isRecord(body.tool_choice) && body.tool_choice.type === "function" && typeof body.tool_choice.function?.name === "string") {
      genConfig.tool_choice = { allowed_tools: { mode: "any", tools: [body.tool_choice.function.name] } }
    }
  }

  const effort =
    body.reasoning_effort ??
    body.reasoning?.effort ??
    body.extra_body?.google?.thinking_config?.thinking_level ??
    ctx.headerEffort ??
    ""
  const thinkOff = body.reasoning?.enabled === false
  applyGenerationThinking(genConfig, {
    modelId: ctx.logicalModel || ctx.upstreamModel,
    effort,
    thinkOff,
    thinking: body.reasoning?.enabled === true,
  })

  const responseFormat = normalizeResponseFormat(body.response_format)
  return {
    model: ctx.upstreamModel,
    input: steps,
    store: false,
    ...(body.stream ? { stream: true } : {}),
    ...(systemParts.length > 0 ? { system_instruction: systemParts.join("\n\n") } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(Object.keys(genConfig).length > 0 ? { generation_config: genConfig } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
  }
}

function buildInteractionsFromAnthropic(body, ctx) {
  const systemParts = []
  appendSystemText(systemParts, body.system)

  const messages = Array.isArray(body.messages) ? body.messages : []
  const callNames = new Map()
  for (const msg of messages) {
    if (isRecord(msg) && msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type === "tool_use" && block.id && block.name) {
          callNames.set(String(block.id), String(block.name))
        }
      }
    }
  }

  const steps = []
  for (const msg of messages) {
    if (!isRecord(msg)) continue
    if (msg.role === "user") {
      if (typeof msg.content === "string") {
        if (msg.content) steps.push({ type: "user_input", content: [{ type: "text", text: msg.content }] })
        continue
      }
      if (!Array.isArray(msg.content)) continue
      let userParts = []
      const flushUserParts = () => {
        if (userParts.length > 0) {
          steps.push({ type: "user_input", content: userParts })
          userParts = []
        }
      }
      for (const block of msg.content) {
        if (!isRecord(block)) continue
        if (block.type === "tool_result") {
          flushUserParts()
          const callId = String(block.tool_use_id ?? "").trim()
          if (!callId) throw new Error("interactions: Anthropic tool_result is missing required tool_use_id")
          const name = callNames.get(callId)
          steps.push({
            type: "function_result",
            call_id: callId,
            ...(name ? { name } : {}),
            result: toToolResultPayload(block.content),
            ...(block.is_error ? { is_error: true } : {}),
          })
          continue
        }
        const converted = toUserContentParts([block])
        userParts.push(...converted)
      }
      flushUserParts()
      continue
    }
    if (msg.role === "assistant") {
      const blocks = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : Array.isArray(msg.content) ? msg.content : []
      let visibleText = ""
      const callIds = []
      const calls = []
      const textParts = []
      for (const block of blocks) {
        if (!isRecord(block)) continue
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          visibleText += block.text
          textParts.push({ type: "text", text: block.text })
        } else if (block.type === "tool_use") {
          const callId = String(block.id ?? "").trim()
          const fnName = String(block.name ?? "")
          if (!callId) throw new Error(`interactions: Anthropic tool_use ${fnName} is missing required id`)
          const args = parseJsonObject(block.input)
          callIds.push(callId)
          calls.push({ id: callId, name: fnName, args })
        }
      }
      const cachedTurn = ctx.memory?.lookupTurn({
        callIds,
        visibleText,
        calls,
        sessionKey: ctx.sessionKey,
        model: ctx.upstreamModel,
      })
      if (cachedTurn) {
        steps.push(...cachedTurn)
        continue
      }
      if (textParts.length > 0) {
        steps.push({ type: "model_output", content: textParts })
      }
      for (const call of calls) {
        steps.push({
          type: "function_call",
          id: call.id,
          name: call.name,
          arguments: call.args,
        })
      }
    }
  }

  const tools = []
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (!isRecord(tool) || typeof tool.name !== "string" || !tool.name) continue
      if (!isRecord(tool.input_schema) && tool.type && tool.type !== "custom") continue
      tools.push({
        type: "function",
        name: tool.name,
        ...(typeof tool.description === "string" && tool.description ? { description: tool.description } : {}),
        ...(isRecord(tool.input_schema) ? { parameters: tool.input_schema } : {}),
      })
    }
  }

  const genConfig = {}
  if (Number.isInteger(body.max_tokens) && body.max_tokens > 0) genConfig.max_output_tokens = body.max_tokens
  if (typeof body.temperature === "number") genConfig.temperature = body.temperature
  if (typeof body.top_p === "number") genConfig.top_p = body.top_p
  if (Array.isArray(body.stop_sequences)) {
    const stops = body.stop_sequences.filter((entry) => typeof entry === "string" && entry)
    if (stops.length > 0) genConfig.stop_sequences = stops
  }
  if (tools.length > 0 && isRecord(body.tool_choice)) {
    const choiceType = String(body.tool_choice.type ?? "")
    if (choiceType === "auto" || choiceType === "none" || choiceType === "any") {
      genConfig.tool_choice = choiceType
    } else if (choiceType === "tool" && typeof body.tool_choice.name === "string" && body.tool_choice.name) {
      genConfig.tool_choice = { allowed_tools: { mode: "any", tools: [body.tool_choice.name] } }
    }
  }

  const thinkOff = body.thinking?.type === "disabled"
  let effort = body.output_config?.effort ?? ctx.headerEffort ?? ""
  if (!effort && !thinkOff && body.thinking?.type === "enabled") {
    const budget = Number(body.thinking.budget_tokens)
    if (Number.isFinite(budget) && budget > 0) {
      effort = budget <= 2048 ? "low" : budget <= 8192 ? "medium" : "high"
    }
  }
  applyGenerationThinking(genConfig, {
    modelId: ctx.logicalModel || ctx.upstreamModel,
    effort,
    thinkOff,
    thinking: !thinkOff && (body.thinking?.type === "enabled" || body.thinking?.type === "adaptive"),
  })

  return {
    model: ctx.upstreamModel,
    input: steps,
    store: false,
    ...(body.stream ? { stream: true } : {}),
    ...(systemParts.length > 0 ? { system_instruction: systemParts.join("\n\n") } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(Object.keys(genConfig).length > 0 ? { generation_config: genConfig } : {}),
  }
}

export function buildInteractionsRequest(protocol, body, ctx) {
  if (protocol === "responses") return buildInteractionsFromResponses(body, ctx)
  if (protocol === "chat") return buildInteractionsFromChat(body, ctx)
  if (protocol === "anthropic") return buildInteractionsFromAnthropic(body, ctx)
  throw new Error(`Unsupported protocol: ${protocol}`)
}

export function interactionsErrorStatus(code, message) {
  const normalized = String(code ?? "").trim().toLowerCase()
  switch (normalized) {
    case "invalid_argument":
    case "bad_request":
    case "invalid_request":
      return 400
    case "unauthenticated":
    case "unauthorized":
      return 401
    case "permission_denied":
    case "forbidden":
      return 403
    case "not_found":
      return 404
    case "resource_exhausted":
    case "rate_limit_exceeded":
    case "too_many_requests":
      return 429
    case "internal":
    case "internal_error":
    case "server_error":
      return 500
    case "unavailable":
    case "overloaded":
    case "service_unavailable":
      return 503
    case "deadline_exceeded":
    case "gateway_timeout":
    case "timeout":
      return 504
  }
  const lowerMsg = String(message ?? "").toLowerCase()
  if (lowerMsg.includes("rate limit") || lowerMsg.includes("quota")) return 429
  if (lowerMsg.includes("unauthorized") || lowerMsg.includes("invalid api key")) return 401
  if (lowerMsg.includes("forbidden")) return 403
  if (lowerMsg.includes("not found")) return 404
  if (lowerMsg.includes("timeout")) return 504
  return 502
}

export function parseInteractionsUsage(rawUsage, promptState) {
  if (!isRecord(rawUsage)) return null
  const totalInput = Number(rawUsage.total_input_tokens) || 0
  const totalCached = Number(rawUsage.total_cached_tokens) || 0
  const totalOutput = Number(rawUsage.total_output_tokens) || 0
  const totalThought = Number(rawUsage.total_thought_tokens) || 0
  const totalAll = Number(rawUsage.total_tokens) || 0
  if (totalInput === 0 && totalCached === 0 && totalOutput === 0 && totalThought === 0 && totalAll === 0) {
    return null
  }
  if (totalInput > 0) promptState.input = totalInput
  if (totalCached > 0) promptState.cached = totalCached
  const effectiveInput = promptState.input
  const effectiveCached = Math.min(promptState.cached, effectiveInput)
  return {
    totalInput: effectiveInput,
    uncachedInput: Math.max(effectiveInput - effectiveCached, 0),
    cachedInput: effectiveCached,
    outputTokens: totalOutput + totalThought,
    reasoningTokens: totalThought,
  }
}

export function mergeHopUsage(prevUsage, hopUsage) {
  if (!prevUsage && !hopUsage) return null
  if (!prevUsage) return { ...hopUsage }
  if (!hopUsage) return { ...prevUsage }
  const totalInput = hopUsage.totalInput > 0 ? hopUsage.totalInput : prevUsage.totalInput
  const cachedInput = hopUsage.totalInput > 0 ? hopUsage.cachedInput : prevUsage.cachedInput
  return {
    totalInput,
    uncachedInput: Math.max(totalInput - cachedInput, 0),
    cachedInput,
    outputTokens: prevUsage.outputTokens + hopUsage.outputTokens,
    reasoningTokens: prevUsage.reasoningTokens + hopUsage.reasoningTokens,
  }
}

export function wholeInteractionToEvents(interaction) {
  if (!isRecord(interaction)) return []
  const events = [
    {
      event_type: "interaction.created",
      interaction: {
        id: interaction.id ?? "",
        model: interaction.model ?? "",
        object: interaction.object ?? "interaction",
        status: "in_progress",
      },
    },
  ]
  const rawSteps = Array.isArray(interaction.steps) ? interaction.steps : []
  rawSteps.forEach((step, stepIndex) => {
    if (!isRecord(step)) return
    if (step.type === "thought") {
      events.push({ event_type: "step.start", index: stepIndex, step: { type: "thought" } })
      if (Array.isArray(step.summary)) {
        for (const summaryItem of step.summary) {
          if (typeof summaryItem?.text === "string" && summaryItem.text) {
            events.push({
              event_type: "step.delta",
              index: stepIndex,
              delta: { type: "thought_summary", content: { type: "text", text: summaryItem.text } },
            })
          }
        }
      }
      if (typeof step.signature === "string" && step.signature) {
        events.push({
          event_type: "step.delta",
          index: stepIndex,
          delta: { type: "thought_signature", signature: step.signature },
        })
      }
      events.push({ event_type: "step.stop", index: stepIndex })
      return
    }
    if (step.type === "model_output") {
      events.push({
        event_type: "step.start",
        index: stepIndex,
        step: {
          type: "model_output",
          ...(isRecord(step.error) ? { error: step.error } : {}),
        },
      })
      if (Array.isArray(step.content)) {
        for (const contentItem of step.content) {
          if (contentItem?.type === "text" && contentItem.text) {
            events.push({
              event_type: "step.delta",
              index: stepIndex,
              delta: { type: "text", text: contentItem.text },
            })
          } else if (contentItem?.type === "image" && contentItem.data) {
            events.push({
              event_type: "step.delta",
              index: stepIndex,
              delta: { type: "image", mime_type: contentItem.mime_type || "image/png", data: contentItem.data },
            })
          }
        }
      }
      events.push({ event_type: "step.stop", index: stepIndex })
      return
    }
    if (step.type === "function_call") {
      events.push({
        event_type: "step.start",
        index: stepIndex,
        step: {
          type: "function_call",
          id: step.id ?? "",
          name: step.name ?? "",
          arguments: {},
        },
      })
      if (isRecord(step.arguments) && Object.keys(step.arguments).length > 0) {
        events.push({
          event_type: "step.delta",
          index: stepIndex,
          delta: { type: "arguments_delta", arguments: JSON.stringify(step.arguments) },
        })
      }
      events.push({ event_type: "step.stop", index: stepIndex })
    }
  })
  events.push({
    event_type: "interaction.completed",
    interaction: {
      id: interaction.id ?? "",
      model: interaction.model ?? "",
      status: interaction.status ?? "completed",
      usage: interaction.usage,
      continuation_token: interaction.continuation_token,
      errors: interaction.errors,
      service_tier: interaction.service_tier,
    },
  })
  return events
}

export function createInteractionsHopDecoder({ onEvent, turnSteps }) {
  const steps = new Map()
  const pendingTools = []
  let hopSteps = []
  const promptState = { input: 0, cached: 0 }
  const outcome = {
    status: "",
    continuationToken: "",
    stop: "",
    usage: null,
    ended: false,
    emittedTool: false,
    errorEvent: null,
  }

  function getStep(stepIndex) {
    let state = steps.get(stepIndex)
    if (!state) {
      state = {
        kind: "",
        hopSlot: -1,
        stopped: false,
        id: "",
        name: "",
        startArgs: "",
        argsBuf: "",
        hasArgs: false,
        summary: "",
        signature: "",
        contents: [],
        textBuf: "",
      }
      steps.set(stepIndex, state)
    }
    return state
  }

  function setHopStep(slot, rawStep) {
    if (!turnSteps || !rawStep) return
    if (slot >= 0 && slot < hopSteps.length) {
      hopSteps[slot] = rawStep
    } else {
      hopSteps.push(rawStep)
    }
  }

  function commitHopSteps() {
    if (!turnSteps || hopSteps.length === 0) return
    for (const rawStep of hopSteps) {
      if (rawStep) turnSteps.push(rawStep)
    }
    hopSteps = []
  }

  function flushModelText(state) {
    if (state.textBuf) {
      state.contents.push({ type: "text", text: state.textBuf })
      state.textBuf = ""
    }
  }

  function flushTools(force) {
    while (pendingTools.length > 0) {
      const state = pendingTools[0]
      if (!state.stopped && !force) break
      pendingTools.shift()
      const argsText = state.hasArgs ? state.argsBuf : state.startArgs || "{}"
      let parsedArgs = {}
      try {
        const parsed = JSON.parse(argsText)
        if (isRecord(parsed)) parsedArgs = parsed
      } catch {
        parsedArgs = {}
      }
      onEvent({ kind: "tool_call", id: state.id, name: state.name, argumentsText: argsText, argumentsObj: parsedArgs })
      if (turnSteps && state.id && state.name) {
        setHopStep(state.hopSlot, {
          type: "function_call",
          id: state.id,
          name: state.name,
          arguments: parsedArgs,
        })
      }
    }
  }

  function pushEvent(eventObj) {
    if (!isRecord(eventObj)) return
    const eventType = String(eventObj.event_type ?? "")
    if (eventType === "interaction.created") {
      onEvent({
        kind: "start",
        id: String(eventObj.interaction?.id ?? ""),
        model: String(eventObj.interaction?.model ?? ""),
      })
      return
    }
    if (eventType === "step.start") {
      const stepPayload = eventObj.step
      if (!isRecord(stepPayload)) return
      const state = getStep(eventObj.index ?? 0)
      state.kind = String(stepPayload.type ?? "")
      if (state.hopSlot < 0 && turnSteps) {
        state.hopSlot = hopSteps.length
        hopSteps.push(null)
      }
      if (state.kind === "thought") {
        onEvent({ kind: "thought_start" })
        if (typeof stepPayload.signature === "string" && stepPayload.signature) {
          state.signature = stepPayload.signature
        }
        if (Array.isArray(stepPayload.summary)) {
          for (const item of stepPayload.summary) {
            if (typeof item?.text === "string" && item.text) {
              state.summary += item.text
              onEvent({ kind: "thought_delta", text: item.text })
            }
          }
        }
        return
      }
      if (state.kind === "model_output") {
        if (isRecord(stepPayload.error)) {
          const code = String(stepPayload.error.code ?? "")
          const message = String(stepPayload.error.message || code || "model output error")
          outcome.errorEvent = { code, message, status: interactionsErrorStatus(code, message) }
          onEvent({ kind: "error", ...outcome.errorEvent })
          return
        }
        onEvent({ kind: "text_start" })
        if (Array.isArray(stepPayload.content)) {
          for (const contentItem of stepPayload.content) {
            if (contentItem?.type === "text" && contentItem.text) {
              state.textBuf += contentItem.text
              onEvent({ kind: "text_delta", text: contentItem.text })
            } else if (contentItem?.type === "image" && contentItem.data) {
              flushModelText(state)
              state.contents.push({
                type: "image",
                mime_type: contentItem.mime_type || "image/png",
                data: contentItem.data,
              })
            }
          }
        }
        return
      }
      if (state.kind === "function_call") {
        const callId = String(stepPayload.id ?? "").trim()
        const callName = String(stepPayload.name ?? "").trim()
        if (!callId || !callName) {
          outcome.errorEvent = {
            code: "invalid_function_call",
            message: "interactions: function_call step missing required id or name",
            status: 502,
          }
          onEvent({ kind: "error", ...outcome.errorEvent })
          return
        }
        state.id = callId
        state.name = callName
        if (isRecord(stepPayload.arguments) && Object.keys(stepPayload.arguments).length > 0) {
          state.startArgs = JSON.stringify(stepPayload.arguments)
        }
        outcome.emittedTool = true
        pendingTools.push(state)
      }
      return
    }
    if (eventType === "step.delta") {
      const delta = eventObj.delta
      if (!isRecord(delta)) return
      const state = getStep(eventObj.index ?? 0)
      if (delta.type === "text" && typeof delta.text === "string" && delta.text) {
        state.textBuf += delta.text
        onEvent({ kind: "text_delta", text: delta.text })
      } else if (delta.type === "image" && delta.data) {
        flushModelText(state)
        state.contents.push({
          type: "image",
          mime_type: delta.mime_type || "image/png",
          data: delta.data,
        })
      } else if (delta.type === "thought_summary") {
        const text =
          (isRecord(delta.content) && typeof delta.content.text === "string" && delta.content.text) ||
          (typeof delta.text === "string" ? delta.text : "")
        if (text) {
          state.summary += text
          onEvent({ kind: "thought_delta", text })
        }
      } else if (delta.type === "thought_signature" && typeof delta.signature === "string" && delta.signature) {
        state.signature += delta.signature
      } else if (delta.type === "arguments_delta" && typeof delta.arguments === "string" && delta.arguments) {
        state.hasArgs = true
        state.argsBuf += delta.arguments
      }
      return
    }
    if (eventType === "step.stop") {
      const state = steps.get(eventObj.index ?? 0)
      if (state) {
        if (state.kind === "function_call") {
          state.stopped = true
          flushTools(false)
        } else if (state.kind === "thought") {
          const nativeThought = state.signature
            ? {
                type: "thought",
                signature: state.signature,
                ...(state.summary ? { summary: [{ type: "text", text: state.summary }] } : {}),
              }
            : null
          if (nativeThought) setHopStep(state.hopSlot, nativeThought)
          onEvent({ kind: "thought_stop", summary: state.summary, nativeStep: nativeThought })
        } else if (state.kind === "model_output") {
          flushModelText(state)
          if (state.contents.length > 0) {
            setHopStep(state.hopSlot, { type: "model_output", content: state.contents })
          }
          onEvent({ kind: "text_stop" })
        }
        steps.delete(eventObj.index ?? 0)
      }
      const parsedUsage = parseInteractionsUsage(eventObj.usage, promptState)
      if (parsedUsage) outcome.usage = parsedUsage
      return
    }
    if (eventType === "interaction.completed") {
      outcome.ended = true
      const interaction = eventObj.interaction
      if (!isRecord(interaction)) return
      outcome.status = String(interaction.status ?? "completed")
      outcome.continuationToken = String(interaction.continuation_token ?? "")
      const parsedUsage = parseInteractionsUsage(interaction.usage, promptState)
      if (parsedUsage) outcome.usage = parsedUsage
      if (outcome.status === "failed") {
        let code = ""
        const parts = []
        if (Array.isArray(interaction.errors)) {
          for (const errEntry of interaction.errors) {
            if (!code && errEntry?.code) code = String(errEntry.code)
            if (errEntry?.message) parts.push(String(errEntry.message))
            else if (errEntry?.code) parts.push(String(errEntry.code))
          }
        }
        const message = parts.join("; ") || "interaction failed"
        outcome.errorEvent = { code, message, status: interactionsErrorStatus(code, message) }
        onEvent({ kind: "error", ...outcome.errorEvent })
        return
      }
      if (outcome.status === "cancelled") {
        outcome.errorEvent = { code: "cancelled", message: "interaction cancelled", status: 502 }
        onEvent({ kind: "error", ...outcome.errorEvent })
        return
      }
      if (outcome.status === "requires_continuation") {
        flushTools(true)
        commitHopSteps()
        return
      }
      flushTools(true)
      commitHopSteps()
      if (outcome.status === "requires_action") outcome.stop = "tool"
      else if (outcome.status === "incomplete" || outcome.status === "budget_exceeded") outcome.stop = "length"
      else outcome.stop = outcome.emittedTool ? "tool" : "stop"
      return
    }
    if (eventType === "error") {
      outcome.ended = true
      const code = String(eventObj.error?.code ?? "")
      const message = String(eventObj.error?.message || code || "upstream error")
      outcome.errorEvent = { code, message, status: interactionsErrorStatus(code, message) }
      onEvent({ kind: "error", ...outcome.errorEvent })
    }
  }

  return { pushEvent, outcome }
}

async function readSseEvents(bodyStream, onEventJson, signal) {
  const reader = bodyStream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let dataLines = []
  let shouldStop = false

  const flushFrame = () => {
    if (dataLines.length === 0) return
    const rawData = dataLines.join("\n").trim()
    dataLines = []
    if (!rawData || rawData === "[DONE]" || rawData === "done") return
    let parsed
    try {
      parsed = JSON.parse(rawData)
    } catch {
      return
    }
    if (onEventJson(parsed) === true) {
      shouldStop = true
    }
  }

  try {
    while (!shouldStop) {
      if (signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newlineIndex
      while (!shouldStop && (newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "")
        buffer = buffer.slice(newlineIndex + 1)
        if (line === "") {
          flushFrame()
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""))
        }
      }
    }
    if (!shouldStop) {
      buffer += decoder.decode()
      if (buffer) {
        const line = buffer.replace(/\r$/, "")
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""))
        }
      }
      flushFrame()
    } else {
      await reader.cancel().catch(() => {})
    }
  } finally {
    reader.releaseLock()
  }
}

function formatResponsesUsage(usage) {
  const totalInput = usage?.totalInput ?? 0
  const cachedInput = usage?.cachedInput ?? 0
  const outputTokens = usage?.outputTokens ?? 0
  const reasoningTokens = usage?.reasoningTokens ?? 0
  return {
    input_tokens: totalInput,
    input_tokens_details: { cached_tokens: cachedInput },
    output_tokens: outputTokens,
    output_tokens_details: { reasoning_tokens: reasoningTokens },
    total_tokens: totalInput + outputTokens,
  }
}

function formatChatUsage(usage) {
  const totalInput = usage?.totalInput ?? 0
  const cachedInput = usage?.cachedInput ?? 0
  const outputTokens = usage?.outputTokens ?? 0
  const reasoningTokens = usage?.reasoningTokens ?? 0
  return {
    prompt_tokens: totalInput,
    completion_tokens: outputTokens,
    total_tokens: totalInput + outputTokens,
    prompt_tokens_details: { cached_tokens: cachedInput },
    completion_tokens_details: { reasoning_tokens: reasoningTokens },
  }
}

function formatAnthropicUsage(usage) {
  const uncachedInput = usage?.uncachedInput ?? 0
  const cachedInput = usage?.cachedInput ?? 0
  const outputTokens = usage?.outputTokens ?? 0
  const reasoningTokens = usage?.reasoningTokens ?? 0
  return {
    input_tokens: uncachedInput,
    ...(cachedInput > 0 ? { cache_read_input_tokens: cachedInput } : {}),
    output_tokens: outputTokens,
    ...(reasoningTokens > 0 ? { output_tokens_details: { reasoning_tokens: reasoningTokens } } : {}),
  }
}

let globalTurnSeq = 0

function createProtocolEncoder({ protocol, logicalModel, upstreamModel, stream, writeChunk, memory }) {
  const turnSeq = ++globalTurnSeq
  const createdAt = Math.floor(Date.now() / 1000)
  let responseId = ""
  let started = false
  const messageIds = []

  if (protocol === "responses") {
    let seqNum = 0
    const outputItems = []
    let currentThought = null
    let currentMessage = null

    const sendEvent = (eventName, payload) => {
      if (!stream) return
      writeChunk(`event: ${eventName}\ndata: ${JSON.stringify({ ...payload, type: eventName, sequence_number: seqNum++ })}\n\n`)
    }

    const ensureStarted = (rawId) => {
      if (started) return
      started = true
      const cleanId = rawId ? String(rawId).replace(/^resp_/, "") : `inter_${turnSeq}`
      responseId = `resp_${cleanId}`
      const baseResponse = {
        id: responseId,
        object: "response",
        created_at: createdAt,
        status: "in_progress",
        model: logicalModel,
        output: [],
      }
      sendEvent("response.created", { response: baseResponse })
      sendEvent("response.in_progress", { response: baseResponse })
    }

    const closeMessage = () => {
      if (!currentMessage) return
      const msg = currentMessage
      currentMessage = null
      const finalItem = {
        id: msg.id,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: msg.text, annotations: [] }],
      }
      outputItems[msg.outputIndex] = finalItem
      sendEvent("response.output_text.done", {
        item_id: msg.id,
        output_index: msg.outputIndex,
        content_index: 0,
        text: msg.text,
      })
      sendEvent("response.content_part.done", {
        item_id: msg.id,
        output_index: msg.outputIndex,
        content_index: 0,
        part: { type: "output_text", text: msg.text, annotations: [] },
      })
      sendEvent("response.output_item.done", { output_index: msg.outputIndex, item: finalItem })
    }

    const closeThought = (nativeStep) => {
      if (!currentThought) return
      const thought = currentThought
      currentThought = null
      const summary = thought.text ? [{ type: "summary_text", text: thought.text }] : []
      const finalItem = {
        id: thought.id,
        type: "reasoning",
        status: "completed",
        summary,
      }
      outputItems[thought.outputIndex] = finalItem
      if (nativeStep) memory?.rememberThought(thought.id, nativeStep, upstreamModel)
      if (thought.summaryOpened) {
        sendEvent("response.reasoning_summary_text.done", {
          item_id: thought.id,
          output_index: thought.outputIndex,
          summary_index: 0,
          text: thought.text,
        })
        sendEvent("response.reasoning_summary_part.done", {
          item_id: thought.id,
          output_index: thought.outputIndex,
          summary_index: 0,
          part: { type: "summary_text", text: thought.text },
        })
      }
      sendEvent("response.output_item.done", { output_index: thought.outputIndex, item: finalItem })
    }

    return {
      messageIds,
      onEvent(event) {
        if (event.kind === "start") {
          ensureStarted(event.id)
          return
        }
        ensureStarted("")
        if (event.kind === "thought_start") {
          closeMessage()
          closeThought(null)
          const outputIndex = outputItems.length
          const itemId = `rs_${turnSeq}_${outputIndex}`
          currentThought = { id: itemId, outputIndex, text: "", summaryOpened: false }
          const pendingItem = { id: itemId, type: "reasoning", status: "in_progress", summary: [] }
          outputItems.push(pendingItem)
          sendEvent("response.output_item.added", { output_index: outputIndex, item: pendingItem })
          return
        }
        if (event.kind === "thought_delta") {
          if (!currentThought) return
          if (!currentThought.summaryOpened) {
            currentThought.summaryOpened = true
            sendEvent("response.reasoning_summary_part.added", {
              item_id: currentThought.id,
              output_index: currentThought.outputIndex,
              summary_index: 0,
              part: { type: "summary_text", text: "" },
            })
          }
          currentThought.text += event.text
          sendEvent("response.reasoning_summary_text.delta", {
            item_id: currentThought.id,
            output_index: currentThought.outputIndex,
            summary_index: 0,
            delta: event.text,
          })
          return
        }
        if (event.kind === "thought_stop") {
          closeThought(event.nativeStep)
          return
        }
        if (event.kind === "text_start") {
          closeThought(null)
          return
        }
        if (event.kind === "text_delta") {
          closeThought(null)
          if (!currentMessage) {
            const outputIndex = outputItems.length
            const itemId = `msg_${turnSeq}_${outputIndex}`
            messageIds.push(itemId)
            currentMessage = { id: itemId, outputIndex, text: "" }
            const pendingItem = { id: itemId, type: "message", status: "in_progress", role: "assistant", content: [] }
            outputItems.push(pendingItem)
            sendEvent("response.output_item.added", { output_index: outputIndex, item: pendingItem })
            sendEvent("response.content_part.added", {
              item_id: itemId,
              output_index: outputIndex,
              content_index: 0,
              part: { type: "output_text", text: "", annotations: [] },
            })
          }
          currentMessage.text += event.text
          sendEvent("response.output_text.delta", {
            item_id: currentMessage.id,
            output_index: currentMessage.outputIndex,
            content_index: 0,
            delta: event.text,
          })
          return
        }
        if (event.kind === "text_stop") {
          closeMessage()
          return
        }
        if (event.kind === "tool_call") {
          closeThought(null)
          closeMessage()
          const outputIndex = outputItems.length
          const itemId = `fc_${turnSeq}_${outputIndex}`
          const pendingItem = {
            id: itemId,
            type: "function_call",
            status: "in_progress",
            call_id: event.id,
            name: event.name,
            arguments: "",
          }
          const completedItem = {
            ...pendingItem,
            status: "completed",
            arguments: event.argumentsText,
          }
          outputItems.push(completedItem)
          sendEvent("response.output_item.added", { output_index: outputIndex, item: pendingItem })
          sendEvent("response.function_call_arguments.delta", {
            item_id: itemId,
            output_index: outputIndex,
            delta: event.argumentsText,
          })
          sendEvent("response.function_call_arguments.done", {
            item_id: itemId,
            output_index: outputIndex,
            arguments: event.argumentsText,
          })
          sendEvent("response.output_item.done", { output_index: outputIndex, item: completedItem })
        }
      },
      finish({ stop, usage }) {
        ensureStarted("")
        closeThought(null)
        closeMessage()
        const isIncomplete = stop === "length"
        const finalResponse = {
          id: responseId,
          object: "response",
          created_at: createdAt,
          status: isIncomplete ? "incomplete" : "completed",
          model: logicalModel,
          output: outputItems,
          ...(isIncomplete ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
          usage: formatResponsesUsage(usage),
        }
        sendEvent(isIncomplete ? "response.incomplete" : "response.completed", { response: finalResponse })
        return finalResponse
      },
      fail(errorEvent) {
        ensureStarted("")
        closeThought(null)
        closeMessage()
        const errorObj = {
          code: errorEvent.code || "upstream_error",
          message: errorEvent.message || "upstream error",
        }
        sendEvent("error", errorObj)
        sendEvent("response.failed", {
          response: {
            id: responseId,
            object: "response",
            created_at: createdAt,
            status: "failed",
            model: logicalModel,
            output: outputItems,
            error: errorObj,
          },
        })
      },
    }
  }

  if (protocol === "chat") {
    let textBuf = ""
    let reasoningBuf = ""
    const toolCalls = []

    const sendChunk = (choices, usage) => {
      if (!stream) return
      writeChunk(
        `data: ${JSON.stringify({
          id: responseId,
          object: "chat.completion.chunk",
          created: createdAt,
          model: logicalModel,
          choices,
          ...(usage ? { usage } : {}),
        })}\n\n`,
      )
    }

    const ensureStarted = (rawId) => {
      if (started) return
      started = true
      const cleanId = rawId ? String(rawId).replace(/^chatcmpl_/, "") : `inter_${turnSeq}`
      responseId = `chatcmpl_${cleanId}`
      sendChunk([{ index: 0, delta: { role: "assistant" }, finish_reason: null }])
    }

    return {
      messageIds,
      onEvent(event) {
        if (event.kind === "start") {
          ensureStarted(event.id)
          return
        }
        ensureStarted("")
        if (event.kind === "thought_delta") {
          reasoningBuf += event.text
          sendChunk([{ index: 0, delta: { reasoning_content: event.text }, finish_reason: null }])
          return
        }
        if (event.kind === "text_delta") {
          textBuf += event.text
          sendChunk([{ index: 0, delta: { content: event.text }, finish_reason: null }])
          return
        }
        if (event.kind === "tool_call") {
          const toolIndex = toolCalls.length
          const toolObj = {
            id: event.id,
            type: "function",
            function: { name: event.name, arguments: event.argumentsText },
          }
          toolCalls.push(toolObj)
          sendChunk([
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: toolIndex,
                    id: event.id,
                    type: "function",
                    function: { name: event.name, arguments: event.argumentsText },
                  },
                ],
              },
              finish_reason: null,
            },
          ])
        }
      },
      finish({ stop, usage }) {
        ensureStarted("")
        const finishReason = stop === "tool" ? "tool_calls" : stop === "length" ? "length" : "stop"
        const formattedUsage = formatChatUsage(usage)
        if (stream) {
          sendChunk([{ index: 0, delta: {}, finish_reason: finishReason }])
          sendChunk([], formattedUsage)
          writeChunk("data: [DONE]\n\n")
        }
        return {
          id: responseId,
          object: "chat.completion",
          created: createdAt,
          model: logicalModel,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: textBuf || null,
                ...(reasoningBuf ? { reasoning_content: reasoningBuf } : {}),
                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
              },
              finish_reason: finishReason,
            },
          ],
          usage: formattedUsage,
        }
      },
      fail(errorEvent) {
        ensureStarted("")
        if (stream) {
          writeChunk(
            `data: ${JSON.stringify({
              error: {
                message: errorEvent.message || "upstream error",
                type: "upstream_error",
                code: errorEvent.code || "upstream_error",
              },
            })}\n\n`,
          )
          writeChunk("data: [DONE]\n\n")
        }
      },
    }
  }

  const contentBlocks = []
  let openBlock = null

  const sendAnthropic = (eventName, payload) => {
    if (!stream) return
    writeChunk(`event: ${eventName}\ndata: ${JSON.stringify({ type: eventName, ...payload })}\n\n`)
  }

  const ensureStarted = (rawId) => {
    if (started) return
    started = true
    const cleanId = rawId ? String(rawId).replace(/^msg_/, "") : `inter_${turnSeq}`
    responseId = `msg_${cleanId}`
    sendAnthropic("message_start", {
      message: {
        id: responseId,
        type: "message",
        role: "assistant",
        content: [],
        model: logicalModel,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    })
  }

  const closeBlock = () => {
    if (!openBlock) return
    const block = openBlock
    openBlock = null
    if (block.kind === "thinking") {
      contentBlocks[block.index] = { type: "thinking", thinking: block.text }
    } else if (block.kind === "text") {
      contentBlocks[block.index] = { type: "text", text: block.text }
    }
    sendAnthropic("content_block_stop", { index: block.index })
  }

  return {
    messageIds,
    onEvent(event) {
      if (event.kind === "start") {
        ensureStarted(event.id)
        return
      }
      ensureStarted("")
      if (event.kind === "thought_delta") {
        if (!openBlock || openBlock.kind !== "thinking") {
          closeBlock()
          const blockIndex = contentBlocks.length
          openBlock = { kind: "thinking", index: blockIndex, text: "" }
          contentBlocks.push({ type: "thinking", thinking: "" })
          sendAnthropic("content_block_start", { index: blockIndex, content_block: { type: "thinking", thinking: "" } })
        }
        openBlock.text += event.text
        sendAnthropic("content_block_delta", {
          index: openBlock.index,
          delta: { type: "thinking_delta", thinking: event.text },
        })
        return
      }
      if (event.kind === "thought_stop") {
        if (openBlock?.kind === "thinking") closeBlock()
        return
      }
      if (event.kind === "text_delta") {
        if (!openBlock || openBlock.kind !== "text") {
          closeBlock()
          const blockIndex = contentBlocks.length
          openBlock = { kind: "text", index: blockIndex, text: "" }
          contentBlocks.push({ type: "text", text: "" })
          sendAnthropic("content_block_start", { index: blockIndex, content_block: { type: "text", text: "" } })
        }
        openBlock.text += event.text
        sendAnthropic("content_block_delta", {
          index: openBlock.index,
          delta: { type: "text_delta", text: event.text },
        })
        return
      }
      if (event.kind === "text_stop") {
        if (openBlock?.kind === "text") closeBlock()
        return
      }
      if (event.kind === "tool_call") {
        closeBlock()
        const blockIndex = contentBlocks.length
        contentBlocks.push({
          type: "tool_use",
          id: event.id,
          name: event.name,
          input: event.argumentsObj,
        })
        sendAnthropic("content_block_start", {
          index: blockIndex,
          content_block: { type: "tool_use", id: event.id, name: event.name, input: {} },
        })
        sendAnthropic("content_block_delta", {
          index: blockIndex,
          delta: { type: "input_json_delta", partial_json: event.argumentsText },
        })
        sendAnthropic("content_block_stop", { index: blockIndex })
      }
    },
    finish({ stop, usage }) {
      ensureStarted("")
      closeBlock()
      const stopReason = stop === "tool" ? "tool_use" : stop === "length" ? "max_tokens" : "end_turn"
      const formattedUsage = formatAnthropicUsage(usage)
      sendAnthropic("message_delta", {
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: formattedUsage,
      })
      sendAnthropic("message_stop", {})
      return {
        id: responseId,
        type: "message",
        role: "assistant",
        model: logicalModel,
        content: contentBlocks,
        stop_reason: stopReason,
        stop_sequence: null,
        usage: formattedUsage,
      }
    },
    fail(errorEvent) {
      ensureStarted("")
      closeBlock()
      sendAnthropic("error", {
        error: {
          type: errorEvent.code || "api_error",
          message: errorEvent.message || "upstream error",
        },
      })
    },
  }
}

function formatErrorResponse(protocol, status, message, code = "upstream_error", extraHeaders = {}) {
  const headers = new Headers(extraHeaders)
  headers.set("content-type", "application/json; charset=utf-8")
  const payload =
    protocol === "anthropic"
      ? { type: "error", error: { type: code, message } }
      : { error: { message, type: "api_error", code } }
  return new Response(JSON.stringify(payload), { status, headers })
}

function extractUpstreamErrorMessage(rawText, fallbackStatus) {
  try {
    const parsed = JSON.parse(rawText)
    const msg = parsed?.error?.message ?? parsed?.message
    const code = parsed?.error?.status ?? parsed?.error?.code ?? parsed?.code
    return {
      message: typeof msg === "string" && msg ? msg : rawText || `Upstream HTTP ${fallbackStatus}`,
      code: typeof code === "string" && code ? code : String(code || "upstream_error"),
    }
  } catch {
    return {
      message: rawText || `Upstream HTTP ${fallbackStatus}`,
      code: "upstream_error",
    }
  }
}

async function consumeHopResponse(res, decoder, signal) {
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
  if (contentType.includes("text/event-stream") && res.body) {
    await readSseEvents(
      res.body,
      (eventObj) => {
        decoder.pushEvent(eventObj)
        return Boolean(decoder.outcome.ended || decoder.outcome.errorEvent)
      },
      signal,
    )
    return
  }
  const rawText = await res.text()
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error(`Unexpected non-JSON Interactions reply: ${rawText.slice(0, 200)}`)
  }
  for (const syntheticEvent of wholeInteractionToEvents(parsed)) {
    decoder.pushEvent(syntheticEvent)
  }
}

export async function executeInteractionsRequest({
  protocol,
  requestBody,
  logicalModel,
  upstreamModel,
  baseUrl,
  apiKey,
  authHeader = "x-goog-api-key",
  extraHeaders = {},
  sessionKey = "",
  headerEffort = "",
  signal,
  fetchImpl = globalThis.fetch,
  memory,
  levelFallbackCache,
}) {
  const clientStream = Boolean(requestBody.stream)
  let payload
  try {
    payload = buildInteractionsRequest(protocol, requestBody, {
      logicalModel,
      upstreamModel,
      sessionKey,
      headerEffort,
      memory,
    })
  } catch (error) {
    return formatErrorResponse(protocol, 400, error?.message || "Invalid request body", "invalid_request_error")
  }

  const endpoint = interactionsEndpoint(baseUrl)
  const levelCacheKey = (level) => `${endpoint}\0${upstreamModel}\0${level}`
  const initialLevel = payload.generation_config?.thinking_level
  if (initialLevel && levelFallbackCache?.has(levelCacheKey(initialLevel))) {
    payload.generation_config.thinking_level = levelFallbackCache.get(levelCacheKey(initialLevel))
  }

  const sendUpstream = (bodyObj) => {
    const headers = buildAuthHeaders(apiKey, authHeader, extraHeaders)
    if (bodyObj.stream) headers.set("accept", "text/event-stream")
    return fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyObj),
      signal,
      redirect: "error",
    })
  }

  let firstRes = await sendUpstream(payload)
  if (firstRes.status === 400 && payload.generation_config?.thinking_level) {
    const errText = await firstRes.text()
    const sentLevel = payload.generation_config.thinking_level
    const nextLevel = fallbackThinkingLevel(sentLevel, errText)
    if (nextLevel) {
      levelFallbackCache?.set(levelCacheKey(sentLevel), nextLevel)
      payload = {
        ...payload,
        generation_config: { ...payload.generation_config, thinking_level: nextLevel },
      }
      firstRes = await sendUpstream(payload)
    } else {
      const { message, code } = extractUpstreamErrorMessage(errText, firstRes.status)
      return formatErrorResponse(protocol, firstRes.status, message, code)
    }
  }

  if (!firstRes.ok) {
    const errText = await firstRes.text()
    const { message, code } = extractUpstreamErrorMessage(errText, firstRes.status)
    const passHeaders = {}
    const retryAfter = firstRes.headers.get("retry-after")
    if (retryAfter) passHeaders["retry-after"] = retryAfter
    return formatErrorResponse(protocol, firstRes.status, message, code, passHeaders)
  }

  const runHops = async (encoder) => {
    const turnSteps = []
    let currentRes = firstRes
    let prevUsage = null
    let emittedAnyTool = false
    const seenTokens = new Set()
    let hopCount = 0

    while (true) {
      hopCount += 1
      const decoder = createInteractionsHopDecoder({
        onEvent: (event) => {
          if (event.kind === "error") return
          encoder.onEvent(event)
        },
        turnSteps,
      })
      await consumeHopResponse(currentRes, decoder, signal)
      const { outcome } = decoder
      if (outcome.emittedTool) emittedAnyTool = true
      if (outcome.errorEvent) {
        return { ok: false, errorEvent: outcome.errorEvent }
      }
      if (!outcome.ended && !signal?.aborted) {
        return {
          ok: false,
          errorEvent: { code: "incomplete_stream", message: "Interactions stream ended before completion", status: 502 },
        }
      }

      if (outcome.status === "requires_continuation") {
        if (signal?.aborted) {
          throw new DOMException("The operation was aborted.", "AbortError")
        }
        const token = outcome.continuationToken.trim()
        if (!token || seenTokens.has(token)) {
          return {
            ok: false,
            errorEvent: {
              code: "continuation_stall",
              message: "interactions: requires_continuation without advancing continuation_token",
              status: 502,
            },
          }
        }
        if (hopCount >= MAX_CONTINUATION_HOPS) {
          return {
            ok: false,
            errorEvent: {
              code: "continuation_limit",
              message: `interactions: exceeded maximum continuation hops (${MAX_CONTINUATION_HOPS})`,
              status: 502,
            },
          }
        }
        seenTokens.add(token)
        prevUsage = mergeHopUsage(prevUsage, outcome.usage)
        const nextRes = await sendUpstream({ ...payload, continuation_token: token })
        if (!nextRes.ok) {
          const errText = await nextRes.text()
          const { message, code } = extractUpstreamErrorMessage(errText, nextRes.status)
          return { ok: false, errorEvent: { code, message, status: nextRes.status } }
        }
        currentRes = nextRes
        continue
      }

      const finalUsage = mergeHopUsage(prevUsage, outcome.usage)
      const finalStop = emittedAnyTool && (!outcome.stop || outcome.stop === "stop") ? "tool" : outcome.stop || "stop"
      memory?.rememberTurn({
        steps: turnSteps,
        tools: payload.tools,
        model: upstreamModel,
        sessionKey,
        messageIds: encoder.messageIds,
      })
      const jsonBody = encoder.finish({ stop: finalStop, usage: finalUsage })
      return { ok: true, jsonBody }
    }
  }

  if (!clientStream) {
    const encoder = createProtocolEncoder({
      protocol,
      logicalModel,
      upstreamModel,
      stream: false,
      writeChunk: () => {},
      memory,
    })
    const result = await runHops(encoder)
    if (!result.ok) {
      return formatErrorResponse(protocol, result.errorEvent.status || 502, result.errorEvent.message, result.errorEvent.code)
    }
    return new Response(JSON.stringify(result.jsonBody), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    })
  }

  const textEncoder = new TextEncoder()
  const readable = new ReadableStream({
    async start(controller) {
      const encoder = createProtocolEncoder({
        protocol,
        logicalModel,
        upstreamModel,
        stream: true,
        writeChunk: (text) => controller.enqueue(textEncoder.encode(text)),
        memory,
      })
      try {
        const result = await runHops(encoder)
        if (!result.ok) {
          encoder.fail(result.errorEvent)
        }
      } catch (error) {
        if (error?.name !== "AbortError") {
          encoder.fail({
            code: "stream_error",
            message: error?.message || String(error),
            status: 502,
          })
        }
      } finally {
        controller.close()
      }
    },
  })

  return new Response(readable, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    },
  })
}
