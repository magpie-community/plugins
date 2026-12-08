// The caller's tools, as agy's MCP server offers them (magpie's
// `mcp-helper`, internal/tuitools): an OpenAI chat body's `tools` become
// MCP tools ({name, description, inputSchema}), their schemas made what
// agy's Gemini translator takes, the set cut to agy's tool budget.
//
// sanitizeInputSchema and its helpers are a copy of packages/agy-cli's
// (index.mjs, normalizeTools' schema step): a change to one goes to the
// other.
import { ensureGeminiArrayItems } from "./array-items.mjs"
import { sanitizePatternFields } from "./re2-pattern.mjs"
import { fitTools } from "./tool-budget.mjs"
import { expandToolSchema } from "./tool-schema.mjs"
import { noted, offered, shortenTools } from "./tool-names.mjs"
import { badRequest, shapeRefusal } from "./refusal.mjs"
import { anthropicDefinedTool } from "./anthropic-tools.mjs"
import { createHash } from "node:crypto"

const refuse = (message) => Object.assign(new Error(message), { status: 400 })

// unfit is a 400 over something agy alone can't be given, which another
// model's API may take as it is (a tool that isn't a function, a link to
// an image, audio): magpie's routing group asks its next member for it,
// where a request at fault (refuse) ends there. Older magpies read it as
// refuse.
export const SHAPE_REFUSED_HEADER = "X-Magpie-Shape-Refused"
export const unfit = (message) => Object.assign(refuse(message), { headers: { [SHAPE_REFUSED_HEADER]: "1" } })

function appendSchemaHint(node, hint) {
  if (!hint) return
  if (typeof node.description === "string" && node.description.trim()) {
    if (!node.description.includes(hint)) node.description = `${node.description} (${hint})`
  } else {
    node.description = hint
  }
}

function plainSchemaMap(value) {
  return value && typeof value === "object" && !Array.isArray(value)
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
  const implicitObject = node.type === undefined && plainSchemaMap(node.properties)
  if (resolved !== "object" && !implicitObject) return false
  if (node.additionalProperties !== undefined) return false
  if (node.unevaluatedProperties !== undefined && node.unevaluatedProperties !== true) return false
  if (plainSchemaMap(node.patternProperties) && Object.keys(node.patternProperties).length > 0) return false
  if (node.properties !== undefined && !plainSchemaMap(node.properties)) return false
  if (plainSchemaMap(node.properties) && Object.keys(node.properties).length > 0) return false
  return true
}

