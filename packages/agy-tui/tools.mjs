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
import { expandToolSchema, hintJSON } from "./tool-schema.mjs"
import { noted, shortenTools } from "./tool-names.mjs"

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

const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"])
const normalizeSchemaType = (item) => typeof item === "string" && SCHEMA_TYPES.has(item.toLowerCase()) ? item.toLowerCase() : item
const NON_NEGATIVE_INT_KEYWORDS = [
  "minLength", "maxLength", "minItems", "maxItems",
  "minProperties", "maxProperties", "minContains", "maxContains",
]
const NUMBER_KEYWORDS = [
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
]
const DECIMAL_RE = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/

function coerceNonNegativeInt(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) {
    const n = Number(value)
    return Number.isSafeInteger(n) && n >= 0 ? n : null
  }
  return null
}

function coerceFiniteNumber(value, positiveOnly = false) {
  let n
  if (typeof value === "number") n = value
  else if (typeof value === "string" && DECIMAL_RE.test(value)) n = Number(value)
  else return null
  if (!Number.isFinite(n)) return null
  if (positiveOnly && n <= 0) return null
  return n
}

// Sanitize JSON Schema constructs that agy's ACP -> Google Code Assist translator
// converts into invalid Schema protos (e.g. union types leaving stale array/object
// keywords, non-string/empty enum entries producing `enum[0]: cannot be empty`, or
// Gemini proto3 int64 stringified numeric bounds rejected by agy's Draft 2020-12 validator).
function sanitizeInputSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema
  const out = { ...schema }

  if (typeof out.type === "string") {
    out.type = normalizeSchemaType(out.type)
  } else if (Array.isArray(out.type)) {
    const types = out.type.filter((item) => typeof item === "string").map(normalizeSchemaType)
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
    } else if (nullable) {
      out.type = ["null"]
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
    delete out.minContains
    delete out.maxContains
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

  for (const key of NON_NEGATIVE_INT_KEYWORDS) {
    if (out[key] === undefined) continue
    const n = coerceNonNegativeInt(out[key])
    if (n !== null) out[key] = n
    else delete out[key]
  }
  for (const key of NUMBER_KEYWORDS) {
    if (out[key] === undefined) continue
    const rawVal = out[key]
    const n = coerceFiniteNumber(rawVal, key === "multipleOf")
    if (n !== null) {
      out[key] = n
    } else {
      if (key === "exclusiveMinimum" && rawVal === true && typeof out.minimum === "number") {
        appendSchemaHint(out, `Must be > ${out.minimum}`)
      } else if (key === "exclusiveMaximum" && rawVal === true && typeof out.maximum === "number") {
        appendSchemaHint(out, `Must be < ${out.maximum}`)
      }
      delete out[key]
    }
  }

  if (Array.isArray(out.enum)) {
    const invalidEnum = out.enum.length === 0 ||
      (resolvedType && resolvedType !== "string") ||
      out.enum.some((item) => typeof item !== "string" || item.length === 0)
    if (invalidEnum) {
      if (out.enum.length) {
        appendSchemaHint(out, `Allowed values: ${out.enum.map((item) => hintJSON(item)).join(", ")}`)
      }
      delete out.enum
    }
  }

  if (out.const !== undefined && (typeof out.const !== "string" || out.const.length === 0 || (resolvedType && resolvedType !== "string"))) {
    appendSchemaHint(out, `Must equal: ${hintJSON(out.const)}`)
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

export function isHostedSearchTool(entry) {
  return typeof entry?.type === "string" && entry.type.startsWith("web_search")
}

// The names a list of sites goes under in the vendors' web search tools:
// Anthropic's, OpenAI's (in filters), xAI's, OpenRouter's, Perplexity's.
const SITE_LISTS = new Set(["allowed_domains", "blocked_domains", "excluded_domains", "include_domains", "exclude_domains", "search_domain_filter", "excludeDomains"])

// heldToSites is whether a hosted web search is held to some sites or kept
// off some (plugins#3224). agy's search_web searches the whole web and has no
// setting for it, so such a search is left out.
export function heldToSites(said, depth = 0) {
  if (!said || typeof said !== "object" || depth > 3) return false
  return Object.entries(said).some(([name, v]) => {
    if (!SITE_LISTS.has(name)) return heldToSites(v, depth + 1)
    return Array.isArray(v) ? v.some((s) => String(s ?? "").trim()) : v != null && v !== ""
  })
}

const hostedSearchHeld = (body) => Array.isArray(body?.tools) && body.tools.some((t) => isHostedSearchTool(t) && heldToSites(t))

// chatRequestsSearch says whether a Chat Completions request asks for web
// search via web_search_options or a hosted web_search* tool (honoring
// tool_choice "none" or a tool_choice forcing a specific function tool), one
// agy's search_web may answer (heldToSites).
// Function tools are never treated as hosted search.
export function chatRequestsSearch(body) {
  if (!body || typeof body !== "object") return false
  const choice = body.tool_choice
  if (choice === "none" || choice?.type === "none" || choice?.type === "function") return false
  if (heldToSites(body.web_search_options) || hostedSearchHeld(body)) return false
  if (body.web_search_options != null && typeof body.web_search_options === "object") return true
  if (Array.isArray(body.tools) && body.tools.some(isHostedSearchTool)) return true
  return false
}

// mcpToolsOf is the body's tools as MCP tools; none when it declares none
// or turns them off (tool_choice "none"). A tool_choice naming one function
// offers only that one. A tool agy can't be given (no name, a name used
// twice, a schema that isn't an object) is refused, never dropped. When
// nativeSearch is true, hosted web_search* entries are skipped (served by
// agy's own search_web instead of MCP), and a tool_choice forcing hosted
// web_search* offers no function tools; so too, whatever nativeSearch is,
// when one is held to sites (heldToSites), which nothing serves. A name too long for agy's functions
// goes under a short one (tool-names.mjs), with `client`, the name the
// conversation knows, beside it.
export function mcpToolsOf(body, { nativeSearch = false } = {}) {
  const list = body?.tools
  if (!Array.isArray(list) || !list.length) return []
  const choice = body.tool_choice
  if (choice === "none" || choice?.type === "none") return []
  const passSearch = nativeSearch || hostedSearchHeld(body)
  if (passSearch && isHostedSearchTool(choice)) return []
  const selected = choice?.type === "function" ? choice.function?.name ?? choice.name : null
  const seen = new Set()
  const tools = []
  for (const entry of list) {
    if (passSearch && isHostedSearchTool(entry)) continue
    if (entry?.type && entry.type !== "function") throw unfit(`agy-tui offers function tools only; the request has a ${entry.type} tool`)
    const fn = entry?.function ?? entry
    const name = fn?.name
    if (typeof name !== "string" || !/^[A-Za-z0-9_.:-]+$/.test(name)) throw refuse(`a tool without a valid name${typeof name === "string" ? ` (${JSON.stringify(name.slice(0, 80))})` : ""}`)
    if (seen.has(name)) throw refuse(`the tool ${name} is declared twice`)
    seen.add(name)
    if (selected && name !== selected) continue
    const raw = fn.parameters ?? { type: "object", properties: {} }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw refuse(`the tool ${name} has a schema that isn't an object`)
    const inputSchema = ensureGeminiArrayItems(sanitizeInputSchema(expandToolSchema(raw)))
    // A caller that listed toolSummary in required (even without a properties
    // entry) expects toolSummary back on calls; keep properties.toolSummary so
    // agy-tui always restores it while still stripping it from required below.
    if (Array.isArray(raw.required) && raw.required.includes("toolSummary")) {
      const props = plainSchemaMap(inputSchema.properties) ? inputSchema.properties : {}
      if (!Object.hasOwn(props, "toolSummary")) inputSchema.properties = { ...props, toolSummary: { type: "string" } }
    }
    // agy adds a required toolSummary to every tool it loads, and strips it
    // before the call: one the caller already requires would be twice
    if (Array.isArray(inputSchema.required)) inputSchema.required = inputSchema.required.filter((k) => k !== "toolSummary")
    if (inputSchema.type === undefined) inputSchema.type = "object"
    tools.push({ name, description: typeof fn.description === "string" ? fn.description : "", inputSchema })
  }
  if (selected && !tools.length) throw refuse(`tool_choice names ${selected}, which the request doesn't declare`)
  return fitTools(shortenTools(tools).map(noted)).map(noted)
}
