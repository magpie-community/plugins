// Open Design (open-design.ai) Cloud, as its own CLI signs in to it: the
// sign-in is a device authorization at the Vela control plane
// (amr-api.open-design.ai), which answers with two keys — a control key
// (vela_ctrl_…) for the account's plan and its Design Plan allowance, and a
// runtime key (sk-amr-…) that the model plane (amr-link.open-design.ai)
// takes. Model requests go there at the runtime key, on each model's own API
// (WIRE below) or any other of the three amr-link serves it on;
// the model list, the plan and the 5-hour and 7-day allowance windows all
// come from the control plane.
//
// Not to be confused with the OpenDesign desktop app on this machine: it
// keeps its own sign-in in ~/.amr/config.json, a different (machine-issued)
// pair of keys, and this plugin never touches it.

import { homedir, hostname } from "node:os"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// JSON modules have a default export only, in Bun as in Node
import pkg from "./package.json" with { type: "json" }

import { MODELS } from "./models.mjs"
import { RATES } from "./rates.mjs"
import {
  handleImageFetch,
  imageCatalogFor,
  imageConfigModels,
  denyImageCatalog,
  hasImageCatalog,
  imageModels,
  imagePath,
  isImageRow,
  IMAGE_MODELS,
  learnImageCatalog,
} from "./image.mjs"
import { handleVideoFetch, videoConfigModels, videoModels, videoPath, withFallbackVideos, workspaceHeaders } from "./video.mjs"

const ID = "opendesign"
const CONTROL = "https://amr-api.open-design.ai"
const LINK = "https://amr-link.open-design.ai/v1"
const MEDIA = "https://amr-link.open-design.ai/api/v1/media"
// WHICH API each model is asked on: magpie reads the protocol off the AI SDK
// package a model declares (its api.npm) — "@ai-sdk/openai" is the Responses
// API, "@ai-sdk/anthropic" Anthropic's messages, the compatible package chat
// completions. amr-link answers thinking on a different one per model
// (sryimnoob123's measurements, plugins#141: a streaming request to each model
// on each of the three): chat completions carries the thinking of ten of the
// eleven; deepseek-v4-pro and claude-haiku-5.5 think longer on Responses, and
// glm-5.3-flash only thinks on Anthropic's messages among the two others.
const WIRE = {
  chat: "@ai-sdk/openai-compatible",
  responses: "@ai-sdk/openai",
  anthropic: "@ai-sdk/anthropic",
}
const MODEL_WIRE = {
  "claude-haiku-5.5": "responses",
  "deepseek-v4-pro": "responses",
  "glm-5.3-flash": "anthropic",
}
const wireOf = (id) => WIRE[MODEL_WIRE[id]] ?? WIRE.chat
// alsoOf are the two APIs besides its own a model is served on (below),
// which magpie relays a client's request to as it was sent rather than
// translating it to the declared one (m.also; gaubeebangeel on X:
// OpenDesign's Anthropic request to a chat model went as chat completions)
const alsoOf = (id) => Object.values(WIRE).filter((w) => w !== wireOf(id))
// The API a model is declared on is only its default: amr-link serves
// every model on all three (keyblues, plugins#888: each of the fourteen
// answered on chat completions and Responses at /v1 and on Anthropic's
// messages at the bare host, which the AI SDK asks at /v1/messages). A
// request can reach the plugin on another API than the declared one — magpie
// sends it there when the model is set to be asked on it — and the key
// rides as that API takes it, not as the declared package sends it: the
// host signs with the declared package's header (x-api-key for
// @ai-sdk/anthropic, Bearer for the others), so a chat model asked on
// /messages went with a Bearer and glm-5.3-flash asked on /chat/completions
// with an x-api-key. signFor reads the API off the request's path.
const MESSAGES = /\/messages(\/count_tokens)?\/?$/
// BILLING_LINE is Claude Code's billing line, which opens its system prompt
// (a block of its own, or the head of one): "x-anthropic-billing-header:
// cc_version=…; cc_entrypoint=…; cch=…;", and with a first-party base URL
// also cc_prompt_id, cc_prompt_index and cc_turn_index. It is for Anthropic,
// and cch and the turn's fields change every turn (#1782, as kiro's #1774).
const BILLING_LINE = /^x-anthropic-billing-header:[^\n]*(?:\n|$)/
const BILLING_MARK = "x-anthropic-billing-header:"
// MODEL_API are the paths a model is asked at, on any of the three APIs
const MODEL_API = /\/(messages(\/count_tokens)?|responses|chat\/completions)\/?$/

// bareContent is a message's content (a string or a list of parts) without
// the billing line at its head: a part that was only the line goes, and one
// with text after it keeps that text and its other fields, its cache mark
// among them. It is the same value when there was no line.
function bareContent(c) {
  if (typeof c === "string") return c.replace(BILLING_LINE, "")
  if (!Array.isArray(c)) return c
  let changed = false
  const out = c.flatMap((p) => {
    if (typeof p?.text !== "string" || !BILLING_LINE.test(p.text)) return [p]
    changed = true
    const rest = p.text.replace(BILLING_LINE, "")
    return rest ? [{ ...p, text: rest }] : []
  })
  return changed ? out : c
}
const isEmpty = (c) => c === "" || (Array.isArray(c) && !c.length)

// withoutBillingLine is a request body without Claude Code's billing line at
// the head of its instructions, on each API a model is asked on: Anthropic's
// messages (system), Responses (instructions, and input's system and
// developer messages) and chat completions (messages' system and developer
// messages). The upstream reads the instructions first, so with the line
// there every turn's request differed from its first characters on and the
// upstream's prefix cache missed on every call. The product's own clients
// send nothing like it. A mention of it anywhere but the head of a block is
// the caller's text and stays. The body is the same object when it had no
// such line.
function withoutBillingLine(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  let out = body
  const put = (k, v) => {
    if (v === body[k]) return
    if (out === body) out = { ...body }
    if (isEmpty(v)) delete out[k]
    else out[k] = v
  }
  if (body.system !== undefined) put("system", bareContent(body.system))
  if (typeof body.instructions === "string") put("instructions", bareContent(body.instructions))
  for (const k of ["messages", "input"]) {
    if (!Array.isArray(body[k])) continue
    let changed = false
    const list = body[k].flatMap((m) => {
      if (m?.role !== "system" && m?.role !== "developer") return [m]
      const c = bareContent(m.content)
      if (c === m.content) return [m]
      changed = true
      return isEmpty(c) ? [] : [{ ...m, content: c }]
    })
    if (!changed) continue
    if (out === body) out = { ...body }
    out[k] = list
  }
  return out
}

// amr-link's chat completions turn away shapes every other vendor takes, with
// a 400 "[code=upstream_error] The request could not be completed." that
// names no field (plugins#2330, pcc-258's measurements on
// deepseek-v4.1-flash-eco: each shape refused as sent, answered once
// repaired). An MCP-rich client (Antigravity) sends its whole tool set every
// turn, so one tool with no parameters, or two servers' tools of one name,
// ended every turn at this account:
//
//   - a tool whose parameters are missing, null or {}; a root with
//     properties and no type; a type word in upper case anywhere
//     ("OBJECT", "STRING"); a root that is a union (oneOf / anyOf) with no
//     type; two tools of one name;
//   - response_format {"type":"json_object"}, streamed or not, while
//     json_schema is answered;
//   - a message whose content is [] or only empty text parts, and a user
//     message whose content is "" (a tool message's "" is answered).
//
// chatShaped repairs each the way the request still means the same thing: a
// tool with no parameters takes none ({"type":"object","properties":{}}), a
// root that says no type is an object's (a tool's arguments are always one,
// as Chat Completions says), type words go in lower case, a root union of
// objects is one object with every branch's properties and the properties
// all of them require, a second tool of a name already given is left out
// (the caller can't tell the two apart in a call either), json_object is
// asked as json_schema of any object, an empty text part is left out, and a
// message with nothing left in it is left out, or "" for an assistant's or a
// tool's. Nested unions and nested type lists are answered and stay as
// given. A root of another type (string, array, ["string","null"]) has
// nothing it could be sent as that means the same, so it goes as given and
// its 400 fails over (relayUpstreamFailed). Only Chat Completions was
// measured; Responses and Anthropic's messages go as they came.
const CHAT = /\/chat\/completions\/?$/
// CHAT_SHAPE is a look, before parsing, for what chatShaped could repair
const CHAT_SHAPE = /"tools"\s*:|"json_object"|"content"\s*:\s*(?:""|\[\s*\])|"text"\s*:\s*""/
const plainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v)
// the keywords whose value is one schema, or (items) a list of them
const ONE_SCHEMA = ["items", "additionalItems", "additionalProperties", "unevaluatedItems", "unevaluatedProperties", "contains", "propertyNames", "not", "if", "then", "else"]
const SCHEMA_LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"]
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]

// lowerTypes is a schema with every type word in lower case, at every depth;
// the same value when it had none in upper case. A property named "type" is
// a schema of its own, and enum, const and default values are data, never
// changed.
function lowerTypes(s) {
  if (Array.isArray(s)) {
    let changed = false
    const out = s.map((x) => {
      const y = lowerTypes(x)
      if (y !== x) changed = true
      return y
    })
    return changed ? out : s
  }
  if (!plainObject(s)) return s
  let out = s
  const put = (k, v) => {
    if (v === s[k]) return
    if (out === s) out = { ...s }
    out[k] = v
  }
  if (typeof s.type === "string") put("type", s.type.toLowerCase())
  else if (Array.isArray(s.type) && s.type.every((t) => typeof t === "string") && s.type.some((t) => t !== t.toLowerCase())) put("type", s.type.map((t) => t.toLowerCase()))
  for (const k of [...ONE_SCHEMA, ...SCHEMA_LISTS]) if (k in s) put(k, lowerTypes(s[k]))
  for (const k of SCHEMA_MAPS) {
    if (!plainObject(s[k])) continue
    let changed = false
    const map = {}
    for (const [name, sub] of Object.entries(s[k])) {
      map[name] = lowerTypes(sub)
      if (map[name] !== sub) changed = true
    }
    if (changed) put(k, map)
  }
  return out
}

// isObjectSchema is a schema of an object: type "object", or properties and
// no type
const isObjectSchema = (b) => plainObject(b) && (b.type === "object" || (b.type === undefined && plainObject(b.properties))) && (b.properties === undefined || plainObject(b.properties))

// unionOfObjects is a root union whose every branch is an object's as one
// object: every branch's properties (a property two branches give
// differently is either), required where every branch requires it, and the
// root's other words (description, $defs) as they were. Undefined when a
// branch isn't an object's ($ref, another type) or the root has both
// unions.
function unionOfObjects(r) {
  if (r.anyOf && r.oneOf) return undefined
  const key = r.anyOf ? "anyOf" : "oneOf"
  const branches = r[key]
  if (!Array.isArray(branches) || !branches.length || !branches.every(isObjectSchema)) return undefined
  const given = new Map()
  for (const b of branches)
    for (const [name, sub] of Object.entries(b.properties ?? {})) {
      const list = given.get(name) ?? []
      if (!list.some((x) => JSON.stringify(x) === JSON.stringify(sub))) list.push(sub)
      given.set(name, list)
    }
  const properties = {}
  for (const [name, list] of given) properties[name] = list.length === 1 ? list[0] : { anyOf: list }
  const required = branches.map((b) => (Array.isArray(b.required) ? b.required : [])).reduce((a, b) => a.filter((n) => b.includes(n)))
  const { [key]: _, ...rest } = r
  return { ...rest, type: "object", properties, ...(required.length ? { required } : {}) }
}

