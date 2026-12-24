// Open Design 中国站 (opendesign.cn), provider "opendesign-cn".
//
// This is the China service, not the international cloud in ./index.mjs: a
// different account system, a different API host and a different model
// catalog. A key from one site is refused by the other (HTTP 401), so this
// provider never touches the international hosts and the international
// provider never selects this ID.
//
// Sign-in is the China site's own CLI device authorization (its approve page
// is https://opendesign.cn/cloud/cli/activate), or a pasted China-site API
// key. A device sign-in holds a runtime key (sk-…) for model requests and a
// control key (vela_ctrl_…) for the account's allowance (Coding Plan windows,
// wallet balance, reset cards). Those control endpoints are the same paths
// the international provider reads.
//
// The model tables are China's own (models-cn.mjs): the two sites do not share
// them. Text is served over OpenAI-compatible Chat Completions; text-to-image
// passes through the gateway's /v1/images/generations and text-to-video is
// translated onto the China media task API (submit → poll → download). Image
// edits, reference images and reference videos are not wired yet: the served
// models do not advertise them, and a video request that carries references
// is refused rather than silently sent without them.

import { randomUUID } from "node:crypto"
import { hostname } from "node:os"
import { MODELS_CN, IMAGE_MODELS_CN, VIDEO_MODELS_CN } from "./models-cn.mjs"

const ID = "opendesign-cn"
const NAME = "Open Design 中国站"
const ORIGIN = "https://api.opendesign.cn"
const LINK = `${ORIGIN}/v1`
const MEDIA = `${ORIGIN}/api/v1/media`
const NPM = "@ai-sdk/openai-compatible"
const KINDS = ["text", "image", "audio", "video", "pdf"]
const CLI_VERSION = "0.1.4" // what the sign-in says it is, as the CLI does
const TIMEOUT = 20_000

const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : "")
const positive = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0 }
const kinds = (list) => Object.fromEntries(KINDS.map((k) => [k, list.includes(k)]))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- keys and auth objects ---------------------------------------------------

const runtimeKeyOf = (a) => { const k = text(a?.access) || text(a?.key); return k.startsWith("vela_ctrl_") ? "" : k }
const controlKeyOf = (a) => text(a?.control) || text(a?.metadata?.control) || (text(a?.key).startsWith("vela_ctrl_") ? text(a.key) : "")
const pinOf = (a) => text(a?.workspace?.id)

// A key reflected back in a vendor message is cut before the message leaves.
const KEY = /(vela_ctrl_|sk-[A-Za-z0-9_-]{6,})\S*/g
const scrub = (s) => String(s).replace(KEY, (_, prefix) => `${prefix.startsWith("vela_ctrl_") ? prefix : prefix.slice(0, prefix.lastIndexOf("-") + 1)}…`)
const said = (body, key = "") => {
  const raw = body?.error?.message ?? body?.message ?? body?.error ?? body?.__text
  const s = typeof raw === "string" ? raw : text(raw?.message)
  return (s ? s.replaceAll(key, "…") : "").slice(0, 300)
}

// China phone accounts carry a generated placeholder email
// (u_…@phone.opendesign.invalid) that is not an address anyone can write to:
// it must not become the account's display name. A real email still wins.
const PLACEHOLDER_EMAIL = /@phone\.opendesign\.invalid$/i
const realEmail = (user) => {
  const email = text(user?.email)
  return email && !PLACEHOLDER_EMAIL.test(email) ? email : ""
}

// authOf keeps a successful device sign-in the way magpie saves an oauth one.
function authOf(user, keys = {}) {
  const access = text(keys.runtimeKey) || text(user?.runtimeKey)
  const control = text(keys.controlKey) || text(user?.controlKey)
  if (!access || !control) return null
  const email = realEmail(user)
  const name = text(user?.name)
  const uid = text(user?.id) || text(user?.appUserId)
  const label = email || name || uid
  return { type: "success", refresh: "", expires: 0, access, control, ...(label && { accountId: label }), ...(email && { email }), ...(name && { name }), ...(uid && { uid }) }
}

// ---- HTTP ----------------------------------------------------------------------

async function readJSON(res) {
  let raw = ""
  try { raw = await res.text() } catch {}
  if (!raw || raw.length > 4_000_000) return null
  try { return JSON.parse(raw) } catch { return null }
}

// api is the control-plane request helper; a chosen workspace rides the
// x-vela-workspace-id header the console sends.
async function api(base, path, { key, body, method = "GET", signal, workspace = "", timeout = TIMEOUT } = {}) {
  const headers = { accept: "application/json" }
  if (key) headers.authorization = "Bearer " + key
  if (body !== undefined) headers["content-type"] = "application/json"
  if (workspace) headers["x-vela-workspace-id"] = workspace
  let res
  try {
    res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: signal ?? AbortSignal.timeout(timeout) })
  } catch (e) { return { status: 0, ok: false, body: null, error: e } }
  return { status: res.status, ok: res.ok, body: await readJSON(res) }
}

