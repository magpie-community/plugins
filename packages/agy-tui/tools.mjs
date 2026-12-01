// OpenAI tool definitions, tool_choice validation, bidirectional name aliasing
// for agy's ^[a-zA-Z0-9_-]{1,64}$ rule (under the short mcp_t_ server prefix),
// and JSON Schema normalization for agy's Go/RE2 validator and CloudCode
// translator.
import { createHash } from "node:crypto"
import { ensureGeminiArrayItems } from "./array-items.mjs"
import { sanitizePatternFields } from "./re2-pattern.mjs"
import { fitTools } from "./tool-budget.mjs"
import { expandToolSchema } from "./tool-schema.mjs"

export const MCP_SERVER = "t"
export const MCP_PREFIX = `mcp_${MCP_SERVER}_`
// agy validates the prefixed MCP name against ^[a-zA-Z0-9_-]{1,64}$.
export const MAX_EXPOSED_NAME = 64 - MCP_PREFIX.length
export const ALWAYS_LOAD = "antigravity/alwaysLoad"

const TEXT_ONLY_INSTRUCTIONS = "Answer in text. Every tool is turned off in this session."

const refuse = (message) => Object.assign(new Error(message), { status: 400 })

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function appendSchemaHint(node, hint) {
  if (!hint) return
  if (typeof node.description === "string" && node.description.trim()) {
    if (!node.description.includes(hint)) node.description = `${node.description} (${hint})`
  } else {
    node.description = hint
  }
}

// agy rejects every extra key on an object whose properties map is missing
// or empty when additionalProperties is left out (plugins#1332). JSON Schema
// allows those keys. An explicit additionalProperties, a restrictive
// unevaluatedProperties, a non-empty properties map, and a non-empty
// patternProperties map stay as declared.
function emptyObjectIsOpen(node) {
  const resolved = typeof node.type === "string"
    ? node.type
    : Array.isArray(node.type)
      ? node.type.find((item) => item !== "null") || null
      : null
  const implicitObject = node.type === undefined && isPlainObject(node.properties)
  if (resolved !== "object" && !implicitObject) return false
  if (node.additionalProperties !== undefined) return false
  if (node.unevaluatedProperties !== undefined && node.unevaluatedProperties !== true) return false
  if (isPlainObject(node.patternProperties) && Object.keys(node.patternProperties).length > 0) return false
  if (node.properties !== undefined && !isPlainObject(node.properties)) return false
  if (isPlainObject(node.properties) && Object.keys(node.properties).length > 0) return false
  return true
}