// toolSchema is a tool's parameters as amr-link takes them (above); the same
// value when they need nothing
function toolSchema(s) {
  if (!plainObject(s) || !Object.keys(s).length) return { type: "object", properties: {} }
  let r = lowerTypes(s)
  if (r.type === undefined && r.properties === undefined && (r.anyOf || r.oneOf)) return unionOfObjects(r) ?? r
  if (r.type === undefined) r = { type: "object", ...r }
  else if (Array.isArray(r.type) && r.type.includes("object") && r.type.every((t) => t === "object" || t === "null")) r = { ...r, type: "object" }
  if (r.type === "object" && r.properties === undefined) r = { ...r, properties: {} }
  return r
}

// chatTools is a request's tools with their parameters repaired and a
// second tool of a name already given left out; the same list when none
// needed it
function chatTools(list) {
  let changed = false
  const seen = new Set()
  const out = []
  for (const t of list) {
    const fn = plainObject(t) ? t.function : undefined
    if (!plainObject(fn) || typeof fn.name !== "string") {
      out.push(t)
      continue
    }
    if (seen.has(fn.name)) {
      changed = true
      continue
    }
    seen.add(fn.name)
    const parameters = toolSchema(fn.parameters)
    if (parameters === fn.parameters) {
      out.push(t)
      continue
    }
    changed = true
    out.push({ ...t, function: { ...fn, parameters } })
  }
  return changed ? out : list
}

// filledMessages are a request's messages with no empty text part, and none
// with nothing in it but an assistant's or a tool's, which say ""; the same
// list when none needed it
function filledMessages(list) {
  let changed = false
  const out = []
  for (const m of list) {
    if (!plainObject(m)) {
      out.push(m)
      continue
    }
    let c = m.content
    if (Array.isArray(c) && c.some((p) => plainObject(p) && p.type === "text" && p.text === "")) c = c.filter((p) => !(plainObject(p) && p.type === "text" && p.text === ""))
    if (isEmpty(c)) {
      if (m.role !== "assistant" && m.role !== "tool") {
        changed = true
        continue
      }
      c = ""
    }
    if (c === m.content) {
      out.push(m)
      continue
    }
    changed = true
    out.push({ ...m, content: c })
  }
  return changed ? out : list
}

// JSON_OBJECT is response_format's json_object as amr-link answers it: a
// json_schema of any object
const JSON_OBJECT = { type: "json_schema", json_schema: { name: "response", schema: { type: "object" } } }

// chatShaped is a chat completions body as amr-link takes it (above); the
// same object when it needed nothing
function chatShaped(body) {
  if (!plainObject(body)) return body
  let out = body
  const put = (k, v) => {
    if (v === body[k]) return
    if (out === body) out = { ...body }
    out[k] = v
  }
  if (Array.isArray(body.tools)) put("tools", chatTools(body.tools))
  if (body.response_format?.type === "json_object") put("response_format", JSON_OBJECT)
  if (Array.isArray(body.messages)) put("messages", filledMessages(body.messages))
  return out
}

// bodyToSend is the body of a request to a model as it goes to amr-link:
// without Claude Code's billing line (withoutBillingLine), and on chat
// completions in the shape amr-link takes (chatShaped). Undefined when it
// goes as it came: not a model's API, not JSON, or nothing to change.
async function bodyToSend(input, init = {}) {
  const req = input instanceof Request ? input : null
  let path = ""
  try {
    path = new URL(req ? req.url : String(input)).pathname
  } catch {}
  if (!MODEL_API.test(path)) return undefined
  let text = init.body ?? (req && req.method !== "GET" && req.method !== "HEAD" ? await req.clone().text() : undefined)
  if (text instanceof ArrayBuffer || ArrayBuffer.isView(text)) text = new TextDecoder().decode(text)
  if (typeof text !== "string") return undefined
  const billing = text.includes(BILLING_MARK)
  const shape = CHAT.test(path) && CHAT_SHAPE.test(text)
  if (!billing && !shape) return undefined
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  let out = billing ? withoutBillingLine(body) : body
  if (shape) out = chatShaped(out)
  return out === body ? undefined : JSON.stringify(out)
}

// relayUpstreamFailed tells magpie that a 400 was the relay's failure, not
// the request's. amr-link answers a request it, or the vendor behind it,
// turned away with `400 "[code=upstream_error]"`; magpie read that as the
// request's own shape, so a routing group ended at this account while its
// next members were never asked (#5219: Open Design's plan models answered
// 52 requests that way in one day, every one ending the turn). The header is
// magpie's own (provider.ShapeRefusedHeader): the group's next member is
// asked once and this account doesn't rest, as for a relay's own "Upstream
// request failed". It goes no further than magpie.
async function relayUpstreamFailed(res) {
  if (res.status !== 400 || !res.body) return res
  const text = await res.clone().text().catch(() => "")
  if (!text.includes("[code=upstream_error]")) return res
  const out = new Headers(res.headers)
  out.delete("content-length")
  out.delete("content-encoding")
  out.set("X-Magpie-Shape-Refused", "1")
  return new Response(text, { status: res.status, statusText: res.statusText, headers: out })
}

const signFor = (key, workspace = "") => async (input, init = {}) => {
  const req = input instanceof Request ? input : null
  const url = req ? req.url : String(input)
  if (videoPath(url)) {
    const signal = init.signal ?? req?.signal
    if (signal?.aborted) throw signal.reason ?? new Error("The operation was aborted")
    let body = init.body
    if (body === undefined && req && req.method !== "GET" && req.method !== "HEAD") body = Buffer.from(await req.clone().arrayBuffer())
    const media = await handleVideoFetch(url, {
      method: init.method ?? req?.method ?? "GET",
      body,
      headers: init.headers ?? req?.headers,
      signal,
    }, { key, workspace, idempotencyKey: new Headers(init.headers ?? req?.headers).get("idempotency-key") ?? undefined })
    if (media) return media
  }
  if (imagePath(url)) {
    const signal = init.signal ?? req?.signal
    if (signal?.aborted) throw signal.reason ?? new Error("The operation was aborted")
    let body = init.body
    if (body === undefined && req && req.method !== "GET" && req.method !== "HEAD") body = req.clone().body
    const media = await handleImageFetch(url, {
      method: init.method ?? req?.method ?? "GET",
      body,
      headers: init.headers ?? req?.headers,
      signal,
    }, { key, workspace, idempotencyKey: new Headers(init.headers ?? req?.headers).get("idempotency-key") ?? undefined })
    if (media) return media
  }
  const h = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
  let path = ""
  try {
    path = new URL(url).pathname
  } catch {}
  if (MESSAGES.test(path)) {
    h.delete("authorization")
    h.set("x-api-key", key)
    if (!h.has("anthropic-version")) h.set("anthropic-version", "2023-06-01")
  } else {
    h.delete("x-api-key")
    h.set("authorization", `Bearer ${key}`)
  }
  // an account signed in to a chosen workspace is billed there; one signed in
  // with none sends whatever the caller sent, as before
  for (const [name, value] of Object.entries(workspaceHeaders(workspace))) h.set(name, value)
  // a model's request without Claude Code's billing line, in the shape
  // amr-link takes (bodyToSend)
  const body = await bodyToSend(input, init)
  if (body !== undefined) h.delete("content-length")
  // the global fetch as it is when the request is sent: the host's own,
  // with its proxy and redirect rules, never one captured at load
  const res = await (body === undefined
    ? globalThis.fetch(input, { ...init, headers: h })
    : globalThis.fetch(url, { ...init, method: init.method ?? req?.method ?? "POST", signal: init.signal ?? req?.signal, headers: h, body }))
  if (!res.ok) return relayUpstreamFailed(res)
  if (!MESSAGES.test(path) || !res.body) return res
  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) return res
  const out = new Headers(res.headers)
  out.delete("content-length")
  out.delete("content-encoding")
  return new Response(plainThinkingSse(res.body), { status: res.status, statusText: res.statusText, headers: out })
}

// amr-link opens a thinking turn on Anthropic's messages with a
// `redacted_thinking` block and then streams `signature_delta` into it,
// which Claude Code reads as a malformed stream: it aborts the request (the
// routing log's 499/canceled) and re-asks without streaming, so a third of
// OpenDesign's requests died that way. A `signature_delta` is legal on a
// `thinking` block, so amr-link's block is renamed to that; its signature,
// like the plain-text `thinking_delta`s, goes through untouched, so the id
// amr-link gave the block is the one sent back on the next turn.
//
// Only amr-link's block is renamed. Anthropic's own `redacted_thinking`
// carries `data` and nothing else; amr-link's also carries `thinking` and
// `signature`. Every model is served on /messages, Claude's included, and a
// real redacted block must keep its encrypted `data` — renaming it would
// hand the next turn an empty thinking block with no encrypted reasoning.
//
// The rewrite is per event and incremental: an event split across chunks is
// held until its blank-line separator arrives, and every event it doesn't
// touch passes through byte for byte.
const isAmrRedacted = (b) => b?.type === "redacted_thinking" && typeof b.thinking === "string"

function plainThinkingSse(source) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ""

  const emit = (block, sep, controller) => {
    const lines = block.split("\n")
    const at = lines.findIndex((l) => l.startsWith("data:"))
    let ev
    if (at !== -1) {
      try {
        ev = JSON.parse(lines[at].replace(/^data: ?/, "").replace(/\r$/, ""))
      } catch {}
    }
    if (ev?.type === "content_block_start" && isAmrRedacted(ev.content_block)) {
      ev.content_block = { type: "thinking", thinking: "", signature: "" }
      // the line keeps its own terminator: a CRLF stream stays CRLF
      lines[at] = `data: ${JSON.stringify(ev)}${lines[at].endsWith("\r") ? "\r" : ""}`
      controller.enqueue(encoder.encode(lines.join("\n") + sep))
      return
    }
    controller.enqueue(encoder.encode(block + sep))
  }

  const drain = (controller) => {
    for (;;) {
      const lf = pending.indexOf("\n\n")
      const crlf = pending.indexOf("\r\n\r\n")
      const [at, sep] = crlf !== -1 && (lf === -1 || crlf < lf) ? [crlf, "\r\n\r\n"] : lf !== -1 ? [lf, "\n\n"] : [-1, ""]
      if (at === -1) return
      emit(pending.slice(0, at), sep, controller)
      pending = pending.slice(at + sep.length)
    }
  }

  return source.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true })
      drain(controller)
    },
    flush(controller) {
      pending += decoder.decode()
      drain(controller)
      if (pending) controller.enqueue(encoder.encode(pending))
    },
  }))
}

// the provider's own default: a model this plugin doesn't name is asked on
// chat completions, where ten of the eleven thought
const NPM = WIRE.chat
const SOURCE = "opencode-opendesign-auth/" + pkg.version // as the manifest has it
const CLI_VERSION = "0.1.4" // what the sign-in says it is, as the CLI does
const TIMEOUT = 20_000
const HOUR = 3600
const WEEK = 7 * 24 * HOUR

// The vendor's spending words as magpie's rate — the fallback only now: the
// plan's real deduction multipliers are the table rates.mjs holds, and the
// catalog's words disagree with it for most models. Its quality words say
// whether the model thinks before it answers.
const COST = { low: "x0.5", medium: "x1", high: "x2", very_high: "x4" }
const THINKING = { advanced: true, standard: false }

// rateOf is a model's quota multiplier as magpie reads a rate ("x0.5"): the
// plan's own multiplier when rates.mjs names the model, and its catalog cost
// word for one the table doesn't name yet.
const rateOf = (id, m) => {
  const named = RATES[id]
  return named === undefined ? COST[text(m?.cost)] : "x" + named
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : "")

// The runtime key rides model requests; the control key reads the plan. A
// pasted key is one or the other, so each reader takes what fits it.
const runtimeKeyOf = (a) => {
  const access = text(a?.access) || text(a?.key)
  return access.startsWith("vela_ctrl_") ? "" : access
}
const controlKeyOf = (a) => text(a?.control) || text(a?.metadata?.control) || (text(a?.key).startsWith("vela_ctrl_") ? text(a.key) : "")