// ---- device sign-in (the China site's CLI flow) -------------------------------

async function startDevice({ signal, host = hostname } = {}) {
  let name = ""
  try { name = String(host() ?? "").trim() } catch {}
  if (!name) throw new Error("Open Design sign-in: this computer's name couldn't be read, and the sign-in sends it")
  const r = await api(ORIGIN, "/api/v1/cli/device-authorizations", { method: "POST", body: { cliVersion: CLI_VERSION, host: name, profile: "prod" }, signal })
  const d = r.body
  if (!r.ok || !d?.deviceId || !d?.deviceSecret) {
    throw new Error(`Open Design sign-in: the control plane answered ${r.status} (${said(d) || "no device authorization"})`)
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

async function waitForDevice(d, { signal, sleep: nap = sleep } = {}) {
  for (;;) {
    if (signal?.aborted) throw new Error("Open Design sign-in: cancelled")
    if (Date.now() > d.until) throw new Error("Open Design sign-in: the code ran out before it was approved")
    await nap((d.interval ?? 2) * 1000)
    let r
    try {
      r = await api(ORIGIN, `/api/v1/cli/device-authorizations/${encodeURIComponent(d.deviceId)}/token`, { method: "POST", body: { deviceSecret: d.deviceSecret }, signal })
    } catch { if (signal?.aborted) throw new Error("Open Design sign-in: cancelled"); continue }
    if (r.status === 0) continue
    const auth = authOf(r.body?.user, { runtimeKey: r.body?.runtimeKey, controlKey: r.body?.controlKey })
    if (auth) return auth
    const status = String(r.body?.status ?? "").toLowerCase()
    if (r.status === 404 || ["expired", "canceled", "cancelled", "denied", "rejected"].includes(status)) {
      throw new Error(`Open Design sign-in: the request was ${status || "not found"} — start again`)
    }
    if (r.status === 401) {
      const why = text(r.body?.error)
      throw new Error(`Open Design sign-in: ${why === "invalid_device_secret" ? "the code is no longer valid" : said(r.body) || "the approval is no longer valid"} — start again`)
    }
  }
}

async function chooseWorkspace(controlKey, wanted, { signal } = {}) {
  const r = await api(ORIGIN, "/api/v1/workspaces", { key: controlKey, signal })
  if (!r.ok) throw new Error(`Open Design sign-in: the workspaces read answered ${r.status} (${said(r.body) || "no reading"})`)
  const all = (Array.isArray(r.body?.items) ? r.body.items : []).map((w) => ({ id: text(w?.workspaceId), name: text(w?.workspaceName) })).filter((w) => w.id)
  const want = text(wanted).toLowerCase()
  const found = all.find((w) => w.id.toLowerCase() === want) || all.find((w) => w.name.toLowerCase() === want)
  if (found) return found
  const list = all.map((w) => (w.name ? `${w.name} (${w.id})` : w.id)).join(", ") || "none"
  throw new Error(`Open Design sign-in: this account has no workspace "${text(wanted)}". Its workspaces: ${list}`)
}

function pinned(auth, ws) {
  const who = text(auth.email) || text(auth.name) || text(auth.uid)
  return { ...auth, workspace: { id: ws.id, name: ws.name }, ...(who && { accountId: `${who} · ${ws.name || ws.id}` }) }
}

async function deviceSignIn(wanted = "", { start = startDevice, wait = waitForDevice } = {}) {
  const d = await start()
  return {
    url: d.url,
    instructions: d.userCode ? `Approve the CLI sign-in on the page that opens (code ${d.userCode}). It finishes here by itself.` : "Approve the CLI sign-in on the page that opens. It finishes here by itself.",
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

// ---- the allowance (same control-plane paths as the international site) ---

const HOUR = 3600
function creditCount(v) {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null
  const s = text(v)
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}
function credits(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return text(v)
  const whole = Math.round(n), a = Math.abs(whole)
  if (a < 10_000) return String(whole)
  if (a < 1_000_000) { const k = whole / 1000; return (Math.abs(k) >= 100 ? Math.round(k) : Math.round(k * 10) / 10) + "k" }
  return Math.round((whole / 1_000_000) * 10) / 10 + "M"
}
function usedPercent(used, limit) {
  const u = Number(used), l = Number(limit)
  if (!Number.isFinite(u) || !Number.isFinite(l) || l <= 0) return null
  return Math.round(Math.max(0, (u / l) * 100) * 10) / 10
}
function windowName(seconds) {
  const s = Number(seconds) || 0
  if (s > 0 && s < 86400) { const h = Math.round(s / HOUR); return h === 1 ? "1 hour" : `${h} hours` }
  const days = Math.round(s / 86400)
  return days === 1 ? "1 day" : `${days} days`
}
const when = (v) => { const d = new Date(v ?? ""); return Number.isFinite(d.getTime()) && d.getTime() > 0 ? d.toISOString() : undefined }
const money = (v) => { const n = Number(v); return Number.isFinite(n) ? `$${n.toFixed(2)}` : "" }
const thePlan = (summary, tier) => { const t = text(summary?.membershipTier) || text(tier); return t ? `Design Plan ${t[0].toUpperCase()}${t.slice(1)}` : "Open Design" }

// allowances() turns the plan's windows into magpie's, shortest first.
function allowances(plan) {
  const out = []
  for (const w of plan?.windows ?? []) {
    const used = usedPercent(w?.usedCredits, w?.limitCredits)
    if (used === null) continue
    const row = { name: windowName(w?.durationSeconds), used, span: Math.max(0, Number(w?.durationSeconds) || 0), display: `${credits(w?.usedCredits)} / ${credits(w?.limitCredits)} credits` }
    const resetsAt = when(w?.resetsAt)
    if (resetsAt) row.resetsAt = resetsAt
    const amount = creditCount(w?.usedCredits), limit = creditCount(w?.limitCredits)
    if (amount !== null && limit !== null && limit > 0) Object.assign(row, { amount, limit, unit: "credits" })
    out.push(row)
  }
  return out.sort((a, b) => a.span - b.span)
}

const CARD_OVER = new Set(["used", "expired", "revoked", "canceled", "cancelled", "rejected", "failed"])
async function cardsOf(controlKey, tab, { signal } = {}) {
  const q = `?limit=100${tab ? `&tab=${encodeURIComponent(tab)}` : ""}`
  const r = await api(ORIGIN, "/api/v1/reset-cards" + q, { key: controlKey, signal })
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("Open Design refused the account's sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。"), { signIn: "expired" })
  if (!r.ok) throw new Error(`the reset-card read answered ${r.status} (${said(r.body) || "no reading"})`)
  if (!Array.isArray(r.body?.items)) throw new Error("the reset-card list answered a shape this plugin does not know")
  const now = Date.now()
  return r.body.items.map((c) => ({ id: text(c?.id), state: text(c?.state), label: text(c?.sourceLabel), issuedAt: when(c?.issuedAt), expiresAt: when(c?.expiresAt) }))
    .filter((c) => c.id && !CARD_OVER.has(c.state.toLowerCase()) && (!c.expiresAt || Date.parse(c.expiresAt) > now))
}
const cardsSoonestFirst = (cards) => [...cards].sort((a, b) => { const x = a.expiresAt ? Date.parse(a.expiresAt) : Infinity; const y = b.expiresAt ? Date.parse(b.expiresAt) : Infinity; return x - y })
const cardRows = (cards) => cardsSoonestFirst(cards).map((c) => ({ id: c.id, ...(c.expiresAt && { until: c.expiresAt }) }))

async function workspaceOf(controlKey, pin, signal) {
  if (pin) return { id: pin, selectedId: pin }
  const r = await api(ORIGIN, "/api/v1/workspaces/current", { key: controlKey, signal })
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("Open Design refused the account's sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。"), { signIn: "expired" })
  if (!r.ok) throw new Error(`the workspace read answered ${r.status} (${said(r.body) || "no reading"})`)
  return { id: text(r.body?.workspaceId), selectedId: text(r.body?.workspaceId) }
}

// usageOf reads the China account's allowance: Coding Plan windows (5h / 7d),
// wallet balance, reset cards. An API-key sign-in has no control key, so it
// cannot read the allowance — the same limit as the international site.
async function usageOf(getAuth) {
  const a = await getAuth().catch(() => null)
  const controlKey = controlKeyOf(a)
  if (!controlKey) return { windows: [], error: "Signed in with an API key: the allowance needs the account sign-in. · 用 API key 登录时读不到套餐额度，需要改成账号登录。", signIn: "kept" }
  const signal = AbortSignal.timeout(30_000)
  try {
    const pin = pinOf(a)
    const ws = await workspaceOf(controlKey, pin, signal)
    const id = ws.id
    if (!id) return { windows: [], error: "Open Design usage: this account has no workspace to read.", signIn: "kept" }
    const preflight = await api(ORIGIN, `/api/v1/workspaces/${encodeURIComponent(id)}/billing/preflight`, { key: controlKey, signal })
    if (preflight.status === 401 || preflight.status === 403) return { windows: [], error: "Open Design refused the account's sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。", signIn: "expired" }
    if (!preflight.ok) throw new Error(`the allowance read answered ${preflight.status} (${said(preflight.body) || "no reading"})`)
    const summary = await api(ORIGIN, "/api/v1/billing/summary", { key: controlKey, signal, workspace: pin })
    const plan = preflight.body?.codingPlan ?? null
    const out = {
      plan: thePlan(summary.ok ? summary.body : null, ""),
      user: pin ? text(a?.accountId) || text(a?.email) || text(a?.name) : text(a?.email) || text(a?.name) || text(a?.accountId),
      balance: money(preflight.body?.balanceUsd ?? (summary.ok ? summary.body?.balanceUsd : "")),
      windows: allowances(plan),
      signIn: "kept",
    }
    if (summary.ok) {
      const until = when(summary.body?.subscriptionCurrentPeriodEnd)
      if (until) out.until = until
      if (text(summary.body?.subscriptionStatus)) out.renew = summary.body?.subscriptionCancelAtPeriodEnd ? "off" : "auto"
    }
    if (plan && plan.eligible === false) out.error = "This account has no Design Plan allowance: its requests draw on the wallet balance. · 这个账号没有 Design Plan 额度，请求走钱包余额。"
    const cards = await cardsOf(controlKey, "available", { signal }).catch(() => null)
    if (cards) {
      const first = cardsSoonestFirst(cards)[0]
      out.resets = { count: cards.length, ...(first?.expiresAt && { until: first.expiresAt }), each: cardRows(cards) }
    }
    return out
  } catch (e) {
    return { windows: [], error: `Open Design usage: ${scrub(String(e?.message ?? e))}`, signIn: e?.signIn === "expired" ? "expired" : "kept" }
  }
}

// ---- models -------------------------------------------------------------------

// modelOf turns one text seed row (models-cn.mjs) into the shape magpie reads.
function modelOf(id, m) {
  const input = Array.isArray(m?.input) ? m.input.filter((x) => typeof x === "string" && x !== "text") : []
  const efforts = Array.isArray(m?.efforts) ? m.efforts.filter((x) => typeof x === "string" && x) : []
  const context = Number(m?.context), output = Number(m?.output)
  const reasoning = efforts.length > 0 || !!m?.reasoning
  const variants = efforts.length ? Object.fromEntries(efforts.map((e) => [e, { reasoningEffort: e }])) : undefined
  return {
    id, name: text(m?.name) || id, attachment: input.length > 0, tool_call: true, reasoning,
    ...(variants && { variants }),
    api: { npm: NPM }, provider: { npm: NPM },
    limit: { context: context > 0 ? context : 200_000, output: output > 0 ? output : 32_000 },
    modalities: { input: ["text", ...input], output: ["text"] },
  }
}
const seed = () => Object.fromEntries(Object.entries(MODELS_CN).map(([id, m]) => [id, modelOf(id, m)]))

// imageConfigOf / videoConfigOf are the China media rows as magpie reads them.
function imageConfigOf(id, spec) {
  // The China pages document edits and up to ten reference images on all
  // three Seedream models, but this cut only answers text-to-image: the
  // served model must not advertise an edit endpoint it cannot deliver.
  return {
    id, name: spec.name, attachment: false, tool_call: false, reasoning: false, variants: {},
    modalities: { input: ["text"], output: ["image"] }, limit: { context: 0, output: 0 },
    capabilities: { temperature: false, reasoning: false, attachment: false, toolcall: false, input: { text: true, image: false, audio: false, video: false, pdf: false }, output: { text: false, image: true, audio: false, video: false, pdf: false }, interleaved: false },
    supported_endpoint_types: ["image-generation"],
    api: { id, url: LINK, npm: NPM },
  }
}
const imageConfigModels = () => Object.fromEntries(Object.entries(IMAGE_MODELS_CN).map(([id, spec]) => [id, imageConfigOf(id, spec)]))
function videoConfigOf(id, spec) {
  return {
    id, name: spec.name, attachment: false, tool_call: false, reasoning: false, variants: {},
    modalities: { input: ["text"], output: ["video"] },
    limit: { context: 0, output: 0 }, cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    capabilities: { temperature: false, reasoning: false, attachment: false, toolcall: false, input: { text: true, image: false, audio: false, video: false, pdf: false }, output: { text: false, image: false, audio: false, video: true, pdf: false }, interleaved: false },
    api: { id, url: LINK, npm: NPM },
  }
}
const videoConfigModels = () => Object.fromEntries(Object.entries(VIDEO_MODELS_CN).map(([id, spec]) => [id, videoConfigOf(id, spec)]))

function servedOf(id, m) {
  const c = modelOf(id, m)
  return {
    id, name: c.name, api: { id, url: LINK, npm: NPM }, status: "active", headers: {}, options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } }, limit: c.limit,
    capabilities: { temperature: true, reasoning: c.reasoning, attachment: c.attachment, toolcall: true, input: kinds(c.modalities.input), output: kinds(c.modalities.output), interleaved: false },
    release_date: "", variants: c.variants ?? {},
  }
}

