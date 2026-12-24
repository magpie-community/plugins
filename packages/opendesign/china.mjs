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

import { createHash, randomUUID } from "node:crypto"
import { homedir, hostname } from "node:os"
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { MODELS_CN, IMAGE_MODELS_CN, VIDEO_MODELS_CN } from "./models-cn.mjs"
import { workspaceHeaders } from "./video.mjs"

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

// the vendor names a window in English; the Chinese half of a message reads
// badly with it spliced in, so the name is translated for that half only.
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
const HELP_URL = "https://opendesign.cn/cloud/dashboard#od-modal=reset-cards"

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
  const r = await api(ORIGIN, CARDS + q, { key: controlKey, signal })
  if (r.status === 401 || r.status === 403) throw signInExpired()
  if (!r.ok) throw new Error(`the reset-card read answered ${r.status} (${said(r.body) || "no reading"}) · 读取重置卡失败：${r.status}`)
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
      r = await api(ORIGIN, path, { key: controlKey, method: "POST", body, signal })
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
    r = await api(ORIGIN, `/api/v1/reset-operations/${encodeURIComponent(op.operationId)}`, { key: controlKey, signal })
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
const refusedReset = (r) => new Error(`the reset was refused · 重置卡被拒绝：${said(r?.body) || `answered ${r?.status ?? 0}`.slice(0, 160)}`)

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


async function workspaceOf(controlKey, pin, signal) {
  if (pin) return { id: pin, selectedId: pin }
  const r = await api(ORIGIN, "/api/v1/workspaces/current", { key: controlKey, signal })
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("Open Design refused the account's sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。"), { signIn: "expired" })
  if (!r.ok) throw new Error(`the workspace read answered ${r.status} (${said(r.body) || "no reading"})`)
  return { id: text(r.body?.workspaceId), selectedId: text(r.body?.workspaceId) }
}

// usageOf reads the China account's allowance: Coding Plan windows (5h / 7d),
// wallet balance, reset cards, and — where magpie runs card actions — the
// actions to spend one or ask for them. An API-key sign-in has no control key,
// so it cannot read the allowance — the same limit as the international site.
async function usageOf(getAuth, { cardActions = false, store = null } = {}) {
  const a = await getAuth().catch(() => null)
  const controlKey = controlKeyOf(a)
  if (!controlKey) return { windows: [], error: "Signed in with an API key: the allowance needs the account sign-in. · 用 API key 登录时读不到套餐额度，需要改成账号登录。", signIn: "kept" }
  const signal = AbortSignal.timeout(30_000)
  try {
    const pin = pinOf(a)
    const ws = await workspaceOf(controlKey, pin, signal)
    const id = ws.id
    if (!id) return { windows: [], error: "Open Design usage: this account has no workspace to read.", signIn: "kept", ...(cardActions ? { actions: [{ id: HELP, label: HELP_LABEL }] } : {}) }
    const preflight = await api(ORIGIN, `/api/v1/workspaces/${encodeURIComponent(id)}/billing/preflight`, { key: controlKey, signal })
    if (preflight.status === 401 || preflight.status === 403) return { windows: [], error: "Open Design refused the account's sign-in — sign in again. · Open Design 拒绝了这个账号的登录，请重新登录。", signIn: "expired", ...(cardActions ? { actions: [{ id: HELP, label: HELP_LABEL }] } : {}) }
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
    const first = cardToSpend(cards)
    if (cards) out.resets = { count: cards.length, ...(first?.expiresAt && { until: first.expiresAt }), each: cardRows(cards) }
    let carried = null
    try {
      if (store) {
        const ids = accountIdsOf(a, controlKey)
        carried = store.read().find((e) => e.ids.some((id) => ids.includes(id))) ?? null
      }
    } catch (e) {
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

async function handleVideo(url, init, key, workspace = "") {
  const path = new URL(url).pathname
  const method = String(init?.method ?? "GET").toUpperCase()
  // the workspace an account was signed in to bills the task, as the international
  // handler's transport carries it on every media request
  const headers = { accept: "application/json", authorization: `Bearer ${key}`, ...workspaceHeaders(workspace) }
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
// task translation above; a request to the China host carries the workspace the
// account was signed in to (x-vela-workspace-id), and a request to any other host
// is passed through exactly as it came.
async function cnFetch(url, init, workspace = "") {
  const req = url instanceof Request ? url : null
  const u = new URL(req ? req.url : String(url))
  if (u.origin !== ORIGIN) return globalThis.fetch(url, init)
  // the caller's headers, from init or from a Request input; copied before the
  // workspace is set, so every other header the SDK sent stays as it was
  const headers = new Headers(init?.headers ?? req?.headers ?? undefined)
  const pin = workspaceHeaders(workspace)
  const pinned = Object.keys(pin).length > 0
  if (pinned) for (const [name, value] of Object.entries(pin)) headers.set(name, value)
  // a pinned sign-in hands the merged headers on to the global fetch; with no
  // workspace chosen the request is passed through exactly as it came
  const outgoing = pinned ? { ...(init ?? {}), headers } : init
  if (u.pathname.startsWith("/v1/videos")) {
    const key = text(String(headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""))
    const videoInit = { ...(req ? { method: req.method, signal: req.signal } : {}), ...(outgoing ?? {}), headers }
    const out = await handleVideo(u.href, videoInit, key, workspace)
    if (out) return out
  }
  return globalThis.fetch(url, outgoing)
}

export const OpenDesignCNAuthPlugin = async (input) => {
  // magpie's own switch: true only where a card action is shown and run.
  const cardActions = Boolean(input?.magpie?.cardActions)
  const store = storeOf(text(input?.stateDirectory) || STATE_DIR)
  const running = new Map()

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
      const fresh = carried ? null : await workspaceOf(controlKey, pin, bound)
      const workspaceId = carried?.workspaceId || fresh.id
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
      // a catalog this plugin cannot read keeps the list it had; a readable
      // catalog is authoritative even when it is empty or holds no row this
      // plugin serves (a plan with no models must not be shown the seed)
      if (rows === null) return provider.models
      const media = mediaRes.ok ? mediaIdsOf(mediaRes.body) : mediaRes.status === 401 || mediaRes.status === 403 ? new Set() : null
      return onlyEntitledMedia(rows, media)
    },
  },
  auth: {
    provider: ID,
    action,
    usage: async (getAuth) => usageOf(getAuth, { cardActions, store }),
    loader: async (getAuth) => {
      const a = await getAuth().catch(() => null)
      const key = runtimeKeyOf(a)
      // the chosen workspace rides every request the loader's fetch makes to the
      // China host, as the international provider's signFor does: the catalog,
      // chat, images and video tasks are all billed there
      return key ? { baseURL: LINK, apiKey: key, fetch: (url, init) => cnFetch(url, init, pinOf(a)) } : {}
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
  }
}

export const _internal = { ID, NAME, ORIGIN, LINK, MEDIA, NPM, keyOf: (a) => runtimeKeyOf(a) || text(a?.key) || text(a?.access), runtimeKeyOf, controlKeyOf, authOf, deviceSignIn, startDevice, waitForDevice, chooseWorkspace, pinned, allowances, credits, creditCount, usedPercent, windowName, thePlan, money, when, cardsOf, cardsSoonestFirst, cardRows, usageOf, modelOf, servedOf, seed, facts, modelsOf, catalogKind, imageConfigOf, videoConfigOf, imageConfigModels, videoConfigModels, videoRequest, encodeVideoId, decodeVideoId, handleVideo, cnFetch, scrub, said }