// authOf keeps a successful sign-in the way magpie saves an oauth one: the
// two keys, the account they belong to, and refresh "" so one is stored.
// The keys don't expire, so there is nothing to renew.
function authOf(user, keys = {}) {
  const access = text(keys.runtimeKey) || text(user?.runtimeKey)
  const control = text(keys.controlKey) || text(user?.controlKey)
  if (!access || !control) return null
  const email = text(user?.email)
  const uid = text(user?.id) || text(user?.appUserId)
  return {
    type: "success",
    refresh: "",
    expires: 0,
    access,
    control,
    ...(email && { accountId: email, email }),
    ...(uid && { uid }),
  }
}

// pinOf is the workspace an account was signed in to, "" for an account
// that goes to its default one.
const pinOf = (a) => text(a?.workspace?.id)

// pinned is a sign-in kept for one workspace of the account (#2259): an
// account with plans in several workspaces signs in once per workspace, and
// each is an account of its own, named by the workspace beside the email, so
// magpie keeps them apart and can switch between them.
function pinned(auth, ws) {
  const who = text(auth.email) || text(auth.uid)
  return { ...auth, workspace: { id: ws.id, name: ws.name }, ...(who && { accountId: `${who} · ${ws.name || ws.id}` }) }
}

// chooseWorkspace finds the workspace a sign-in asked for among the
// account's own, by ID or by name, with case and spaces at the ends not
// counting. A name two workspaces share, or one the account doesn't have,
// says which there are, so the next try can name one.
async function chooseWorkspace(controlKey, wanted, { signal } = {}) {
  const r = await api(CONTROL, "/api/v1/workspaces", { key: controlKey, signal })
  if (!r.ok) throw new Error(`Open Design sign-in: the workspaces read answered ${r.status} (${said(r.body, "no reading")})`)
  if (!Array.isArray(r.body?.items)) throw new Error("Open Design sign-in: the workspaces list answered a shape this plugin does not know")
  const all = r.body.items
    .map((w) => ({ id: text(w?.workspaceId), name: text(w?.workspaceName) }))
    .filter((w) => w.id)
  const want = text(wanted).toLowerCase()
  const byId = all.filter((w) => w.id.toLowerCase() === want)
  const found = byId.length ? byId : all.filter((w) => w.name.toLowerCase() === want)
  if (found.length === 1) return found[0]
  const list = all.map((w) => (w.name ? `${w.name} (${w.id})` : w.id)).join(", ") || "none"
  if (found.length > 1) {
    throw new Error(`Open Design sign-in: more than one workspace is called "${text(wanted)}"; sign in again with its ID: ${list} · 有多个工作区叫这个名字，请用工作区 ID 重新登录：${list}`)
  }
  throw new Error(`Open Design sign-in: this account has no workspace "${text(wanted)}". Its workspaces: ${list} · 这个账号没有这个工作区，它的工作区有：${list}`)
}

// ---- HTTP --------------------------------------------------------------------

async function readJSON(res) {
  // an answer comes from the vendor and may be any size; one megabyte is far
  // past anything this plugin reads, and taking a larger one would stall the
  // host on a body it is going to discard
  if (Number(res.headers?.get?.("content-length") ?? 0) > MAX_BODY) {
    // the body is never read, so it is cancelled rather than left open: an
    // unread body keeps the connection out of the pool until it times out
    await res.body?.cancel?.().catch(() => {})
    return { __text: "" }
  }
  const raw = (await res.text().catch(() => "")).slice(0, MAX_BODY)
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return { __text: raw }
  }
}

// Both keys this plugin holds have a fixed prefix, so one the vendor reflects
// back — in an error body, in a message — is cut here. It is cut before the
// body is shortened, which would otherwise leave half a key that no longer
// matches the pattern and would go out as it is.
// The key's alphabet is not documented, so a charset that stops at the first
// unusual character leaves the rest of the credential in the message:
// `vela_ctrl_ab.cdSECRET` came out as `vela_ctrl_….cdSECRET`. Everything up to
// the next whitespace is cut instead. Cutting a trailing word is harmless;
// leaving half a key behind is not.
const KEY = /(vela_ctrl_|sk-amr-)\S+/g
const scrub = (s) => s.replace(KEY, (_, prefix) => `${prefix}…`)

// The control plane's business codes, as what they mean. The console shows a
// code alone; magpie shows this message, and a code is not a sentence.
const SAID_CODES = {
  subscription_inactive: ["the subscription is inactive", "订阅未生效"],
  reset_busy: ["another reset is already running", "另一笔重置正在进行"],
  reset_card_use_limit_reached: ["this reset card has reached its use limit", "这张重置卡已达到使用上限"],
}

// said() is the vendor's own words, never a page of HTML.
function said(body, fallback) {
  const raw = body?.error?.message ?? body?.message ?? body?.error ?? body?.__text
  const s = typeof raw === "string" ? scrub(raw.trim()) : ""
  if (!s || s.startsWith("<")) return fallback
  const code = Object.hasOwn(SAID_CODES, s) ? SAID_CODES[s] : null
  if (code) return `${code[0]} · ${code[1]} (${s})`
  return s.length > 300 ? s.slice(0, 300) + "…" : s
}

const MAX_BODY = 1 << 20

async function api(base, path, { key, body, method = "GET", signal, workspace = "" } = {}) {
  const headers = { accept: "application/json", "user-agent": SOURCE, ...workspaceHeaders(workspace) }
  if (key) headers.authorization = "Bearer " + key
  if (body !== undefined) headers["content-type"] = "application/json"
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(TIMEOUT),
  })
  return { status: res.status, ok: res.ok, body: await readJSON(res) }
}

// ---- the sign-in -------------------------------------------------------------

// startDevice opens a device authorization: a code, the page that approves
// it, and the secret the approval is polled with.
// host is this computer's name, as `vela login` sends it (os.Hostname());
// when it can't be read the CLI stops with "resolve hostname", and so does
// this, rather than send a name of its own.
async function startDevice({ signal, host = hostname } = {}) {
  let name = ""
  try { name = String(host() ?? "").trim() } catch {}
  if (!name) throw new Error("Open Design sign-in: this computer's name couldn't be read, and the sign-in sends it")
  const r = await api(CONTROL, "/api/v1/cli/device-authorizations", {
    method: "POST",
    body: { cliVersion: CLI_VERSION, host: name, profile: "prod" },
    signal,
  })
  const d = r.body
  if (!r.ok || !d?.deviceId || !d?.deviceSecret) {
    throw new Error(`Open Design sign-in: the control plane answered ${r.status} (${said(d, "no device authorization")})`)
  }
  return {
    deviceId: String(d.deviceId),
    deviceSecret: String(d.deviceSecret),
    userCode: text(d.userCode),
    url: text(d.activationUrl),
    interval: Number(d.pollIntervalSeconds) > 0 ? Number(d.pollIntervalSeconds) : 2,
    until: Date.parse(d.expiresAt ?? "") || Date.now() + 10 * 60_000,
  }
}

// waitForDevice polls until the page approves, giving the account's two
// keys; a code that runs out or is refused says so.
async function waitForDevice(d, { signal, sleep: nap = sleep } = {}) {
  for (;;) {
    if (signal?.aborted) throw new Error("Open Design sign-in: cancelled")
    if (Date.now() > d.until) throw new Error("Open Design sign-in: the code ran out before it was approved")
    await nap((d.interval ?? 2) * 1000)
    let r
    try {
      r = await api(CONTROL, `/api/v1/cli/device-authorizations/${encodeURIComponent(d.deviceId)}/token`, {
        method: "POST",
        body: { deviceSecret: d.deviceSecret },
        signal,
      })
    } catch {
      // a hiccup on the way to the approval is not the sign-in failing
      if (signal?.aborted) throw new Error("Open Design sign-in: cancelled")
      continue
    }
    const auth = authOf(r.body?.user, { controlKey: r.body?.controlKey, runtimeKey: r.body?.runtimeKey })
    if (auth) return auth
    const status = String(r.body?.status ?? "").toLowerCase()
    if (r.status === 404 || ["expired", "canceled", "cancelled", "denied", "rejected"].includes(status)) {
      throw new Error(`Open Design sign-in: the request was ${status || "not found"} — start again`)
    }
    if (r.status === 401) {
      const why = text(r.body?.error)
      throw new Error(`Open Design sign-in: ${why === "invalid_device_secret" ? "the code is no longer valid" : said(r.body, "the approval is no longer valid")} — start again`)
    }
    // pending, or an answer this plugin doesn't know: wait for the next poll
  }
}

// deviceSignIn is the account sign-in, for the account's default workspace
// or, when one is named, for that one (pinned).
async function deviceSignIn(wanted = "", { start = startDevice, wait = waitForDevice } = {}) {
  const d = await start()
  return {
    url: d.url,
    instructions: d.userCode
      ? `Approve the CLI sign-in on the page that opens (code ${d.userCode}). It finishes here by itself.`
      : "Approve the CLI sign-in on the page that opens. It finishes here by itself.",
    method: "auto",
    async callback() {
      try {
        const auth = await wait(d)
        if (!wanted) return auth
        return pinned(auth, await chooseWorkspace(auth.control, wanted))
      } catch (e) {
        return { type: "failed", error: scrub(String(e?.message ?? e)) }
      }
    },
  }
}

// ---- shaping the readings ----------------------------------------------------

// The workspace whose allowance is shown; a personal account has one.
// `selected` chooses the workspace the console's reset page acts on
// (`workspaceId`); the default keeps the app's active workspace for the
// allowance read (`activeWorkspaceId`), as it did before reset cards used it.
// An account signed in to a chosen workspace (pin) reads and acts on that
// one, whichever the console has selected.
async function workspaceOf(controlKey, { signal, selected = false, pin = "" } = {}) {
  const r = await api(CONTROL, "/api/v1/workspaces/current", { key: controlKey, signal, workspace: pin })
  if (!r.ok) throw new Error(`the workspaces read answered ${r.status} (${said(r.body, "unauthorized")})`)
  if (pin) return { id: pin, activeId: pin, selectedId: pin, tier: text(r.body?.personalMembershipTier) }
  const active = text(r.body?.activeWorkspaceId)
  const chosen = text(r.body?.workspaceId)
  const id = selected ? (chosen || active) : (active || chosen)
  if (!id) throw new Error("the account has no active workspace")
  return { id, activeId: active || chosen, selectedId: chosen || active, tier: text(r.body?.personalMembershipTier) }
}

// credits() shows the plan's credits short: whole below five figures, then
// thousands, then millions, as a plan's own card rounds them.
function credits(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return text(v)
  const whole = Math.round(n)
  const a = Math.abs(whole)
  if (a < 10_000) return String(whole)
  if (a < 1_000_000) {
    const k = whole / 1000
    return (Math.abs(k) >= 100 ? Math.round(k) : Math.round(k * 10) / 10) + "k"
  }
  return Math.round((whole / 1_000_000) * 10) / 10 + "M"
}

function usedPercent(used, limit) {
  const u = Number(used)
  const l = Number(limit)
  if (!Number.isFinite(u) || !Number.isFinite(l) || l <= 0) return null
  return Math.round(Math.max(0, (u / l) * 100) * 10) / 10
}

// The window's name as the vendor's card says it: hours under a day, days
// above, the week's as "7 days".
// the vendor names a window in English ("5 hours"), and the Chinese half of a
// message reads badly with it spliced in, so the name is translated for that
// half only. Anything unrecognised is passed through rather than invented.
function zhName(name) {
  const s = text(name)
  if (!s) return ""
  return s
    .replace(/\bdays?\b/gi, "天")
    .replace(/\bhours?\b/gi, "小时")
    .replace(/\bminutes?\b/gi, "分钟")
    .replace(/\bweeks?\b/gi, "周")
    .replace(/\bmonths?\b/gi, "个月")
}