function facts(row, seedRow = {}) {
  const meta = row?.metadata ?? {}
  const architecture = row?.architecture ?? {}
  const modalities = row?.modalities ?? {}
  const caps = row?.capabilities
  const capInput = Array.isArray(caps?.input) ? caps.input : caps?.input && typeof caps.input === "object" ? Object.keys(caps.input).filter((k) => caps.input[k] === true) : []
  const listedInput = Array.isArray(architecture.input_modalities) ? architecture.input_modalities
    : Array.isArray(row?.input_modalities) ? row.input_modalities
      : Array.isArray(modalities.input) ? modalities.input : capInput
  const seedInput = Array.isArray(seedRow?.input) ? seedRow.input : []
  const input = [...new Set([...listedInput, ...seedInput].filter((x) => typeof x === "string" && x !== "text"))]
  const liveReasoning = typeof row?.supports_reasoning === "boolean" ? row.supports_reasoning
    : typeof row?.reasoning === "boolean" ? row.reasoning
      : typeof caps?.reasoning === "boolean" ? caps.reasoning : undefined
  // The gateway puts the output cap in max_completion_tokens (metadata.output_budget
  // repeats it); metadata.context_budget is a larger budget figure, not the cap.
  return {
    name: text(seedRow?.name) || text(row?.name) || undefined,
    context: positive(row?.context_length) || positive(row?.context_window) || positive(meta.context_limit) || positive(row?.limit?.context) || positive(seedRow?.context) || undefined,
    output: positive(row?.max_completion_tokens) || positive(row?.max_output_tokens) || positive(meta.output_budget) || positive(row?.limit?.output) || positive(seedRow?.output) || undefined,
    input, efforts: seedRow?.efforts, reasoning: liveReasoning ?? seedRow?.reasoning,
  }
}