// Sanitize JSON Schema constructs that agy's validator or CloudCode translator
// rejects (union types with stale array/object keywords, non-string or empty
// enums, ECMA-262 regex patterns, and closed empty objects). Matches
// packages/agy-cli/index.mjs.
export function sanitizeInputSchema(schema) {
  if (!isPlainObject(schema)) return schema
  const out = { ...schema }

  if (Array.isArray(out.type)) {
    const types = out.type.filter((item) => typeof item === "string")
    const nullable = types.includes("null")
    const nonNull = types.filter((item) => item !== "null")
    if (nonNull.length > 1) {
      let chosen = nonNull[0]
      if (nonNull.includes("array") && out.items !== undefined) chosen = "array"
      else if (nonNull.includes("object") && (out.properties !== undefined || out.additionalProperties !== undefined)) {
        chosen = "object"
      }
      out.type = nullable ? [chosen, "null"] : chosen
      appendSchemaHint(out, `Accepts types: ${types.join(" | ")}`)
    } else if (nonNull.length === 1) {
      out.type = nullable ? [nonNull[0], "null"] : nonNull[0]
    }
  }

  const resolvedType = typeof out.type === "string"
    ? out.type
    : Array.isArray(out.type)
      ? out.type.find((item) => item !== "null") || null
      : null

  if (resolvedType && resolvedType !== "array") {
    delete out.items
    delete out.prefixItems
    delete out.minItems
    delete out.maxItems
    delete out.uniqueItems
    delete out.contains
  }
  if (resolvedType && resolvedType !== "object") {
    delete out.properties
    delete out.patternProperties
    delete out.required
    delete out.minProperties
    delete out.maxProperties
    delete out.dependentRequired
  }

  if (Array.isArray(out.enum)) {
    const invalidEnum = out.enum.length === 0
      || (resolvedType && resolvedType !== "string")
      || out.enum.some((item) => typeof item !== "string" || item.length === 0)
    if (invalidEnum) {
      if (out.enum.length) {
        appendSchemaHint(out, `Allowed values: ${out.enum.map((item) => JSON.stringify(item)).join(", ")}`)
      }
      delete out.enum
    }
  }

  if (out.const !== undefined && (typeof out.const !== "string" || out.const.length === 0 || (resolvedType && resolvedType !== "string"))) {
    appendSchemaHint(out, `Must equal: ${JSON.stringify(out.const)}`)
    delete out.const
  }

  if (isPlainObject(out.properties)) {
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([key, value]) => [key, sanitizeInputSchema(value)]),
    )
    if (Array.isArray(out.required)) {
      const filtered = out.required.filter((key) => typeof key === "string" && Object.hasOwn(out.properties, key))
      if (filtered.length) out.required = filtered
      else delete out.required
    }
  }
  if (isPlainObject(out.patternProperties)) {
    out.patternProperties = Object.fromEntries(
      Object.entries(out.patternProperties).map(([key, value]) => [key, sanitizeInputSchema(value)]),
    )
  }
  if (isPlainObject(out.additionalProperties)) {
    out.additionalProperties = sanitizeInputSchema(out.additionalProperties)
  }
  if (Array.isArray(out.items)) {
    out.items = out.items.map((item) => sanitizeInputSchema(item))
  } else if (isPlainObject(out.items)) {
    out.items = sanitizeInputSchema(out.items)
  }
  if (Array.isArray(out.prefixItems)) {
    out.prefixItems = out.prefixItems.map((item) => sanitizeInputSchema(item))
  }
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(out[key])) out[key] = out[key].map((item) => sanitizeInputSchema(item))
  }
  if (isPlainObject(out.not)) {
    out.not = sanitizeInputSchema(out.not)
  }
  for (const defsKey of ["$defs", "definitions"]) {
    if (isPlainObject(out[defsKey])) {
      out[defsKey] = Object.fromEntries(
        Object.entries(out[defsKey]).map(([key, value]) => [key, sanitizeInputSchema(value)]),
      )
    }
  }
  for (const key of ["propertyNames", "contains", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems"]) {
    if (isPlainObject(out[key])) {
      out[key] = sanitizeInputSchema(out[key])
    }
  }
  if (isPlainObject(out.dependentSchemas)) {
    out.dependentSchemas = Object.fromEntries(
      Object.entries(out.dependentSchemas).map(([key, value]) => [key, sanitizeInputSchema(value)]),
    )
  }

  sanitizePatternFields(out)
  if (emptyObjectIsOpen(out)) out.additionalProperties = true
  return out
}

// aliasToolName maps any caller tool name into a valid exposed MCP tool name
// so that `mcp_t_<exposed>` always matches ^[a-zA-Z0-9_-]{1,64}$ without
// colliding with another tool in the same request.
function aliasToolName(original, used) {
  const clean = original.replace(/[^a-zA-Z0-9_-]/g, "_")
  if (clean === original && clean.length >= 1 && clean.length <= MAX_EXPOSED_NAME && !used.has(clean)) {
    return clean
  }
  const hash = createHash("sha256").update(original).digest("hex").slice(0, 8)
  const base = (clean || "tool").slice(0, MAX_EXPOSED_NAME - 1 - hash.length)
  let candidate = `${base}_${hash}`
  let n = 1
  while (used.has(candidate)) {
    const suffix = `_${hash}_${n++}`
    candidate = `${(clean || "tool").slice(0, Math.max(1, MAX_EXPOSED_NAME - suffix.length))}${suffix}`
  }
  return candidate
}

function parseToolChoice(choice, declaredNames) {
  if (choice === undefined || choice === null || choice === "auto") {
    return { mode: "auto", forcedName: null }
  }
  if (choice === "none") {
    return { mode: "none", forcedName: null }
  }
  if (choice === "required") {
    if (!declaredNames.size) throw refuse('tool_choice "required" requires at least one tool')
    return { mode: "required", forcedName: null }
  }
  if (isPlainObject(choice) && choice.type === "function") {
    const name = choice.function?.name
    if (typeof name !== "string" || !name) throw refuse("tool_choice function must have a non-empty name")
    if (!declaredNames.has(name)) throw refuse(`tool_choice names undeclared tool ${name}`)
    return { mode: "function", forcedName: name }
  }
  throw refuse(`unsupported tool_choice: ${typeof choice === "string" ? choice : JSON.stringify(choice)}`)
}

