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

import { hostname } from "node:os"

// JSON modules have a default export only, in Bun as in Node
import pkg from "./package.json" with { type: "json" }

import { MODELS } from "./models.mjs"
import { RATES } from "./rates.mjs"
import { handleVideoFetch, videoConfigModels, videoModels, videoPath, withFallbackVideos } from "./video.mjs"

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
const signFor = (key) => async (input, init = {}) => {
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
    }, { key, idempotencyKey: new Headers(init.headers ?? req?.headers).get("idempotency-key") ?? undefined })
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
  // the global fetch as it is when the request is sent: the host's own,
  // with its proxy and redirect rules, never one captured at load
  const res = await globalThis.fetch(input, { ...init, headers: h })
  if (!MESSAGES.test(path) || !res.ok || !res.body) return res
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

// ---- HTTP --------------------------------------------------------------------

async function readJSON(res) {
  const raw = await res.text().catch(() => "")
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return { __text: raw }
  }
}

// A vendor message can come back with a credential inside it, and a message is
// the kind of thing that ends up in a terminal or a log. The key is cut here so
// it never gets that far.
const KEY = /(vela_ctrl_|sk-amr-)[A-Za-z0-9_-]+/g
const scrub = (s) => s.replace(KEY, (_, prefix) => `${prefix}…`)

// said() is the vendor's own words, never a page of HTML.
function said(body, fallback) {
  const raw = body?.error?.message ?? body?.message ?? body?.error ?? body?.__text
  const s = typeof raw === "string" ? scrub(raw.trim()) : ""
  if (!s || s.startsWith("<")) return fallback
  return s.length > 300 ? s.slice(0, 300) + "…" : s
}