// catalogKind tells which China table a live /v1/models row belongs to.
function catalogKind(row) {
  const id = text(row?.id) || text(row?.model)
  const outs = row?.architecture?.output_modalities ?? row?.modalities?.output ?? []
  const has = (k) => Array.isArray(outs) && outs.includes(k)
  if (has("video") || VIDEO_MODELS_CN[id]) return "video"
  if (has("image") || IMAGE_MODELS_CN[id]) return "image"
  return "text"
}

// modelsOf shapes the China /v1/models catalog as served models. The catalog is
// authoritative for membership: a row only it lists is served, a seed row it
// does not list is dropped once a catalog answered (an account's plan decides
// its models, as on the international site). Image and video rows keep China's
// own tables. A catalog with nothing usable returns null so the caller keeps
// its previous list.
function modelsOf(catalog) {
  const rows = Array.isArray(catalog?.data) ? catalog.data : Array.isArray(catalog?.models) ? catalog.models : Array.isArray(catalog) ? catalog : null
  if (!rows) return null
  const out = {}
  for (const row of rows) {
    const id = text(row?.id) || text(row?.model)
    if (!id) continue
    const kind = catalogKind(row)
    if (kind === "image") {
      if (!IMAGE_MODELS_CN[id]) continue
      const c = imageConfigOf(id, IMAGE_MODELS_CN[id])
      out[id] = { id, name: c.name, api: { id, url: LINK, npm: NPM }, status: "active", headers: {}, options: {}, cost: { input: 0, output: 0, cache: { read: 0, write: 0 } }, limit: { context: 0, output: 0 }, capabilities: c.capabilities, ...(c.max_input_images && { max_input_images: c.max_input_images }), release_date: "", variants: {} }
      continue
    }
    if (kind === "video") {
      if (!VIDEO_MODELS_CN[id]) continue
      const c = videoConfigOf(id, VIDEO_MODELS_CN[id])
      out[id] = { id, name: c.name, api: { id, url: LINK, npm: NPM }, status: "active", headers: {}, options: {}, cost: c.cost, limit: { context: 0, output: 0 }, capabilities: c.capabilities, release_date: "", variants: {} }
      continue
    }
    if (MODELS_CN[id] || positive(row?.context_length) || positive(row?.max_completion_tokens)) out[id] = servedOf(id, facts(row, MODELS_CN[id]))
  }
  return out
}