// Sanitize JSON Schema constructs that agy's ACP -> Google Code Assist translator
// converts into invalid Schema protos (e.g. union types leaving stale array/object
// keywords, or non-string/empty enum entries producing `enum[0]: cannot be empty`).
function sanitizeInputSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema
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
    const invalidEnum = out.enum.length === 0 ||
      (resolvedType && resolvedType !== "string") ||
      out.enum.some((item) => typeof item !== "string" || item.length === 0)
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

  if (out.properties && typeof out.properties === "object" && !Array.isArray(out.properties)) {
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([key, value]) => [key, sanitizeInputSchema(value)]),
    )
    if (Array.isArray(out.required)) {
      const filtered = out.required.filter((key) => typeof key === "string" && Object.hasOwn(out.properties, key))
      if (filtered.length) out.required = filtered
      else delete out.required
    }
  }
  if (out.patternProperties && typeof out.patternProperties === "object" && !Array.isArray(out.patternProperties)) {
    out.patternProperties = Object.fromEntries(
      Object.entries(out.patternProperties).map(([key, value]) => [key, sanitizeInputSchema(value)]),
    )
  }
  if (out.additionalProperties && typeof out.additionalProperties === "object" && !Array.isArray(out.additionalProperties)) {
    out.additionalProperties = sanitizeInputSchema(out.additionalProperties)
  }
  if (Array.isArray(out.items)) {
    out.items = out.items.map((item) => sanitizeInputSchema(item))
  } else if (out.items && typeof out.items === "object") {
    out.items = sanitizeInputSchema(out.items)
  }
  if (Array.isArray(out.prefixItems)) {
    out.prefixItems = out.prefixItems.map((item) => sanitizeInputSchema(item))
  }
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(out[key])) out[key] = out[key].map((item) => sanitizeInputSchema(item))
  }
  if (out.not && typeof out.not === "object" && !Array.isArray(out.not)) {
    out.not = sanitizeInputSchema(out.not)
  }
  for (const defsKey of ["$defs", "definitions"]) {
    if (out[defsKey] && typeof out[defsKey] === "object" && !Array.isArray(out[defsKey])) {
      out[defsKey] = Object.fromEntries(
        Object.entries(out[defsKey]).map(([key, value]) => [key, sanitizeInputSchema(value)]),
      )
    }
  }
  for (const key of ["propertyNames", "contains", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems"]) {
    if (out[key] && typeof out[key] === "object" && !Array.isArray(out[key])) {
      out[key] = sanitizeInputSchema(out[key])
    }
  }
  if (out.dependentSchemas && typeof out.dependentSchemas === "object" && !Array.isArray(out.dependentSchemas)) {
    out.dependentSchemas = Object.fromEntries(
      Object.entries(out.dependentSchemas).map(([key, value]) => [key, sanitizeInputSchema(value)]),
    )
  }
  // agy (Go/RE2) will reject the whole toolbox if any pattern is only valid as
  // ECMA-262. Translate or drop those patterns here; tool-call arguments in
  // the response are plain JSON and do not need a reverse transform.
  sanitizePatternFields(out)
  // After patterns: a map whose keys were all dropped is no longer a
  // patternProperties object. Say the remaining empty object is open.
  if (emptyObjectIsOpen(out)) out.additionalProperties = true
  return out
}

const TOOL_NAME = /^[A-Za-z0-9_.:-]+$/
const WEB_FETCH_TYPE = /^web_fetch(?:_\d{8}|_latest)?$/

function agyInputSchema(rawSchema) {
  const inputSchema = ensureGeminiArrayItems(sanitizeInputSchema(expandToolSchema(rawSchema)))
  // agy adds a required toolSummary to every tool it loads, and strips it
  // before the call: one the caller already requires would be twice
  if (Array.isArray(inputSchema.required)) inputSchema.required = inputSchema.required.filter((k) => k !== "toolSummary")
  if (inputSchema.type === undefined) inputSchema.type = "object"
  return inputSchema
}

const listed = (tools) => fitTools(shortenTools(tools).map(noted)).map(noted)

function chatChoiceOf(toolChoice) {
  if (toolChoice === undefined || toolChoice === null) return { type: "auto" }
  if (toolChoice === "none" || toolChoice === "auto" || toolChoice === "required") {
    return { type: toolChoice === "required" ? "any" : toolChoice }
  }
  if (!toolChoice || typeof toolChoice !== "object" || Array.isArray(toolChoice)) {
    throw badRequest("tool_choice must be a string or an object")
  }
  if (toolChoice.type === "none" || toolChoice.type === "auto") return { type: toolChoice.type }
  if (toolChoice.type === "required") return { type: "any" }
  if (toolChoice.type === "function") {
    const name = toolChoice.function?.name ?? toolChoice.name
    if (typeof name !== "string" || !TOOL_NAME.test(name)) throw badRequest("tool_choice.function must name a valid tool")
    return { type: "tool", name }
  }
  throw badRequest("tool_choice has an unknown type")
}