function windowName(seconds) {
  const s = Number(seconds)
  if (!Number.isFinite(s) || s <= 0) return "Allowance"
  const says = (n, one, many) => `${n} ${n === 1 ? one : many}`
  if (s % WEEK === 0) return says((s / WEEK) * 7, "day", "days")
  if (s % (24 * HOUR) === 0) return says(s / (24 * HOUR), "day", "days")
  if (s % HOUR === 0) return says(s / HOUR, "hour", "hours")
  return says(Math.round(s / 60), "minute", "minutes")
}

const money = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : ""
}

const when = (v) => {
  const t = typeof v === "number" ? (v < 1e11 ? v * 1000 : v) : Date.parse(text(v))
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}

// creditCount is one of the preflight's credit figures as a number: the
// control plane sends them as strings of digits ("16251"), and a decimal
// is kept as it is. Anything else (empty, null, a word, below zero) is
// not a count, so null, never 0: Number("") and Number(null) are 0, and
// a window must not be told as unused for want of a figure.
function creditCount(v) {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null
  const s = text(v)
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

// allowances() turns the Design Plan's windows into magpie's, shortest
// first, as the vendor's card lists them. Each window also tells its
// exact count (amount of limit, in credits) where both figures are real
// ones and the limit is above zero, as magpie's host reads a window's
// own count (plugin.UsageWindow amount/limit/unit): the card's "16.3k"
// is rounded, and a count is what a cap in credits and the card's
// exact figure go by (plugins#2221). A window whose figures aren't both
// real keeps its share and display alone, as before.
function allowances(plan) {
  const out = []
  for (const w of plan?.windows ?? []) {
    const used = usedPercent(w?.usedCredits, w?.limitCredits)
    if (used === null) continue
    const row = {
      name: windowName(w?.durationSeconds),
      used,
      span: Math.max(0, Number(w?.durationSeconds) || 0),
      resetsAt: when(w?.resetsAt),
      display: `${credits(w?.usedCredits)} / ${credits(w?.limitCredits)} credits`,
    }
    const amount = creditCount(w?.usedCredits)
    const limit = creditCount(w?.limitCredits)
    if (amount !== null && limit !== null && limit > 0) Object.assign(row, { amount, limit, unit: "credits" })
    out.push(row)
  }
  return out.sort((a, b) => a.span - b.span)
}

// thePlan names the subscription the way the dashboard does.
function thePlan(summary, tier) {
  const t = text(summary?.membershipTier) || text(tier)
  if (!t) return "Open Design"
  return "Design Plan " + t[0].toUpperCase() + t.slice(1)
}

// levelsOf is a model's reasoning levels: the ones models.mjs records as
// measured against amr-link (#137), where the vendor's capability word
// misleads both ways — "standard" models took reasoning_effort and thought
// at it, and GPT-6 Luna took it and never thought. A model the seed doesn't
// know has none until it is measured too.
function levelsOf(m) {
  return Array.isArray(m?.efforts) ? m.efforts.filter((e) => typeof e === "string" && e) : []
}

// CAP is the most output a model may be asked for where amr-link's catalog
// (metadata.context_budget) says more than its API takes. Asking for more is
// a 400 "Open Design: The request could not be completed." that names no
// field, so nothing can lower it and retry. A client that names no limit
// (Codex) is given the published one by magpie, so every turn would fail
// (#827, Gitleonan, measured 2026-11-09 on two accounts): glm-5.3-flash took
// 131072 and refused 132000 (one account took 232000), and gemini-3.8-flash
// took 65536 and refused 65537 on both. The cap is applied here, not in
// models.mjs: the live catalog's number overrides the seed's (withSeed), and
// refresh-models.mjs writes the vendor's number back into the seed.
const CAP = { "glm-5.3-flash": 131072, "gemini-3.8-flash": 65536 }

// modelOf turns one model's facts — models.mjs's, or amr-link's catalog
// read again — into the model magpie shows, as the provider's config has
// it. A model reasons when it has levels, or else when the vendor calls it
// "advanced". variants are its levels as @ai-sdk/openai options: magpie
// shows a model's levels only from its variants, and only when it reasons.
function modelOf(id, m) {
  const rate = rateOf(id, m)
  const levels = levelsOf(m)
  const thinking = levels.length > 0 || (THINKING[text(m?.capability)] ?? !!m?.reasoning)
  const context = Number(m?.context)
  const output = Number(m?.output)
  const input = Array.isArray(m?.input) ? m.input.filter((x) => typeof x === "string" && x !== "text") : []
  return {
    id,
    name: text(m?.name) || id,
    attachment: true,
    tool_call: true,
    reasoning: thinking,
    ...(levels.length && { variants: Object.fromEntries(levels.map((e) => [e, { reasoningEffort: e }])) }),
    // the API magpie asks this model on (WIRE above), per model
    api: { npm: wireOf(id) },
    provider: { npm: wireOf(id) },
    also: alsoOf(id),
    ...(rate && { rate }),
    limit: {
      context: Number.isFinite(context) && context > 0 ? context : 200_000,
      output: Math.min(Number.isFinite(output) && output > 0 ? output : 32_000, CAP[id] ?? Infinity),
    },
    modalities: { input: ["text", ...input], output: ["text"] },
  }
}

// KINDS are the kinds of input and output OpenCode's capabilities name.
const KINDS = ["text", "image", "audio", "video", "pdf"]
const kinds = (list) => Object.fromEntries(KINDS.map((k) => [k, list.includes(k)]))

// servedOf is modelOf's model as provider.models hands it back: OpenCode's
// model, not the config's. magpie reads a listed model's thinking from
// capabilities.reasoning and its kinds from capabilities.input, so a config
// shape there (reasoning: true beside no capabilities) listed every model a
// signed-in account has as one that doesn't reason, with no levels (#137).
function servedOf(id, m) {
  const c = modelOf(id, m)
  return {
    id,
    name: c.name,
    api: { id, url: LINK, npm: wireOf(id) },
    also: alsoOf(id),
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: c.limit,
    capabilities: {
      temperature: true,
      reasoning: c.reasoning,
      attachment: c.attachment,
      toolcall: c.tool_call,
      input: kinds(c.modalities.input),
      output: kinds(c.modalities.output),
      interleaved: false,
    },
    release_date: "",
    variants: c.variants ?? {},
    ...(c.rate && { rate: c.rate }),
  }
}

// facts() is amr-link's catalog entry in the seed's own shape.
function facts(m) {
  const meta = m?.metadata ?? {}
  const input = Array.isArray(m?.architecture?.input_modalities)
    ? m.architecture.input_modalities.filter((x) => typeof x === "string" && x !== "text")
    : []
  return {
    context: Number(meta.context_limit),
    output: Number(meta.context_budget),
    input,
    cost: text(meta.cost),
    capability: text(meta.capability),
  }
}

// seed() is what the provider has before anyone signs in, from models.mjs.
function seed() {
  return Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, modelOf(id, m)]))
}

// withSeed() is a catalog entry's facts with the seed's filling what the
// entry leaves out: a limit, a cost or capability word the catalog doesn't
// give is the seed's, not modelOf's 200K/32K fallback or no word at all.
//
// input is the seed's and the catalog's together (#829). The seed's input is
// what amr-link's own catalog listed when models.mjs was last refreshed
// (refresh-models.mjs writes only what is listed), and DeepSeek V4.1 Flash
// Eco took an image on amr-link while the live entry left image out. The two
// mistakes don't cost the same: a kind listed that the model refuses is the
// vendor's visible error, while a kind dropped is silent, as magpie hands the
// image to another model for a description, at that account's cost, and
// sends this one text. So a catalog that lists text only takes nothing away
// from a kind the seed declares; refresh-models.mjs says when it does, and
// removing a kind is a change to models.mjs. A model the seed doesn't know,
// or a kind it doesn't declare, is the catalog's alone.
function withSeed(id, f) {
  const s = MODELS[id] ?? {}
  const positive = (n) => Number.isFinite(n) && n > 0
  const seedInput = Array.isArray(s.input) ? s.input.filter((x) => typeof x === "string" && x !== "text") : []
  return {
    ...f,
    context: positive(f.context) ? f.context : s.context,
    output: positive(f.output) ? f.output : s.output,
    input: [...new Set([...seedInput, ...f.input])],
    cost: f.cost || text(s.cost),
    capability: f.capability || text(s.capability),
    name: s.name ?? id,
    efforts: s.efforts,
  }
}

// modelsOf() shapes amr-link's live catalog as magpie's models: the list an
// account's plan entitles it to right now, as provider.models gives them. A
// model the seed knows keeps its name and its measured levels, which the
// catalog doesn't carry, and what the seed says of it that the catalog
// doesn't (withSeed).
function modelsOf(catalog) {
  const out = {}
  for (const m of catalog?.data ?? []) {
    const id = text(m?.id)
    if (!id) continue
    out[id] = servedOf(id, withSeed(id, facts(m)))
  }
  return out
}

// ---- reset cards -------------------------------------------------------------

// A reset card clears the Design Plan's usage windows once. The account earns
// them from the invite campaign (open-design.ai/cloud/reset) and from the
// vendor's own grants; a card stops being usable 30 days after it was issued.
// The control plane lists them by tab — "available" is what can still be
// spent, "history" is every card the account has held, spent ones included.
//
// A spend is asked at an operation id this side chooses. The vendor's own
// console keeps that id beside the card it is for (sessionStorage) and asks
// the same operation again after a lost answer, which is what makes a retry
// free: the same id twice is the same spend. This keeps the same three values
// per account (`pending`, below) and resumes at that id — never at a new one,
// which would spend a second card to clear windows already cleared.
const CARDS = "/api/v1/reset-cards"
const USE_RESET = "use-reset"
// Settling a spend whose answer was lost is a different act from spending a
// new card: it may re-ask only the card the record names, never choose one.
// The two have different ids so the button's words and what it runs agree.
const SETTLE_RESET = "settle-reset"
// A bound action id names the exact target it was drawn for: the card and
// workspace (use), or the card, operation and workspace (settle). A click
// recomputes it from what is true now; a mismatch means the confirmation is
// stale, and nothing is spent. This is what keeps a stale "settle" from
// settling first and then spending a second card, and a stale "use" from
// moving to another card.
const ACTION_HASH = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12)
const useActionId = (cardId, workspaceId) => `${USE_RESET}-${ACTION_HASH(`${USE_RESET}\0${cardId}\0${workspaceId}`)}`
const settleActionId = ({ cardId, operationId, workspaceId }) =>
  `${SETTLE_RESET}-${ACTION_HASH(`${SETTLE_RESET}\0${cardId}\0${operationId}\0${workspaceId}`)}`
const BOUND_USE = new RegExp(`^${USE_RESET}-[0-9a-f]{12}$`)
const BOUND_SETTLE = new RegExp(`^${SETTLE_RESET}-[0-9a-f]{12}$`)

// The second button, and the only one that is always there: it opens the page
// that says what a reset card is and how one is earned, so an account holding
// none is told why rather than shown nothing. It spends nothing — magpie opens
// the url in the browser and the plugin never touches a card for it.
const HELP = "reset-cards-help"
const HELP_URL = "https://open-design.ai/cloud/reset"

// The vendor answers a spend and an operation read with one shape: the card,
// the operation, the workspace, the windows it cleared, and `state`, which is
// "used" once the reset landed. Nothing else in that body says it worked, so
// nothing else here is read as success — a status word invented here would
// turn every real success into "still clearing" the day it disagreed.
const USED = "used"

// A refusal the control plane means to be final: the card is gone, the
// sign-in is wrong, or that workspace may not be reset. Anything else — a
// dropped connection, a gateway 5xx, an answer in a shape not above — leaves
// the outcome unknown, and the operation id is kept for the next attempt.
const FINAL = [400, 401, 402, 403, 404, 409, 422]