async function api(base, path, { key, body, method = "GET", signal } = {}) {
  const headers = { accept: "application/json", "user-agent": SOURCE }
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

// ---- shaping the readings ----------------------------------------------------

// The workspace whose allowance is shown; a personal account has one.
async function workspaceOf(controlKey, { signal } = {}) {
  const r = await api(CONTROL, "/api/v1/workspaces/current", { key: controlKey, signal })
  if (!r.ok) throw new Error(`the workspaces read answered ${r.status} (${said(r.body, "unauthorized")})`)
  const id = text(r.body?.activeWorkspaceId) || text(r.body?.workspaceId)
  if (!id) throw new Error("the account has no active workspace")
  return { id, tier: text(r.body?.personalMembershipTier) }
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

// allowances() turns the Design Plan's windows into magpie's, shortest
// first, as the vendor's card lists them.
function allowances(plan) {
  const out = []
  for (const w of plan?.windows ?? []) {
    const used = usedPercent(w?.usedCredits, w?.limitCredits)
    if (used === null) continue
    out.push({
      name: windowName(w?.durationSeconds),
      used,
      span: Math.max(0, Number(w?.durationSeconds) || 0),
      resetsAt: when(w?.resetsAt),
      display: `${credits(w?.usedCredits)} / ${credits(w?.limitCredits)} credits`,
    })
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

// ---- the plugin --------------------------------------------------------------

export const OpenDesignAuthPlugin = async () => {
  // the account's workspace, one read for a while
  const workspaces = new Map()
  const workspace = async (controlKey) => {
    const had = workspaces.get(controlKey)
    if (had && Date.now() - had.at < 10 * 60_000) return had.id
    const { id } = await workspaceOf(controlKey)
    workspaces.set(controlKey, { id, at: Date.now() })
    return id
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
      return { windows: [], error: "Signed in with an API key: the Design Plan allowance needs the account sign-in.", signIn: "kept" }
    }
    const signal = AbortSignal.timeout(30_000)
    try {
      const id = await workspace(controlKey)
      const preflight = await api(CONTROL, `/api/v1/workspaces/${encodeURIComponent(id)}/billing/preflight`, { key: controlKey, signal })
      if (preflight.status === 401 || preflight.status === 403) {
        return { windows: [], error: "Open Design refused the account's sign-in — sign in again.", signIn: "expired" }
      }
      if (!preflight.ok) throw new Error(`the Design Plan read answered ${preflight.status} (${said(preflight.body, "no reading")})`)
      // the summary takes a timeZone, but nothing read here depends on it
      // (only its own updatedAt and usageCount do), so none is sent
      const summary = await api(CONTROL, "/api/v1/billing/summary", { key: controlKey, signal })
      const plan = preflight.body?.codingPlan ?? null
      const out = {
        plan: thePlan(summary.ok ? summary.body : null, ""),
        user: text(a?.email) || text(a?.accountId),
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
        out.error = "This account has no Design Plan allowance: its requests draw on the wallet balance."
      }
      return out
    } catch (e) {
      return { windows: [], error: `Open Design usage: ${e?.message ?? e}`, signIn: "kept" }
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
      const models = { ...seed(), ...videos, ...(was.models ?? {}) }
      for (const [id, m] of Object.entries(models)) {
        if (videos[id]) {
          models[id] = { ...videos[id], ...m, id, tool_call: false, reasoning: false, variants: {}, modalities: { input: ["text", "image"], output: ["video"] }, limit: { context: 0, output: 0 } }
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
        const [r, media] = await Promise.all([
          api(LINK, "/models", { key }),
          api(MEDIA, "/models", { key }).catch(() => ({ ok: false, status: 0, body: null })),
        ])
        if (r.status === 401 || r.status === 403) {
          throw Object.assign(new Error(`Open Design refused the account's key (${said(r.body, "unauthorized")}) — sign in again`), { signIn: "expired" })
        }
        const listed = r.ok ? videoModels(r.body) : {}
        const videos = media.ok ? videoModels(media.body)
          : media.status === 401 || media.status === 403 ? {}
            : withFallbackVideos(listed)
        const previous = Object.fromEntries(Object.entries(provider.models ?? {}).filter(([, model]) => !model.capabilities?.output?.video && !model.modalities?.output?.includes("video")))
        if (!r.ok) return { ...previous, ...videos } // magpie keeps the chat list it had
        const models = Object.fromEntries(Object.entries(modelsOf(r.body)).filter(([id]) => !listed[id]))
        return Object.keys(models).length ? { ...models, ...videos } : { ...previous, ...videos }
      },
    },
    auth: {
      provider: ID,
      usage,
      loader: async (getAuth) => {
        const key = runtimeKeyOf(await getAuth().catch(() => null))
        if (!key) return {}
        return { baseURL: LINK, apiKey: key, fetch: signFor(key) }
      },
      methods: [
        {
          type: "oauth",
          label: "Open Design account",
          async authorize() {
            const d = await startDevice()
            return {
              url: d.url,
              instructions: d.userCode
                ? `Approve the CLI sign-in on the page that opens (code ${d.userCode}). It finishes here by itself.`
                : "Approve the CLI sign-in on the page that opens. It finishes here by itself.",
              method: "auto",
              async callback() {
                try {
                  return await waitForDevice(d)
                } catch (e) {
                  return { type: "failed", error: e?.message ?? String(e) }
                }
              },
            }
          },
        },
        {
          // magpie's own key prompt: the key it saves is taken as it is, so
          // a key that isn't right is the vendor's own answer to say
          type: "api",
          label: "Open Design API key",
          placeholder: "sk-amr-…",
        },
      ],
    },
  }
}

// _internal is what the tests read through; magpie calls every exported
// function as a plugin, so only the plugin itself is exported bare.
export const _internal = { authOf, signFor, plainThinkingSse, allowances, controlKeyOf, credits, modelsOf, money, rateOf, runtimeKeyOf, said, scrub, startDevice, thePlan, usedPercent, waitForDevice, windowName, when, workspaceOf }