// chatCatalogOf is the Chat route's tools as MCP tools, and the force hint
// for tool_choice required or a named function. A tool agy can't be given
// (no name, a name used twice, a schema that isn't an object) is refused,
// never dropped. A name too long for agy's functions goes under a short one
// (tool-names.mjs), with `client`, the name the conversation knows, beside it.
export function chatCatalogOf(body) {
  const choice = chatChoiceOf(body?.tool_choice)
  const list = body?.tools
  if (!Array.isArray(list) || !list.length) {
    if (choice.type === "tool") throw refuse(`tool_choice names ${choice.name}, which the request doesn't declare`)
    if (choice.type === "any") throw refuse("tool_choice required requires at least one declared tool")
    return { tools: [], forced: null }
  }
  const selected = choice.type === "tool" ? choice.name : null
  const seen = new Set()
  const tools = []
  for (const entry of list) {
    if (entry?.type && entry.type !== "function") throw unfit(`agy-tui offers function tools only; the request has a ${entry.type} tool`)
    const fn = entry?.function ?? entry
    const name = fn?.name
    if (typeof name !== "string" || !TOOL_NAME.test(name)) throw refuse(`a tool without a valid name${typeof name === "string" ? ` (${JSON.stringify(name.slice(0, 80))})` : ""}`)
    if (seen.has(name)) throw refuse(`the tool ${name} is declared twice`)
    seen.add(name)
    if (selected && name !== selected) continue
    const raw = fn.parameters ?? { type: "object", properties: {} }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw refuse(`the tool ${name} has a schema that isn't an object`)
    const inputSchema = agyInputSchema(raw)
    if (choice.type !== "none") {
      tools.push({ name, description: typeof fn.description === "string" ? fn.description : "", inputSchema })
    }
  }
  if (selected && !tools.length) throw refuse(`tool_choice names ${selected}, which the request doesn't declare`)
  if (choice.type === "none") return { tools: [], forced: null }
  const forced = choice.type === "any"
    ? { mode: "any" }
    : choice.type === "tool" ? { mode: "tool", name: selected } : null
  return { tools: listed(tools), forced }
}

export function mcpToolsOf(body) {
  return chatCatalogOf(body).tools
}

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
}

function toolChoiceOf(toolChoice) {
  if (toolChoice === undefined || toolChoice === null) return { type: "auto" }
  if (!toolChoice || typeof toolChoice !== "object" || Array.isArray(toolChoice)) {
    throw badRequest("tool_choice must be an object")
  }
  const { type, name, disable_parallel_tool_use: noParallel } = toolChoice
  if (!["auto", "none", "any", "tool"].includes(type)) throw badRequest("tool_choice has an unknown type")
  if (noParallel !== undefined && typeof noParallel !== "boolean") throw badRequest("tool_choice.disable_parallel_tool_use must be a boolean")
  if (type === "tool" && (typeof name !== "string" || !TOOL_NAME.test(name))) throw badRequest("tool_choice.tool must name a valid tool")
  const choice = { type }
  if (type === "tool") choice.name = name
  if (noParallel === true) choice.disable_parallel_tool_use = true
  return choice
}