// mediaIdsOf reads the ids the China media catalog lists. The text catalog
// (/v1/models) names image and video models for every plan — a Go Coding Plan
// sees them there too — but only the plan's media catalog says whether the
// account may use them: a Go account answered { models: [] }, and its media
// requests come back 402 / 403. Media rows are therefore served only when
// this catalog names them; an unreadable catalog (null) keeps what
// /v1/models listed, and a refused one (401/403) denies them, as on the
// international provider.
function mediaIdsOf(body) {
  const rows = Array.isArray(body) ? body : Array.isArray(body?.models) ? body.models : Array.isArray(body?.data) ? body.data : Array.isArray(body?.items) ? body.items : null
  if (!rows) return null
  const ids = new Set()
  for (const r of rows) {
    const id = typeof r === "string" ? r : text(r?.id ?? r?.model ?? r?.model_id)
    if (id) ids.add(id)
  }
  return ids
}
function onlyEntitledMedia(rows, media) {
  if (!media) return rows
  const out = {}
  for (const [id, m] of Object.entries(rows)) {
    const mediaOut = m?.capabilities?.output?.image === true || m?.capabilities?.output?.video === true
    if (mediaOut && !media.has(id)) continue
    out[id] = m
  }
  return out
}

// ---- media: text-to-image and text-to-video on the China task API ------------
//
// Text-to-image goes through China's own OpenAI-compatible /v1/images/generations
// (the international handler's upstream path) — a straight Bearer pass-through.
// Text-to-video has no /v1/videos on the China gateway; it is translated here
// into the /api/v1/media/videos/tasks async flow. Image edits (reference uploads)
// and reference images/videos are not wired in this first media cut.

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const errorJSON = (status, message) => jsonResponse({ error: { message, type: status === 401 ? "authentication_error" : status === 403 ? "permission_error" : status === 429 ? "rate_limit_error" : status < 500 ? "invalid_request_error" : "upstream_error" } }, status)