// What a read of /reset-operations/{id} can say. The distinction is the whole
// safety of this feature, and it is not the one that looks obvious:
//
//   NO_RECORD  the control plane has never heard of that operation, so the
//              spend cannot have landed. This is the ONLY reading that
//              licenses asking the spend again at that same id.
//   LANDED     the operation is over and it cleared the windows.
//   FAILED_OP  the operation is over and it cleared nothing.
//   UNKNOWN_OP everything else: a body this plugin does not know the shape of,
//              an operation still settling, a read that failed, a 401.
//
// "Unknown" is not "did not spend". Treating it as "did not spend" is what
// spends a second card to clear windows the first already cleared, so it must
// stop the click and keep the record instead.
const NO_RECORD = "no-record"
const LANDED = "landed"
const FAILED_OP = "failed-operation"
const UNKNOWN_OP = "unknown-operation"

// States that mean the operation is over and cleared nothing. Only these, and
// only on a body that names this very operation, take a record off the disk.
const FAILED_STATES = new Set(["failed", "error", "canceled", "cancelled", "expired", "rejected"])

// A spend is asked again only when no answer came back, and twice more at
// most: the control plane is what decides whether it landed, and a fourth ask
// only lengthens the window in which nothing is known.
const SPEND_TRIES = 3
const RETRY_GAP = 500

// How long one click may take before it reports the outcome as unknown rather
// than hold the button open. Nothing here re-sends a spend the budget cut off.
const ACTION_BUDGET = 45_000

const signInExpired = () => Object.assign(
  new Error("Open Design refused the account's sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。"),
  { signIn: "expired" },
)

// A card's state is not a list of names the plugin may spend: the tab is what
// the vendor's own console means by "available", and the vendor adds states to
// it without this plugin knowing them. An unknown state is therefore shown,
// not hidden — hiding it would make a card the console offers vanish from
// magpie the day the vendor names a state something new. Only states that say
// the card is over are dropped, so one the vendor still lists but has spent or
// revoked is not offered again on every click.
const CARD_OVER = new Set(["used", "expired", "revoked", "canceled", "cancelled", "rejected", "failed"])

// cardsOf reads one tab of the account's cards, and only the ones the vendor
// still lists as spendable there. A body that is not this endpoint's list is a
// read that failed, not an account holding none: an empty list is `items: []`,
// and answering "no cards" for a shape this plugin doesn't know is the one
// answer it cannot support — it looks exactly like an account that has none,
// forever.
async function cardsOf(controlKey, tab, { signal } = {}) {
  const q = `?limit=100${tab ? `&tab=${encodeURIComponent(tab)}` : ""}`
  const r = await api(CONTROL, CARDS + q, { key: controlKey, signal })
  if (r.status === 401 || r.status === 403) throw signInExpired()
  if (!r.ok) throw new Error(`the reset-card read answered ${r.status} (${said(r.body, "no reading")}) · 读取重置卡失败：${r.status}`)
  if (!Array.isArray(r.body?.items)) throw new Error("the reset-card list answered a shape this plugin does not know · 重置卡列表返回的形状本插件无法识别")
  const now = Date.now()
  return r.body.items
    .map((c) => ({
      id: text(c?.id),
      state: text(c?.state),
      label: text(c?.sourceLabel),
      issuedAt: when(c?.issuedAt),
      expiresAt: when(c?.expiresAt),
    }))
    // a card the vendor gives no id for cannot be spent; one whose state says
    // it is over — spent from the console, or revoked — must not be offered,
    // or the button picks it again on every click and never gets past it. Any
    // other state, including one this build has never seen, is the vendor's
    // to define: the tab said available, so it is offered.
    .filter((c) => c.id && !CARD_OVER.has((c.state ?? "").toLowerCase()))
    .filter((c) => !c.expiresAt || Date.parse(c.expiresAt) > now)
}

// cardsSoonestFirst is the cards by expiry, with the one that runs out first at
// the front, so the card a click spends and the list the card shows agree. A
// card whose expiry can't be read goes last, never first — an unreadable date
// is not evidence of an early one.
function cardsSoonestFirst(cards) {
  const at = (c) => {
    const t = Date.parse(c?.expiresAt ?? "")
    return Number.isFinite(t) ? t : Infinity
  }
  return [...(cards ?? [])].sort((a, b) => at(a) - at(b))
}

// cardToSpend is the card a click spends: the one that runs out first, so none
// that lasts longer goes before it.
function cardToSpend(cards) {
  return cardsSoonestFirst(cards)[0] ?? null
}

// cardRows is the card list magpie draws, in the same order a click spends
// from: the card's id, so a click can name the one the reader picked, and when
// it runs out. A card with no readable expiry keeps its id and no date, and
// nothing is invented here.
const cardRows = (cards) => cardsSoonestFirst(cards).map((c) => ({
  id: c.id,
  ...(c.expiresAt && { until: c.expiresAt }),
}))

// spendCard asks the control plane to spend one card at the workspace whose
// windows it clears, at the operation id it was given. Only an answer that
// never arrived is asked again, and always at that same id. `tries` is how many
// times it was asked, which is what tells a refusal to a first ask apart from a
// refusal to a re-ask: the second is ambiguous, because the vendor may be
// answering "that card is already used" about the very operation being asked.
async function spendCard(controlKey, { cardId, workspaceId, operationId, signal, nap = sleep } = {}) {
  const path = `${CARDS}/${encodeURIComponent(cardId)}/use`
  const body = { operationId, workspaceId }
  let r = null
  let tries = 0
  for (let attempt = 1; attempt <= SPEND_TRIES; attempt++) {
    tries = attempt
    try {
      r = await api(CONTROL, path, { key: controlKey, method: "POST", body, signal })
    } catch {
      // a connection that dropped is not an answer: the spend may well have
      // landed, so it is asked again at the same id and never at a new one
      r = null
    }
    if (r && (r.ok || FINAL.includes(r.status))) return { r, tries }
    if (signal?.aborted) break
    if (attempt < SPEND_TRIES) await nap(RETRY_GAP * attempt)
  }
  return { r, tries }
}

// readOperation reads what became of a spend, and says which of the four things
// above it is. A 401 is the sign-in, not the card: it is reported as unknown
// because it says nothing about whether the spend landed, and a sign-in that
// lapsed must not take a card's record with it.
async function readOperation(controlKey, op, { signal } = {}) {
  let r
  try {
    r = await api(CONTROL, `/api/v1/reset-operations/${encodeURIComponent(op.operationId)}`, { key: controlKey, signal })
  } catch {
    return { kind: UNKNOWN_OP }
  }
  if (r.status === 404) return { kind: NO_RECORD }
  if (r.status === 401 || r.status === 403) return { kind: UNKNOWN_OP, signIn: true }
  if (!r.ok) return { kind: UNKNOWN_OP }
  if (usedBy(r.body, op)) return { kind: LANDED, body: r.body }
  const state = text(r.body?.state).toLowerCase()
  // a terminal failure has to name this operation: a body about some other
  // spend is not evidence that this one failed
  if (FAILED_STATES.has(state) && text(r.body?.operationId) === op.operationId) {
    return { kind: FAILED_OP, body: r.body, state }
  }
  return { kind: UNKNOWN_OP, body: r.body }
}

// usedBy says whether a body is the answer to this spend. The vendor's own
// console checks the same four things; a body naming another card or another
// operation, or one that names another workspace, is not evidence that this
// card was spent. `windows` only says what was cleared: a card the vendor has
// marked used is spent whether or not the answer lists them, and refusing that
// answer would leave the record unsettled forever.
function usedBy(body, { cardId, operationId, workspaceId }) {
  return text(body?.state) === USED
    && text(body?.cardId) === cardId
    && text(body?.operationId) === operationId
    && text(body?.workspaceId) === workspaceId
}

// magpie shows a card action's label and confirm as they are written — it does
// not localize them, and it hands a plugin no locale to localize by (the input
// it passes carries option, options, load, tag, usage, account and cardActions,
// and nothing else). So both languages go in the one string, English first as
// the rest of this plugin writes it, and the Chinese after a "·". The label
// stays inside magpie's 40 characters and the confirm inside its 300.
const LABEL = "Use a reset card · 用一张重置卡"
const SETTLE_LABEL = "Settle the last reset · 结算上一笔重置"
const HELP_LABEL = "Get reset cards · 获取重置卡"
// shown instead of the spend confirm when a record is still waiting: that
// click settles it and spends nothing
const SETTLE = "Settle the reset this account already started: it checks that one card and, only if the control plane never got it, re-asks that same card. · 结算上一笔已开始的重置：只查那一张卡，只有控制面没收到的情形才补发同一张，不换卡。"

function confirmText(count, first) {
  const many = count === 1 ? "card" : "cards"
  const ends = first?.expiresAt ? ` The first runs out ${when(first.expiresAt).slice(0, 10)}.` : ""
  const endsZh = first?.expiresAt ? `最早一张 ${when(first.expiresAt).slice(0, 10)} 到期。` : ""
  return `Spend 1 of the ${count} reset ${many} this account holds; it clears the Design Plan's usage windows once, and cannot be undone.${ends}`
    + ` · 将用掉 ${count} 张重置卡中的 1 张，清空一次 Design Plan 用量窗口，不可撤销。${endsZh}`
}

// clearedMessage names the windows the answer says were cleared, rather than
// asserting which two a card clears: the answer carries them, and a card that
// cleared something else must not be described as this one.
function clearedMessage(body) {
  const names = (Array.isArray(body?.windows) ? body.windows : [])
    .map((w) => text(w?.name) || windowName(w?.durationSeconds))
    .filter(Boolean)
  return names.length
    ? `Reset card used: ${names.join(" and ")} cleared. · 重置卡已使用：${names.map(zhName).join("、")} 已清空。`
    : "Reset card used. · 重置卡已使用。"
}

// The three ways a spend can end without a cleared window, each saying whether
// the card is gone, so a reader knows what to do next.
const UNCONFIRMED = (where) => `The reset was not confirmed: the card may already be spent. Clicking again checks that same operation, not a new card. Record: ${where} · 结果未确认：这张卡可能已用掉；再点是查同一笔，不花新卡。`
const FAILED_WORD = {
  failed: ["failed", "失败"], error: ["failed", "失败"], rejected: ["was rejected", "被拒绝"],
  canceled: ["was cancelled", "已被取消"], cancelled: ["was cancelled", "已被取消"], expired: ["expired", "已过期"],
}
const failedReset = (state) => {
  const [en, zh] = FAILED_WORD[String(state).toLowerCase()] ?? ["failed", "失败"]
  return new Error(`The reset ${en}: nothing was cleared, and that card is gone. · 重置${zh}：没有清空任何窗口，这张卡已作废。`)
}
// the vendor's own sentence is worth keeping, but it is not trusted to be
// short: magpie cuts a message at 300 characters, and a term that starts at the
// end of a long one is lost, so it is cut here with room left for the rest
const refusedReset = (r) => new Error(`the reset was refused · 重置卡被拒绝：${said(r?.body, `answered ${r?.status ?? 0}`).slice(0, 160)}`)

// Every name a sign-in answers to, because the record has to be found again by
// whichever host and whichever sign-in form comes next. The window signs in
// with an account and the terminal may paste a control key for the same
// account: one name would miss the other's record, and a missed record is a
// second card. The key itself is never written; its hash is a name that still
// matches the same credential next time.
function accountIdsOf(a, controlKey) {
  const ids = [text(a?.accountId), text(a?.email), text(a?.uid)].filter(Boolean)
  if (controlKey) ids.push("key:" + createHash("sha256").update(controlKey).digest("hex").slice(0, 16))
  return [...new Set(ids)]
}