// normalizeTools parses OpenAI Chat Completions `tools` and `tool_choice` and
// returns the MCP tool catalog ready for tools/list plus bidirectional name
// maps for restoring the caller's original tool names in tool_calls.
export function normalizeTools(body = {}) {
  const rawTools = body?.tools
  const declared = []
  const declaredNames = new Set()

  if (rawTools !== undefined && rawTools !== null) {
    if (!Array.isArray(rawTools)) throw refuse("tools must be an array")
    for (const item of rawTools) {
      if (!isPlainObject(item) || item.type !== "function") {
        throw refuse(`unsupported tool type: ${String(item?.type ?? typeof item)}`)
      }
      const fn = item.function
      if (!isPlainObject(fn) || typeof fn.name !== "string" || !fn.name) {
        throw refuse("a tool function must have a non-empty name")
      }
      if (declaredNames.has(fn.name)) throw refuse(`duplicate tool ${fn.name}`)
      declaredNames.add(fn.name)
      const params = fn.parameters ?? { type: "object", properties: {} }
      if (!isPlainObject(params)) throw refuse(`invalid parameters schema for tool ${fn.name}`)
      declared.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        parameters: params,
      })
    }
  }

  const { mode, forcedName } = parseToolChoice(body?.tool_choice, declaredNames)
  const toOriginal = new Map()
  const toExposed = new Map()
  const wantsToolSummary = new Set()
  const resolveOriginalName = (name) => {
    if (typeof name !== "string") return ""
    if (toOriginal.has(name)) return toOriginal.get(name)
    if (name.startsWith(MCP_PREFIX)) {
      const stripped = name.slice(MCP_PREFIX.length)
      return toOriginal.get(stripped) ?? stripped
    }
    return name
  }

  if (mode === "none" || !declared.length) {
    return { tools: [], mode, forcedName: null, forcedExposed: null, toOriginal, toExposed, wantsToolSummary, resolveOriginalName }
  }

  const selected = forcedName ? declared.filter((t) => t.name === forcedName) : declared
  const mcpTools = []
  for (const tool of selected) {
    const exposed = aliasToolName(tool.name, toOriginal)
    toOriginal.set(exposed, tool.name)
    toExposed.set(tool.name, exposed)

    const inputSchema = ensureGeminiArrayItems(sanitizeInputSchema(expandToolSchema(tool.parameters)))
    if (isPlainObject(inputSchema.properties) && Object.hasOwn(inputSchema.properties, "toolSummary")) {
      wantsToolSummary.add(tool.name)
    }
    // agy adds its own required toolSummary to every tool it loads; drop any
    // incoming toolSummary from required so agy never sees a duplicate entry.
    if (Array.isArray(inputSchema.required)) {
      const filtered = inputSchema.required.filter((key) => key !== "toolSummary")
      if (filtered.length) inputSchema.required = filtered
      else delete inputSchema.required
    }
    if (!inputSchema.type) inputSchema.type = "object"

    mcpTools.push({
      name: exposed,
      description: tool.description,
      inputSchema,
      _meta: { [ALWAYS_LOAD]: true },
    })
  }

  const fitted = fitTools(mcpTools)
  const forcedExposed = forcedName ? toExposed.get(forcedName) ?? null : null
  return { tools: fitted, mode, forcedName, forcedExposed, toOriginal, toExposed, wantsToolSummary, resolveOriginalName }
}

// instructionsForTools builds the session's AGENTS.md instructions.
export function instructionsForTools(spec) {
  if (!spec?.tools?.length) return TEXT_ONLY_INSTRUCTIONS
  const lines = [
    `Use only the provided MCP tools (${MCP_PREFIX}*) when you need a tool. All built-in tools are turned off in this session.`,
    "If no tool is needed, answer directly in text. You may call multiple provided tools in parallel when helpful.",
  ]
  if (spec.mode === "required") {
    lines.push("You must call at least one of the provided tools in this turn; do not answer with text alone.")
  } else if (spec.mode === "function" && spec.forcedExposed) {
    lines.push(`You must call the tool ${MCP_PREFIX}${spec.forcedExposed} in this turn; do not answer with text alone.`)
  }
  return lines.join("\n")
}