function encodeVideoId(model, task) { return Buffer.from(JSON.stringify([model, task])).toString("base64url") }
function decodeVideoId(id) { try { const [model, task] = JSON.parse(Buffer.from(String(id), "base64url").toString("utf8")); return { model: text(model), task: text(task) } } catch { return { model: "", task: "" } } }

const given = (v) => v !== undefined && v !== null && v !== ""
const gcd = (a, b) => (b ? gcd(b, a % b) : a)

// sizeOf reads an OpenAI-shaped `size` the way the international handler does:
// "720p" / "4k" is a resolution, "16:9" / "adaptive" a ratio, WIDTHxHEIGHT a
// shape whose nearest allowed ratio the model's table picks (the exact ratio
// when it is one of them).
function sizeOf(size) {
  const value = text(size).toLowerCase()
  if (!value) return {}
  if (value === "auto" || value === "adaptive") return { ratio: "adaptive" }
  if (/^(?:\d{3,4}p|4k)$/.test(value)) return { resolution: value }
  const found = /^(\d{1,5})\s*[x×*:]\s*(\d{1,5})$/.exec(value)
  if (!found) return { bad: true }
  const width = Number(found[1]), height = Number(found[2])
  if (!width || !height) return { bad: true }
  const divisor = gcd(width, height)
  return { ratio: `${width / divisor}:${height / divisor}`, shape: width / height }
}
function nearestRatio({ ratio, shape }, options) {
  if (ratio === "adaptive") return options.includes("adaptive") ? "adaptive" : ""
  if (options.includes(ratio)) return ratio
  const distance = (option) => {
    const [width, height] = option.split(":").map(Number)
    return Math.abs(Math.log(width / height) - Math.log(shape))
  }
  return options.filter((option) => option !== "adaptive").sort((a, b) => distance(a) - distance(b))[0] ?? ""
}

// magpie hands the plugin OpenAI's body: seconds (a string) and size. A
// request carrying references this cut cannot upload is refused, never sent
// with the references silently dropped.
const REFERENCE_FIELDS = ["images", "input_reference", "input_image", "reference_images", "reference_videos", "last_frame", "last_frame_image", "videos"]