// Where a spend that was never confirmed is kept. magpie runs one plugin host
// per `magpie quota action`, and the window's host is long-lived, so two hosts
// can be looking at the same account at once: an id kept only in memory would
// be lost between them, and the second click would spend a second card. The
// vendor's console keeps the same three values in sessionStorage for the same
// reason this keeps them beside magpie's config.
//
// Two rules make the file worth trusting, and both are load-bearing:
//   * a file that cannot be read is NOT an account with nothing pending. Only
//     "there is no file" means that. Anything else stops the spend, because the
//     record is the one thing standing between a lost answer and a second card.
//   * a record that cannot be written stops the spend before the POST, for the
//     same reason in the other direction.
// Where the record of a spend lives. NOT input.directory: magpie hands a plugin
// the project directory there (the host falls back to process.cwd()), and a
// record kept beside a project is a record the next click cannot find the
// moment it runs from another directory -- which is exactly the case this file
// exists to survive. Two hosts started anywhere by the same user share this one.
const STATE_DIR = join(homedir(), ".magpie", "opendesign")
const PENDING = "opendesign-reset-pending.json"
const LOCK = "opendesign-reset-pending.lock"
// a lock this old was left by a host that died, not by one that is spending:
// it is longer than any single click is allowed to take
const LOCK_STALE = ACTION_BUDGET * 3
const LOCK_RECLAIM_BUDGET = 3_000
// a credential that an earlier build could write where a name belongs
const KEY_SHAPED = /(vela_ctrl_|sk-amr-)/
// the vendor refuses an operation id that is not a v4 UUID (400), so a record
// carrying anything else could never settle: it is treated as damaged
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Give the lock back after reclaimStale moved it aside and then found it still
// live. That is not a contradiction: the lock is judged stale, and a host that
// takes it between that judgement and the rename is moved aside with it. The
// copy is fresh, so it goes back where it belongs; it is deleted only once it
// is either back or known to be dead, and never while it is the only record of
// which host held that lock.
//
// A function of its own because that ordering cannot be produced by a test:
// lock() refuses a live lock at lockIsLive() before reclaimStale() is called,
// and reclaimStale()'s own first stat returns early on a live lock, so the
// give-back branch is reachable only by calling this directly.
function giveBack(lockFile, aside) {
  let give = false
  try {
    // a rename keeps the mtime, so a fresh lock grabbed by mistake admits it
    give = Date.now() - statSync(aside).mtimeMs <= LOCK_STALE
  } catch {}
  if (give) {
    // put a live lock back if the slot is free. When it is not, the copy is
    // left alone rather than deleted: deleting it would destroy the only
    // record of which host held that lock.
    try { writeFileSync(lockFile, readFileSync(aside, "utf8"), { flag: "wx", mode: 0o600 }) } catch { return }
  }
  try { unlinkSync(aside) } catch {}
}

// Is the lock held by a host that may still be spending? One answer, one
// meaning: a lock younger than the stale bar is live, and a live lock is never
// taken. Like giveBack(), a function of its own so a test can hand it a path
// whose stat fails for a reason other than "there is no lock".
function lockIsLive(lockFile) {
  try {
    return Date.now() - statSync(lockFile).mtimeMs <= LOCK_STALE
  } catch (e) {
    // only "there is no lock" means no lock is live. A permission or handle
    // problem is not evidence that nobody is spending, and taking it as that
    // would let this host reclaim a lock that is in use.
    if (e?.code === "ENOENT") return false
    throw e
  }
}

function storeOf(directory) {
  const dir = text(directory)
  const file = dir ? join(dir, PENDING) : ""
  const lockFile = dir ? join(dir, LOCK) : ""

  const where = () => (file ? file : "no directory")

  // a spend needs somewhere to keep its record; the directory is made on first
  // use, and one that cannot be made stops the click before anything is spent
  const needFile = () => {
    if (!dir) {
      throw new Error("This plugin has no directory to record a spend in, so nothing was spent. · 本插件没有可写目录记录这次操作，没有花掉任何卡。")
    }
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch (e) {
      throw new Error(`The directory a reset record needs could not be made, so nothing was spent (${dir}): ${e?.message ?? e} · 无法创建重置记录所需的目录，没有花掉任何卡`)
    }
  }

  // A record leaves this file only when the control plane settles it. Nothing
  // is dropped on age: an old entry is the one thing that stops a spend whose
  // answer was lost from being repeated, and the way out of a record that can
  // never settle is a human deleting it, not a timer that forgets a card.
  const read = () => {
    // reading does not need the directory to exist. `usage` reads this file on
    // every poll, and creating a directory just to find no record in it would
    // leave one behind on a machine that never spent a card.
    if (!dir) return []
    let raw
    try {
      raw = readFileSync(file, "utf8")
    } catch (e) {
      if (e?.code === "ENOENT") return []
      throw new Error(`The record of an earlier reset could not be read, so nothing was spent (${where()}): ${e?.message ?? e} · 无法读取上一次重置的记录，没有花掉任何卡`)
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(`The record of an earlier reset is damaged, so nothing was spent (${where()}). A reset may already have been spent; check the account before deleting the file. · 上一次重置的记录已损坏，没有花掉任何卡。这张卡可能已经用掉，删文件前先确认。`)
    }
    if (!Array.isArray(parsed?.pending)) {
      throw new Error(`The record of an earlier reset is not in the shape this plugin writes, so nothing was spent (${where()}) · 上一次重置的记录格式不符，没有花掉任何卡`)
    }
    const entries = parsed.pending.map((e) => ({
      // every name this sign-in answers to, so a record written by the window
      // is found by the command line, and one written after a sign-in change
      // is still found under the name that did not change
      // Every name this sign-in answers to. A key is never one of them: an
      // earlier build fell back to writing the control key itself here, and a
      // credential is not a name, so it is dropped and the entry is judged on
      // whatever is left.
      ids: (Array.isArray(e?.ids) ? e.ids : [e?.account])
        .map(text)
        .filter((id) => id && !KEY_SHAPED.test(id)),
      cardId: text(e?.cardId),
      operationId: text(e?.operationId),
      workspaceId: text(e?.workspaceId),
      at: Number(e?.at ?? 0),
    }))
    // An entry this plugin cannot place is not an entry it may drop, nor one it
    // may fill in. Dropping it erases the only record of a spend that may have
    // landed. Filling a missing card id from the account's current cards is
    // worse: the card whose fate is unknown is the one that was asked about, so
    // a substitute is a DIFFERENT card asked at the old operation id, and it
    // gets spent. Every part has to be there.
    const broken = entries.find((e) => !e.ids.length || !e.cardId || !e.workspaceId || !UUID.test(e.operationId))
    if (broken) {
      throw new Error(`The record of an earlier reset has an entry this plugin cannot place, so nothing was spent (${where()}). A reset may already have been spent: check the account before deleting that entry · 上一次重置的记录里有一条无法识别，没有花掉任何卡（${where()}）。这张卡可能已经用掉，删掉那条之前请先去控制台核对`)
    }
    return entries
  }

  const write = (entries) => {
    needFile()
    // A name nobody can predict, created with `wx` so a symlink planted at it is
    // refused rather than followed. 0600 keeps the account names and card ids to
    // their owner on POSIX; on Windows the mode is ignored and the protection is
    // whatever ACL the directory already carries.
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify({ pending: entries }, null, 1), { flag: "wx", mode: 0o600 })
      renameSync(tmp, file)
    } catch (e) {
      try { unlinkSync(tmp) } catch {}
      throw new Error(`The record of this reset could not be written, so nothing was spent (${where()}): ${e?.message ?? e} · 无法写入这次重置的记录，没有花掉任何卡`)
    }
  }

  // Reclaiming moves a lock only if it is old, and confirms afterwards that it
  // moved the one it judged old. Two hosts that both decide a lock is stale
  // cannot both unlink it: the rename is atomic and only one wins, so the other
  // finds nothing to take and goes back to waiting.

  // Take a lock whose holder is demonstrably gone. It reports nothing: the
  // caller simply tries to create its own again, and whether that worked is
  // answered by the create, not by this.
  const reclaimStale = () => {
    try {
      if (Date.now() - statSync(lockFile).mtimeMs <= LOCK_STALE) return
    } catch {
      return // it went away by itself
    }
    const aside = `${lockFile}.${process.pid}.${randomUUID()}`
    try {
      renameSync(lockFile, aside)
    } catch {
      return
    }
    giveBack(lockFile, aside)
  }

  // The lock is what makes "one spend at a time" true across the window's host
  // and a command line's; an in-process flag only ever covers one of them. It is
  // one lock for the file rather than one per account, because the file it
  // guards is one file, and a write by one account rewrites all of it.
  const lock = async () => {
    needFile()
    // what the lock holds is what makes it ours: a reclaim followed by a
    // release must be able to tell "still mine" from "someone else's by now"
    const mine = `${process.pid} ${randomUUID()}`
    const deadline = Date.now() + LOCK_RECLAIM_BUDGET
    for (;;) {
      try {
        writeFileSync(lockFile, mine, { flag: "wx", mode: 0o600 })
        const held = () => {
          try { return readFileSync(lockFile, "utf8") === mine } catch { return false }
        }
        return {
          held,
          release: () => {
            // deleting unconditionally would delete a lock another host has
            // taken since, and let a third one in on top of it
            if (held()) { try { unlinkSync(lockFile) } catch {} }
          },
        }
      } catch (e) {
        if (e?.code !== "EEXIST") {
          throw new Error(`The lock a reset needs could not be taken, so nothing was spent (${lockFile}): ${e?.message ?? e} · 无法取得重置所需的锁，没有花掉任何卡`)
        }
      }
      // A lock that is not stale belongs to a spend happening right now, so it
      // is refused rather than waited for. Waiting is how one intent becomes
      // two: the moment it is released the record is settled and empty, and a
      // queued click would read that emptiness as "nothing pending" and pick a
      // second card. Only a lock whose holder is gone is taken.
      if (lockIsLive(lockFile)) {
        throw new Error("Another reset is running, so nothing was spent. · 还有一笔重置正在进行，没有花掉任何卡。")
      }
      reclaimStale()
      if (Date.now() > deadline) {
        throw new Error("Another reset is running, so nothing was spent. · 还有一笔重置正在进行，没有花掉任何卡。")
      }
      await sleep(100)
    }
  }

  return { read, write, lock, where }
}

// ---- the plugin --------------------------------------------------------------