function policyKeyOf(internal, choice, parallel, forced) {
  const tools = internal
    .map(({ name, helperName, description, schema }) => ({ name, helperName, description, schema }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const payload = canonical({ version: "tools-2", tools, choice, parallel, forced })
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

function messagesTools(rawTools, { hostedFetch = false } = {}) {
  if (rawTools === undefined || rawTools === null) {
    return { tools: [], hostedFetchDeclared: false, hostedNames: new Set() }
  }
  if (!Array.isArray(rawTools)) throw badRequest("tools must be an array")
  if (!rawTools.length) return { tools: [], hostedFetchDeclared: false, hostedNames: new Set() }
  const seen = new Set()
  const tools = []
  const hostedNames = new Set()
  let hostedFetchDeclared = false
  for (const entry of rawTools) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw badRequest("a tool must be an object")
    const type = entry.type

    if (typeof type === "string" && type.startsWith("web_fetch")) {
      if (!WEB_FETCH_TYPE.test(type) || entry.input_schema) {
        throw shapeRefusal(`agy-tui cannot offer the tool (${type})`)
      }
      const name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : "web_fetch"
      if (!TOOL_NAME.test(name)) {
        throw badRequest(`a tool without a valid name${typeof entry.name === "string" ? ` (${JSON.stringify(entry.name.slice(0, 80))})` : ""}`)
      }
      if (seen.has(name)) throw badRequest(`the tool ${name} is declared twice`)
      seen.add(name)
      if (!hostedFetch) {
        throw shapeRefusal(`the hosted tool ${name} (${type}) needs agy-tui's native web fetch option`)
      }
      hostedFetchDeclared = true
      hostedNames.add(name)
      continue
    }

    const defined = type === undefined || type === "custom" ? null : anthropicDefinedTool(entry)
    if (type !== undefined && type !== "custom" && !defined) {
      const kind = typeof type === "string" && type ? ` (${type})` : ""
      throw shapeRefusal(`agy-tui cannot offer the tool${kind}`)
    }

    const name = defined ? defined.name : entry.name
    if (typeof name !== "string" || !TOOL_NAME.test(name)) {
      throw badRequest(`a tool without a valid name${typeof name === "string" ? ` (${JSON.stringify(name.slice(0, 80))})` : ""}`)
    }
    if (seen.has(name)) throw badRequest(`the tool ${name} is declared twice`)
    seen.add(name)

    const raw = defined ? defined.input_schema : entry.input_schema ?? { type: "object", properties: {} }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw badRequest(`the tool ${name} has a schema that isn't an object`)
    const description = defined
      ? defined.description
      : typeof entry.description === "string" ? entry.description : ""
    tools.push({ name, description, inputSchema: agyInputSchema(raw) })
  }
  return { tools: listed(tools), hostedFetchDeclared, hostedNames }
}

// catalog is the Messages route's tools as agy's MCP tools, with the names
// the client knows beside agy's short ones and a digest of everything that
// makes the catalog a different tool policy for a parked turn.
export function catalog(rawTools, toolChoice, parallel = true, { hostedFetch = false } = {}) {
  const choice = toolChoiceOf(toolChoice)
  const useParallel = Boolean(parallel) && choice.disable_parallel_tool_use !== true
  const parsed = messagesTools(rawTools, { hostedFetch })
  const tools = parsed.tools
  if (choice.type === "any" && !tools.length && !parsed.hostedFetchDeclared) {
    throw badRequest("tool_choice any requires at least one declared tool")
  }
  if (choice.type === "tool" &&
      !parsed.hostedNames.has(choice.name) &&
      !tools.some((tool) => (tool.client ?? tool.name) === choice.name)) {
    throw badRequest(`tool_choice names ${choice.name}, which the request doesn't declare`)
  }

  let forced = null
  if (choice.type === "any") forced = { mode: "any" }
  if (choice.type === "tool") forced = { mode: "tool", name: choice.name }
  const offeredTools = choice.type === "none"
    ? []
    : choice.type === "tool" ? tools.filter((tool) => (tool.client ?? tool.name) === choice.name) : tools
  const internal = offeredTools.map((tool) => ({
    name: tool.client ?? tool.name,
    helperName: tool.name,
    description: typeof tool.description === "string" ? tool.description : "",
    schema: tool.inputSchema,
  }))
  const nameMap = {
    toHelper: new Map(internal.map((tool) => [tool.name, tool.helperName])),
    toWire: new Map(internal.map((tool) => [tool.helperName, tool.name])),
  }
  const policyChoice = { type: choice.type }
  if (choice.type === "tool") policyChoice.name = choice.name
  return {
    internal,
    helper: offered(offeredTools),
    nameMap,
    policyKey: policyKeyOf(internal, policyChoice, useParallel, forced),
    forced,
    hostedFetchDeclared: parsed.hostedFetchDeclared,
  }
}