// videoRequest reads magpie's OpenAI-shaped POST /v1/videos body into the China
// video task payload, validating the model's ranges from the China table.
function videoRequest(body) {
  const id = text(body?.model)
  const spec = VIDEO_MODELS_CN[id]
  if (!spec) return { error: `unknown Open Design China video model: ${id || "(none)"}` }
  const prompt = text(body?.prompt)
  if (!prompt) return { error: "prompt is required" }
  const payload = { model: id, prompt }
  const carries = (v) => given(v) && !(Array.isArray(v) && v.length === 0)
  const references = REFERENCE_FIELDS.filter((f) => carries(body?.[f]))
  if (references.length) return { error: `reference images and videos are not wired for ${id} on the China site yet (got ${references.join(", ")})` }
  const want = body?.duration ?? body?.seconds
  const duration = given(want) ? Number(want) : 5
  if (!Number.isInteger(duration) || duration < spec.min || duration > spec.max) return { error: `duration must be an integer between ${spec.min} and ${spec.max} seconds for ${id}` }
  payload.duration = duration
  const sized = sizeOf(body?.size)
  if (sized.bad) return { error: "size must be WIDTHxHEIGHT, a ratio such as 16:9, or a resolution such as 720p" }
  const ratioWant = text(body?.ratio) || text(body?.aspect_ratio)
  const ratio = ratioWant ? (ratioWant.toLowerCase() === "auto" ? "adaptive" : ratioWant) : sized.shape ? nearestRatio(sized, spec.ratios) : sized.ratio
  if (ratio) {
    const found = spec.ratios.find((x) => x.toLowerCase() === ratio.toLowerCase())
    if (!found) return { error: `ratio must be one of ${spec.ratios.join(", ")} for ${id}` }
    payload.ratio = found
  } else if (spec.ratios.includes("adaptive")) payload.ratio = "adaptive"
  const resWant = text(body?.resolution) || sized.resolution
  if (resWant) {
    const found = spec.resolutions.find((x) => x.toLowerCase() === resWant.toLowerCase())
    if (!found) return { error: `resolution must be one of ${spec.resolutions.join(", ")} for ${id}` }
    payload.resolution = found
  }
  if (given(body?.generate_audio)) {
    let audio
    if (typeof body.generate_audio === "boolean") audio = body.generate_audio
    else {
      const word = String(body.generate_audio).trim().toLowerCase()
      if (word === "true" || word === "false") audio = word === "true"
    }
    if (audio === undefined) return { error: "generate_audio must be true or false" }
    if (id === "magi-2" && audio === false) return { error: "MAGI-2 always generates native synchronized audio; generate_audio:false is not supported" }
    if (id !== "magi-2") payload.generate_audio = audio
  }
  return { id, payload }
}

const VIDEO_TERMINAL = new Set(["succeeded", "failed", "cancelled", "canceled", "expired"])
const statusOfVideo = (s) => {
  const v = text(s).toLowerCase()
  if (v === "succeeded" || v === "success" || v === "completed" || v === "done") return "completed"
  if (["failed", "error", "cancelled", "canceled", "expired"].includes(v)) return "failed"
  if (["running", "processing", "in_progress", "generating"].includes(v)) return "in_progress"
  return "queued"
}

async function handleVideo(url, init, key) {
  const path = new URL(url).pathname
  const method = String(init?.method ?? "GET").toUpperCase()
  const headers = { accept: "application/json", authorization: `Bearer ${key}` }
  if (path === "/v1/videos" || path === "/v1/videos/") {
    if (method !== "POST") return errorJSON(405, "use POST to start a video")
    let body; try { body = JSON.parse(String(init?.body ?? "{}")) } catch { return errorJSON(400, "body must be JSON") }
    const r = videoRequest(body)
    if (r.error) return errorJSON(400, r.error)
    const res = await globalThis.fetch(`${MEDIA}/videos/tasks`, { method: "POST", headers: { ...headers, "content-type": "application/json", "idempotency-key": randomUUID() }, body: JSON.stringify(r.payload), signal: init?.signal })
    const data = await readJSON(res)
    if (!res.ok) return errorJSON(res.status, said(data, key) || `video task submission answered ${res.status}`)
    const task = text(data?.task_id)
    if (!task) return errorJSON(502, "video task submission returned no task_id")
    return jsonResponse({ id: encodeVideoId(r.id, task), object: "video", created_at: Math.floor(Date.now() / 1000), status: "queued", progress: 0, model: r.id, ...(r.payload.duration !== undefined ? { seconds: String(r.payload.duration) } : {}) })
  }
  const m = /^\/v1\/videos\/([^/]+)(\/content)?\/?$/.exec(path)
  if (!m) return null
  if (method !== "GET") return errorJSON(405, "use GET to read a video")
  let id; try { id = decodeURIComponent(m[1]) } catch { id = m[1] }
  const { model, task } = decodeVideoId(id)
  if (!task) return errorJSON(400, "unknown video id")
  const target = `${MEDIA}/videos/tasks/${encodeURIComponent(task)}${m[2] ? "/content" : ""}`
  const res = await globalThis.fetch(target, { method: "GET", headers, signal: init?.signal })
  if (!m[2]) {
    const data = await readJSON(res)
    if (!res.ok) return errorJSON(res.status, said(data, key) || `video task query answered ${res.status}`)
    const status = statusOfVideo(data?.status)
    const out = { id, object: "video", created_at: Math.floor(Date.now() / 1000), status, progress: Number(data?.progress) || 0, model: text(data?.model) || model }
    const secs = data?.duration ?? data?.seconds
    if (secs !== undefined && secs !== null) out.seconds = String(secs)
    if (status === "failed") out.error = { message: said(data, key) || "video generation failed" }
    return jsonResponse(out)
  }
  if (!res.ok) return errorJSON(res.status, await res.text().catch(() => "") || `video content download answered ${res.status}`)
  const outHeaders = new Headers({ "content-type": res.headers.get("content-type") || "video/mp4" })
  const length = res.headers.get("content-length")
  if (length && !res.headers.has("content-encoding")) outHeaders.set("content-length", length)
  return new Response(res.body, { status: 200, headers: outHeaders })
}