export const OpenDesignAuthPlugin = async (input) => {
  // magpie's own switch: it is true only where a card action is shown and run.
  // An older magpie, and OpenCode, leave it out — and then usage lists none,
  // and action refuses rather than spend a card no one was asked about.
  const cardActions = Boolean(input?.magpie?.cardActions)


  // The record of a spend is read from disk inside every click, never once at
  // construction: the window's host outlives many clicks, and a command line's
  // host is a different process entirely, so a copy taken when this one started
  // would miss (and then overwrite) what the other had written.
  const store = storeOf(text(input?.stateDirectory) || STATE_DIR)
  // one spend at a time per account, within this host. Across hosts the lock
  // file does the same job; this only saves the round trip.
  const running = new Map()

  // the account's workspace, one read for a while; `id` is the active one
  // (billing), `selectedId` the one the reset page acts on
  // (pin: the workspace an account was signed in to, which is both)
  const workspaces = new Map()
  const cacheKey = (controlKey, pin) => `${controlKey}\0${pin}`
  const workspace = async (controlKey, pin = "") => {
    const had = workspaces.get(cacheKey(controlKey, pin))
    if (had && Date.now() - had.at < 10 * 60_000) return had
    const { activeId, selectedId, tier } = await workspaceOf(controlKey, { pin })
    const row = { id: activeId || selectedId, selectedId: selectedId || activeId, tier, at: Date.now() }
    workspaces.set(cacheKey(controlKey, pin), row)
    return row
  }

  // usage is magpie's own hook: the plan, the wallet, and the Design Plan's
  // 5-hour and 7-day allowance, as the dashboard shows them. The control
  // plane doesn't take an API key, so an API key sign-in has no allowance
  // to read; an account sign-in does. Each reading keeps the sign-in
  // (signIn "kept"), as the account's keys neither lapse nor renew.
  const usage = async (getAuth) => {
    const a = await getAuth().catch(() => null)
    const controlKey = controlKeyOf(a)
    if (!controlKey) {
      return { windows: [], error: "Signed in with an API key: the Design Plan allowance needs the account sign-in. · 用 API key 登录时读不到 Design Plan 额度，需要改成账号登录。", signIn: "kept" }
    }
    const signal = AbortSignal.timeout(30_000)
    try {
      const pin = pinOf(a)
      const ws = await workspace(controlKey, pin)
      const id = ws.id
      const preflight = await api(CONTROL, `/api/v1/workspaces/${encodeURIComponent(id)}/billing/preflight`, { key: controlKey, signal })
      if (preflight.status === 401 || preflight.status === 403) {
        return { windows: [], error: "Open Design refused the account sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。", signIn: "expired" }
      }
      if (!preflight.ok) throw new Error(`the Design Plan read answered ${preflight.status} (${said(preflight.body, "no reading")}) · 读取 Design Plan 额度失败（${preflight.status}）`)
      // the summary takes a timeZone, but nothing read here depends on it
      // (only its own updatedAt and usageCount do), so none is sent
      const summary = await api(CONTROL, "/api/v1/billing/summary", { key: controlKey, signal, workspace: pin })
      const plan = preflight.body?.codingPlan ?? null
      // preflight's `funding` (coding_plan, wallet or gateway in Open
      // Design's own client) is not passed on: it forecasts what would pay
      // the next request, read here with no model, which Open Design's
      // client says tells the member's quota and not a model's coverage;
      // it doesn't say what paid the calls already made, and this repo's
      // fixture reads "wallet" beside an eligible plan with credits left.
      // Until a real reading settles what it says, magpie is told nothing
      // rather than a guess (plugins#2221).
      const out = {
        plan: thePlan(summary.ok ? summary.body : null, ""),
        user: pin ? text(a?.accountId) || text(a?.email) : text(a?.email) || text(a?.accountId),
        balance: money(preflight.body?.balanceUsd ?? (summary.ok ? summary.body?.balanceUsd : "")),
        windows: allowances(plan),
        signIn: "kept",
      }
      if (summary.ok) {
        const until = when(summary.body?.subscriptionCurrentPeriodEnd)
        if (until) out.until = until
        if (text(summary.body?.subscriptionStatus)) out.renew = summary.body?.subscriptionCancelAtPeriodEnd ? "off" : "auto"
      }
      if (plan && plan.eligible === false) {
        out.error = "This account has no Design Plan allowance: its requests draw on the wallet balance. · 这个账号没有 Design Plan 额度，请求走钱包余额。"
      }
      // The count is what the list holds, not the campaign's
      // `usage.remainingSuccessfulUses`: that counter tracks the six
      // invite-earned uses and does not move for a card the vendor granted
      // (measured: a card from `pool_admin_targeted_reset_v1` was spent on
      // 2026-11-30 and the counter still read 0 of 6). Showing it as the card
      // count would say "none used" to an account that used one.
      //
      // A reading that worked is reported even when it holds no card: magpie
      // renders `count: 0` as "0 resets" (measured), and an account that has
      // none is better told so, with the page that explains how one is earned,
      // than shown nothing at all. A reading that failed reports nothing here,
      // so the line is absent rather than a made-up zero — the two cases must
      // not look the same.
      //
      // A card read that fails leaves this line out rather than turning it into
      // a refusal: the allowance, the balance and the plan were read with the
      // same key and answered, so one sub-resource refusing is not the sign-in
      // expiring. `resets` absent keeps its old meaning — the read did not
      // happen — and is never a made-up "0 resets".
      const cards = await cardsOf(controlKey, "available", { signal }).catch(() => null)
      const first = cardToSpend(cards)
      if (cards) {
        // `count` is the spendable cards and nothing else: a card still on its
        // way is not here, and counting it would tell a reader to spend one
        // that does not exist
        out.resets = {
          count: cards.length,
          ...(first?.expiresAt && { until: first.expiresAt }),
          each: cardRows(cards),
        }
      }
      // the page button is offered whether or not the card read worked: it
      // spends nothing, and a read that failed is exactly when a reader wants
      // to be told what a card is and where they come from
      // A spend whose answer was lost leaves a record, and the click that
      // settles it is this same action. When the card it names was the last
      // one, the vendor now lists no cards at all -- so the button has to come
      // from the record, not from the count, or the only way to settle it is
      // to edit the file by hand.
      let carried = null
      try {
        const ids = accountIdsOf(a, controlKey)
        carried = store.read().find((e) => e.ids.some((id) => ids.includes(id))) ?? null
      } catch (e) {
        // a record this plugin cannot read is reported when a click runs, not
        // here -- but saying nothing at all would leave the card looking as if
        // nothing were wrong, so the reason is put on the card as well
        out.error = scrub(String(e?.message ?? e)).slice(0, 300)
      }
      if (cardActions) {
        const use = carried
          ? { id: settleActionId(carried), label: SETTLE_LABEL, confirm: SETTLE }
          : first
            ? { id: useActionId(first.id, ws.selectedId), label: LABEL, confirm: confirmText(cards.length, first) }
            : null
        out.actions = [...(use ? [use] : []), { id: HELP, label: HELP_LABEL }]
      }
      return out
    } catch (e) {
      return { windows: [], error: `Open Design usage: ${scrub(String(e?.message ?? e))}`, signIn: e?.signIn === "expired" ? "expired" : "kept", ...(cardActions ? { actions: [{ id: HELP, label: HELP_LABEL }] } : {}) }
    }
  }

  // action is magpie's own hook: the button on the usage card runs it, and
  // only when the user clicks it — never on a timer, a reading, or a request.
  // Spending a card is the one thing that changes anything, and the card it
  // spends is read here rather than carried from the reading that drew the
  // button: a card can be spent elsewhere between the two, and the id must be
  // one the account still holds. The other button only opens a page.
  const action = async (getAuth, provider, { id, signal } = {}) => {
    if (id === HELP) return { url: HELP_URL }
    const settleOnly = id === SETTLE_RESET || BOUND_SETTLE.test(id)
    if (id !== USE_RESET && !BOUND_USE.test(id) && !settleOnly) {
      throw new Error(`Open Design has no card action called ${id} · Open Design 没有这个卡片操作`)
    }
    const expectedId = BOUND_USE.test(id) || BOUND_SETTLE.test(id) ? id : ""
    // the button is only drawn where magpie runs card actions. A call from
    // anywhere else — an older magpie, OpenCode, another module importing this
    // one — is refused here rather than spend a card no one was asked about.
    if (!cardActions) throw new Error("This magpie does not run card actions; nothing was spent. · 这个 magpie 不运行卡片操作，没有花掉任何卡。")
    const a = await getAuth().catch(() => null)
    const controlKey = controlKeyOf(a)
    if (!controlKey) throw new Error("Spending a reset card needs the account sign-in; an API key has no plan to reset. · 用重置卡需要账号登录，API key 没有可重置的套餐。")
    const ids = accountIdsOf(a, controlKey)
    // one spend at a time per account within this host: a double-click gets the
    // first one's answer rather than a second card. Across hosts the lock file
    // does the same job.
    const key = ids.join("|")
    if (running.has(key)) return running.get(key)
    // Every message a click throws is shown on the card, and one names the file
    // the record lives in: a directory named after a key would put that key
    // there. usage cuts its own messages; this is the same cut, made once for
    // the whole click so the click that shares this promise gets it too. A
    // message with no key-shaped run is rethrown as it is, so nothing else
    // changes shape.
    const run = spend(controlKey, ids, { signal, settleOnly, expectedId, pin: pinOf(a) }).catch((e) => {
      const m = String(e?.message ?? e)
      throw KEY_SHAPED.test(m) ? new Error(scrub(m)) : e
    })
    running.set(key, run)
    try {
      return await run
    } finally {
      running.delete(key)
    }
  }

  // spend is one click's whole spend: resume what an earlier click left, or pick
  // a card and ask. Two invariants carry the safety of this, both because a
  // spent card cannot be given back:
  //
  //   1. A click reads success from exactly two places — the answer the control
  //      plane gave to this click's own POST, or an operation record read at the
  //      very start of the click, which is how the click after a lost answer
  //      finds out the earlier one landed. It never reads success from an
  //      operation record consulted after a refusal: a 409 to a re-ask may be
  //      the control plane saying "that card is used" about this very
  //      operation, and a click that took it as either success or failure would
  //      be acting on a guess about a card that may be gone.
  //   2. Only NO_RECORD — the control plane never having heard of the operation
  //      — licenses spending a different card. A record this plugin cannot read,
  //      or one still settling, keeps the record and reports the outcome as
  //      unknown. "Unknown" is not "did not spend": treating it as that is
  //      exactly what spends a second card on the next click.
  //
  // The record goes to disk before the POST, so a host that never sees the
  // answer can still learn what became of that operation afterwards.
  const spend = async (controlKey, ids, { signal, settleOnly = false, expectedId = "", pin = "" } = {}) => {
    const budget = AbortSignal.timeout(ACTION_BUDGET)
    // where `any` is missing the caller's cancel counts for more than the
    // budget: a click the user stopped must stop, even at the cost of the
    // deadline
    const bound = (() => {
      if (!signal) return budget
      if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, budget])
      // an older runtime composes the two by hand rather than dropping one:
      // losing the caller's cancel hangs on a click the user stopped, and
      // losing the budget hangs on a control plane that never answers
      const both = new AbortController()
      const stop = () => both.abort()
      for (const s of [signal, budget]) s.addEventListener?.("abort", stop, { once: true })
      return both.signal
    })()

    const { held, release } = await store.lock()
    try {
      const mine = (e) => e.ids.some((id) => ids.includes(id))

      // Every write re-reads the file. The snapshot below is a moment old, and
      // rewriting the whole file from it would drop an entry another host wrote
      // in between — including one for another account, whose next click would
      // then spend a second card.
      const set = (op) => {
        // the lock is what makes rewriting this file safe. A host that has lost
        // it -- reclaimed as stale by someone else -- must not write, or it
        // would erase the record of the host that holds it now.
        if (!held()) {
          throw new Error("Another reset took over this account's record, so nothing was spent. · 另一笔重置接管了这条记录，没有花掉任何卡。")
        }
        const rest = store.read().filter((e) => !mine(e))
        store.write(op ? [...rest, op] : rest)
      }
      // a settle that cannot be written must not turn a landed reset into an
      // error: the card is already gone and the record still says so, so the
      // next click settles it from there
      const settled = () => { try { set(null) } catch {} }

      // read inside the lock and inside the click: the window's host and a
      // command line's are different processes, and a copy taken at start-up
      // would neither see what the other wrote nor keep it when writing back
      const held_ = store.read().filter(mine)
      if (held_.length > 1) {
        throw new Error(`The record of an earlier reset has two entries for this account, so nothing was spent (${store.where()}) · 上一次重置的记录里同一个账号有两条待定，没有花掉任何卡`)
      }
      const carried = held_[0] ?? null
      // A settle with nothing waiting has nothing to do: it must not fall
      // through to choosing a new card, which is the one thing its words
      // promise it will never do.
      if (settleOnly && !carried) {
        throw new Error("No reset is waiting to settle, so nothing was spent. · 没有待结算的重置，没有花掉任何卡。")
      }
      if (expectedId && settleOnly && settleActionId(carried) !== expectedId) {
        throw new Error("The reset this confirmation named is not the one waiting now, so nothing was spent. · 这次确认的那笔重置已不是当前等待的那一笔，没有花掉任何卡。")
      }
      if (expectedId && !settleOnly && carried) {
        throw new Error("An earlier reset is waiting to settle, so this click spent nothing. · 上一笔重置还在等待结算，这次没有花掉任何卡。")
      }

      // what became of a spend an earlier click started and never learned the
      // end of. Only NO_RECORD sends this click on to ask that same operation
      // again; a record it cannot read stops the click, because the card may
      // already be gone and only the control plane can say otherwise.
      if (carried) {
        const seen = await readOperation(controlKey, carried, { signal: bound })
        if (seen.kind === LANDED) {
          settled()
          return { message: clearedMessage(seen.body) }
        }
        if (seen.kind === FAILED_OP) {
          settled()
          throw failedReset(seen.state)
        }
        if (seen.kind === UNKNOWN_OP) {
          // a lapsed sign-in says nothing about the card, so the record stays
          if (seen.signIn) throw signInExpired()
          throw new Error(UNCONFIRMED(store.where()))
        }
        // NO_RECORD: it never landed. The same operation is asked again, at
        // that same id, and never at a different card.
      }

      // the workspace is read again here rather than taken from usage's cache:
      // this id is the target of something that cannot be undone, and an
      // account's selected workspace can change between two readings. A
      // resumed spend keeps the workspace it was started at, because an answer
      // is only this spend's if the workspace matches. The fresh read also
      // refreshes the cache, so a reading after a refusal names this workspace
      // and the next click can match.
      const fresh = carried ? null : await workspaceOf(controlKey, { signal: bound, selected: true, pin })
      const workspaceId = carried?.workspaceId || fresh.id
      if (fresh) {
        workspaces.set(cacheKey(controlKey, pin), {
          id: fresh.activeId || fresh.selectedId,
          selectedId: fresh.selectedId || fresh.activeId,
          tier: fresh.tier,
          at: Date.now(),
        })
      }
      // a resumed spend re-asks the card the record names whether or not the
      // vendor still lists it: the vendor is the one that knows if it is spent,
      // and asking about it is the only way to find out
      const cardId = carried?.cardId || cardToSpend(await cardsOf(controlKey, "available", { signal: bound }))?.id
      if (!cardId) throw new Error("This account has no reset card to spend. · 这个账号没有可用的重置卡。")
      if (expectedId && !settleOnly && useActionId(cardId, workspaceId) !== expectedId) {
        throw new Error("The card or workspace this confirmation named is not the one that would be spent now, so nothing was spent. · 这次确认的卡或工作区已不是当前会花的那个，没有花掉任何卡。")
      }

      const operationId = carried?.operationId || randomUUID()
      // a resume adds this sign-in's names to the record, never replaces
      // them: dropping an alias here is what makes the record an orphan after
      // the next sign-in change, and an orphan is a second card
      const op = { ids: [...new Set([...ids, ...(carried?.ids ?? [])])], cardId, operationId, workspaceId, at: Date.now() }
      // on disk BEFORE the POST: a host that loses the answer has to be able to
      // find this operation afterwards, and a record that cannot be written
      // means no other host could either, so the spend does not happen at all
      set(op)

      const { r, tries } = await spendCard(controlKey, { cardId, workspaceId, operationId, signal: bound })

      // the sign-in, not the card: the spend was refused before it ran, but the
      // record is about the card, and signing in again must not lose it
      if (r?.status === 401 || r?.status === 403) throw signInExpired()

      // the answer to this click's own POST: the one place a POST settles
      if (r?.ok && usedBy(r.body, op)) {
        settled()
        return { message: clearedMessage(r.body) }
      }

      // A refusal to the first ask of a fresh spend is the answer: that card was
      // already used before this click touched it, so nothing is owed. On a
      // re-ask or a resume it is ambiguous instead — the vendor may be answering
      // "that card is already used" about this very operation — so it is left to
      // the operation record, and only a record that reports the operation over
      // takes it away.
      if (r && FINAL.includes(r.status) && tries === 1 && !carried) {
        settled()
        throw refusedReset(r)
      }

      const seen = await readOperation(controlKey, op, { signal: bound })
      // Only an operation the control plane says is over, and names, clears the
      // record. A 404 does NOT, here: the same 404 is what a wrong path, a
      // gateway rule, or a read that has not caught up would answer, and
      // clearing on it is exactly how one click spends two cards.
      if (seen.kind === FAILED_OP) {
        settled()
        throw failedReset(seen.state)
      }
      // LANDED is deliberately not success here either: the next click reads
      // this record at its start and settles it, and this click reports what it
      // honestly knows, which is that the answer never arrived.
      if (seen.signIn) throw signInExpired()
      throw new Error(UNCONFIRMED(store.where()))
    } finally {
      release()
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      const was = cfg.provider[ID] ?? {}
      // the wire and the quota multiplier are this plugin's to declare, never
      // a kept copy's: magpie hands back what the hook last wrote, and a model
      // kept from an earlier version would otherwise stay on the Responses API
      // it chose for every model, or on a rate the plan no longer charges
      const videos = videoConfigModels()
      const images = imageConfigModels()
      const models = { ...seed(), ...videos, ...images, ...(was.models ?? {}) }
      for (const [id, m] of Object.entries(models)) {
        if (images[id]) {
          models[id] = { ...images[id], ...m, id, tool_call: false, reasoning: false, variants: {}, modalities: { input: ["text", "image"], output: ["image"] }, limit: { context: 0, output: 0 } }
          delete models[id].also
          continue
        }
        if (videos[id]) {
          models[id] = { ...videos[id], ...m, id, tool_call: false, reasoning: false, variants: {}, modalities: { input: videos[id]?.modalities?.input ?? ["text", "image"], output: ["video"] }, limit: { context: 0, output: 0 } }
          delete models[id].also
          continue
        }
        const rate = RATES[id] === undefined ? undefined : "x" + RATES[id]
        // a kept copy's limit is capped too: an earlier version wrote the
        // catalog's 232000 for glm-5.3-flash, which amr-link refuses (CAP)
        const out = Number(m.limit?.output)
        const limit = CAP[id] && !(out > 0 && out <= CAP[id]) ? { limit: { ...(m.limit ?? {}), output: CAP[id] } } : {}
        models[id] = { ...m, ...limit, api: { ...(m.api ?? {}), npm: wireOf(id) }, provider: { ...(m.provider ?? {}), npm: wireOf(id) }, also: alsoOf(id), ...(rate && { rate }) }
      }
      cfg.provider[ID] = {
        name: "Open Design",
        api: LINK,
        ...was,
        npm: NPM,
        models,
      }
    },
    // the plan decides which models an account gets, so the list is read
    // per account, at that account's runtime key
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        const key = runtimeKeyOf(auth)
        if (!key) return provider.models
        // a workspace's plan decides its models, so a chosen one is named
        const workspace = pinOf(auth)
        const [r, media] = await Promise.all([
          api(LINK, "/models", { key, workspace }),
          api(MEDIA, "/models", { key, workspace }).catch(() => ({ ok: false, status: 0, body: null })),
        ])
        if (r.status === 401 || r.status === 403) {
          const refused = Object.assign(new Error(`Open Design refused the account's key (${said(r.body, "unauthorized")}) — sign in again`), { signIn: "expired" })
          // 2.x drops a models() error and falls back to the seed list: say it
          // in its log, or the missing models have no reason shown (#2997)
          console.error(`Open Design: ${refused.message}`)
          throw refused
        }
        const listed = r.ok ? videoModels(r.body) : {}
        const imageListed = r.ok ? imageModels({ data: (r.body?.data ?? []).filter((row) => isImageRow(row)) }) : {}
        if (media.ok) learnImageCatalog(key, media.body)
        else if (media.status === 401 || media.status === 403) denyImageCatalog(key)
        // a successful account list is authoritative even when it names no
        // image models: a later media failure must not resurrect seed rows
        const images = media.ok ? imageModels(media.body)
          : media.status === 401 || media.status === 403 ? {}
            : hasImageCatalog(key) ? imageCatalogFor(key) : imageConfigModels()
        const videos = media.ok ? videoModels(media.body)
          : media.status === 401 || media.status === 403 ? {}
            : withFallbackVideos(listed)
        const chat = r.ok ? modelsOf(r.body) : {}
        const chatImageIds = new Set((r.body?.data ?? []).filter((row) => isImageRow(row)).map((row) => row.id))
        const imageIds = new Set(Object.keys(imageListed))
        const isImage = (model, id) => chatImageIds.has(id) || imageIds.has(id) || !!images[id] ||
          !!IMAGE_MODELS[id] || model.capabilities?.output?.image === true || model.modalities?.output?.includes("image")
        const chatModels = Object.fromEntries(
          Object.entries(chat).filter(([id, model]) =>
            !listed[id] && !chatImageIds.has(id) && !imageListed[id] && !images[id] && !isImage(model, id)
          ),
        )
        const previous = Object.fromEntries(
          Object.entries(provider.models ?? {}).filter(([id, model]) =>
            !isImage(model, id) && !model.capabilities?.output?.video &&
            !model.modalities?.output?.includes("video") && !listed[id]
          ),
        )
        const chatBase = Object.keys(chatModels).length ? chatModels : previous
        // a refused media list affects only image/video rows: keep every prior
        // chat row too, with a freshly refreshed row winning its id
        if (media.status === 401 || media.status === 403) return { ...previous, ...chatModels }
        if (!r.ok) return { ...previous, ...videos, ...images }
        return { ...chatBase, ...videos, ...images }
      },
    },
    auth: {
      provider: ID,
      usage,
      action,
      loader: async (getAuth) => {
        const a = await getAuth().catch(() => null)
        const key = runtimeKeyOf(a)
        if (!key) return {}
        return { baseURL: LINK, apiKey: key, fetch: signFor(key, pinOf(a)) }
      },
      methods: [
        {
          type: "oauth",
          label: "Open Design account",
          authorize: () => deviceSignIn(),
        },
        {
          // magpie's own key prompt: the key it saves is taken as it is, so
          // a key that isn't right is the vendor's own answer to say
          type: "api",
          label: "Open Design API key",
          placeholder: "sk-amr-…",
        },
        {
          // an account with plans in more than one workspace (#2259): each
          // workspace is signed in to as an account of its own. Last, so the
          // usual sign-in stays the first and asks nothing.
          type: "oauth",
          label: "Open Design account, another workspace",
          labels: { zh: "Open Design 账号，指定工作区", "zh-TW": "Open Design 帳號，指定工作區", ja: "Open Design アカウント（ワークスペースを指定）" },
          prompts: [
            {
              type: "text",
              key: "workspace",
              message: "Workspace name or ID",
              messages: { zh: "工作区名称或 ID", "zh-TW": "工作區名稱或 ID", ja: "ワークスペース名または ID" },
              placeholder: "My Team",
              validate: (v) => (text(v) ? undefined : "Name a workspace · 请填写工作区"),
            },
          ],
          authorize: (inputs) => deviceSignIn(text(inputs?.workspace)),
        },
      ],
    },
  }
}

// _internal is what the tests read through; magpie calls every exported
// function as a plugin, so only the plugin itself is exported bare.
export const _internal = { accountIdsOf, authOf, chatShaped, chooseWorkspace, deviceSignIn, pinOf, pinned, signFor, plainThinkingSse, allowances, cardToSpend, cardsOf, cardsSoonestFirst, cardRows, clearedMessage, controlKeyOf, creditCount, credits, giveBack, lockIsLive, modelsOf, money, readOperation, rateOf, runtimeKeyOf, said, scrub, spendCard, startDevice, thePlan, usedBy, usedPercent, waitForDevice, windowName, when, workspaceOf }