// cnFetch is the provider's fetch: video requests are handled by the China
// task translation above; everything else goes straight to the China host.
async function cnFetch(url, init) {
  const u = new URL(String(url))
  if (u.origin === ORIGIN && u.pathname.startsWith("/v1/videos")) {
    const key = text(String(new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer\s+/i, ""))
    const out = await handleVideo(u.href, init ?? {}, key)
    if (out) return out
  }
  return globalThis.fetch(url, init)
}

export const OpenDesignCNAuthPlugin = async () => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    const was = cfg.provider[ID] ?? {}
    const images = imageConfigModels()
    const videos = videoConfigModels()
    const models = { ...seed(), ...videos, ...images, ...(was.models ?? {}) }
    cfg.provider[ID] = { name: NAME, api: LINK, ...was, npm: NPM, models }
  },
  provider: {
    id: ID,
    async models(provider, { auth } = {}) {
      const key = runtimeKeyOf(auth)
      if (!key) return provider.models
      const pin = pinOf(auth)
      const [res, mediaRes] = await Promise.all([
        api(LINK, "/models", { key, workspace: pin }),
        api(ORIGIN, "/api/v1/media/models", { key, workspace: pin }).catch(() => ({ ok: false, status: 0, body: null })),
      ])
      const body = res.body
      if (res.status === 401 || res.status === 403) {
        throw Object.assign(new Error(`Open Design 中国站拒绝了这个 API Key（HTTP ${res.status}：${said(body, key) || "unauthorized"}）— 请在控制台确认后重新粘贴 · Open Design China refused this API key — paste a China-site key again`), { signIn: "expired" })
      }
      if (!res.ok) return provider.models
      const rows = modelsOf(body)
      if (!rows || !Object.keys(rows).length) return provider.models
      const media = mediaRes.ok ? mediaIdsOf(mediaRes.body) : mediaRes.status === 401 || mediaRes.status === 403 ? new Set() : null
      const kept = onlyEntitledMedia(rows, media)
      return Object.keys(kept).length ? kept : provider.models
    },
  },
  auth: {
    provider: ID,
    usage: async (getAuth) => usageOf(getAuth),
    loader: async (getAuth) => {
      const a = await getAuth().catch(() => null)
      const key = runtimeKeyOf(a)
      return key ? { baseURL: LINK, apiKey: key, fetch: cnFetch } : {}
    },
    methods: [
      { type: "oauth", label: "Open Design 中国站账号（设备码登录）", authorize: () => deviceSignIn() },
      { type: "api", label: "Open Design 中国站 API Key", placeholder: "粘贴中国站 API Key" },
      {
        // an account with plans in more than one workspace: each workspace
        // signs in as an account of its own, exactly as on the international
        // provider. Last, so the usual sign-in stays first and asks nothing.
        type: "oauth",
        label: "Open Design 中国站账号，指定工作区",
        prompts: [
          {
            type: "text",
            key: "workspace",
            message: "Workspace name or ID",
            messages: { zh: "工作区名称或 ID" },
            placeholder: "My Team",
            validate: (v) => (text(v) ? undefined : "Name a workspace · 请填写工作区"),
          },
        ],
        authorize: (inputs) => deviceSignIn(text(inputs?.workspace)),
      },
    ],
  },
})

export const _internal = { ID, NAME, ORIGIN, LINK, MEDIA, NPM, keyOf: (a) => runtimeKeyOf(a) || text(a?.key) || text(a?.access), runtimeKeyOf, controlKeyOf, authOf, deviceSignIn, startDevice, waitForDevice, chooseWorkspace, pinned, allowances, credits, creditCount, usedPercent, windowName, thePlan, money, when, cardsOf, cardsSoonestFirst, cardRows, usageOf, modelOf, servedOf, seed, facts, modelsOf, catalogKind, imageConfigOf, videoConfigOf, imageConfigModels, videoConfigModels, videoRequest, encodeVideoId, decodeVideoId, handleVideo, cnFetch, scrub, said }
