// Direct HTTP transport for Workspace accounts whose Gemini lives at enterprise.gemini.google.com.
//
// The Enterprise app does not use the consumer StreamGenerate RPC. Its replies come from
// aiplatform.clients6.google.com TaskService/CreateTaskBidiStream, a Google WebChannel v8
// bidi stream (the same one the page opens):
//   1. POST count=0                 -> WebChannel session (gsessionid header + SID payload)
//   2. POST count=1&req0___data__=  -> CreateTask protobuf (prompt, model, effort, timezone)
//   3. GET  RID=rpc (long poll)     -> newline-framed JSON chunks; each base64 payload is a
//                                      protobuf task event (thought, narration, answer text, usage)
// This module speaks that protocol directly — no browser at request time.
import { createHash, randomUUID } from "node:crypto"
import { GeminiError, waitFor } from "./gemini.mjs"

const ORIGIN = "https://enterprise.gemini.google.com"
const BIDI = "https://aiplatform.clients6.google.com/ws/google.cloud.aiplatform.v1beta1.TaskService/CreateTaskBidiStream"
const AGENT_VIEWS = "https://discoveryengine.clients6.google.com/v1alpha/managed"
const API_CLIENT = "gemini-enterprise-next/1.0.0"
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36"
// Long generations outlive the deadline that used to cut them: 13,538 completion tokens fitted in
// 300 s, 29,152 in 597 s and 43,255 in 854 s (about 50 tokens/s), so 1200 s leaves room for a
// long answer without one turn holding the account for half an hour.
const ANSWER_WAIT = 1_200_000
// Measured against the Enterprise agent: English filler is read in full up to 1,520,000 characters
// (~322k prompt tokens) and refused from 1,545,000 on. The ceiling is the content (~320k tokens), not
// a character count: a dense Chinese prompt is refused at 600,000 characters already. This only stops
// what no script fits; a denser prompt that is too long is told by serverAborted.
export const ENTERPRISE_MAX_PROMPT = 1_500_000
const fail = (message, code = "gemini_enterprise", status = 502) => new GeminiError(message, { code, status })
const debug = (...a) => { if (process.env.GEMINI_WEB_ENTERPRISE_DEBUG) console.error("[gemini-web enterprise http]", ...a) }

export const cookieHeader = (cookies) => Object.entries(cookies ?? {}).map(([k, v]) => `${k}=${v}`).join("; ")

// What the page sends: SAPISIDHASH over the SAPISID cookie (origin-bound, sha1, per-second timestamp).
export function sapisidHash(cookies, origin = ORIGIN, now = Date.now()) {
  const ts = String(Math.floor(now / 1000))
  const digest = (v) => createHash("sha1").update(`${ts} ${v} ${origin}`).digest("hex")
  const out = []
  if (cookies?.SAPISID) out.push(`SAPISIDHASH ${ts}_${digest(cookies.SAPISID)}`)
  if (cookies?.["__Secure-1PAPISID"]) out.push(`SAPISID1PHASH ${ts}_${digest(cookies["__Secure-1PAPISID"])}`)
  if (cookies?.["__Secure-3PAPISID"]) out.push(`SAPISID3PHASH ${ts}_${digest(cookies["__Secure-3PAPISID"])}`)
  return out.join(" ")
}

function authHeaders(cookies, extra = {}, serverToken = "") {
  return {
    "user-agent": UA,
    "accept-language": "en-US,en;q=0.9",
    "sec-ch-ua": '"Chromium";v="154", "Google Chrome";v="154", "Not A(Brand";v="99"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    origin: ORIGIN,
    referer: ORIGIN + "/",
    "x-goog-authuser": "0",
    "x-goog-api-client": API_CLIENT,
    ...(serverToken ? { "x-server-token": serverToken } : {}),
    cookie: cookieHeader(cookies),
    authorization: sapisidHash(cookies),
    ...extra,
  }
}

const zx = () => Array.from({ length: 12 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("")

// ---------- protobuf wire ----------
const enc = new TextEncoder()
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length } return out }
function varint(n) { const out = []; n = Math.max(0, Math.floor(n)); do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; out.push(b) } while (n); return Uint8Array.from(out) }
const tag = (f, w) => varint(f * 8 + w)
const fVarint = (f, v) => concat(tag(f, 0), varint(v))
const fBytes = (f, b) => concat(tag(f, 2), varint(b.length), b)
const fStr = (f, s) => fBytes(f, enc.encode(s))
const fMsg = (f, parts) => fBytes(f, concat(...parts))

function readVarint(buf, i) { let v = 0, s = 0; while (i < buf.length) { const c = buf[i++]; v += (c & 0x7f) * 2 ** s; if (!(c & 0x80)) return [v, i]; s += 7; if (s > 56) break } throw new Error("bad varint") }
export function fields(buf) {
  const out = []; let i = 0
  while (i < buf.length) {
    let k; [k, i] = readVarint(buf, i)
    const f = k >> 3, w = k & 7
    if (w === 0) { let n; [n, i] = readVarint(buf, i); out.push({ f, w, n }) }
    else if (w === 1) { out.push({ f, w, b: buf.subarray(i, i + 8) }); i += 8 }
    else if (w === 2) { let l; [l, i] = readVarint(buf, i); out.push({ f, w, b: buf.subarray(i, i + l) }); i += l }
    else if (w === 5) { out.push({ f, w, b: buf.subarray(i, i + 4) }); i += 4 }
    else throw new Error("bad wire type " + w)
  }
  return out
}
const text = (b) => Buffer.from(b).toString("utf8")

// The a2ui catalog list the Enterprise page puts into CreateTask (both 1.3.5.7.100 and 1.7).
export const A2UI_CATALOG_URLS = [
  "https://www.gstatic.com/vertexaisearch/a2ui/v0_9/gemini_enterprise_composite_catalog.json",
  "https://google.com/a2ui/catalogs/internal/google_material/v0_2/google_material_catalog.json",
  "https://a2ui.org/specification/v0_9/basic_catalog.json",
  "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
  "https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json",
]
const catalogList = (urls) => fMsg(1, urls.map((u) => fStr(1, u)))

// 1.3.5.2: environment {1: {1: 5 (SKILL_REGISTRY), 2: source, 3: target}...; 18: {1: toolName...}}.
// The page reads this from the workspace defaults; it is the spec.scope of the tasks the page created.
function environmentParts(scope) {
  const parts = []
  const sources = []
  for (const s of scope?.sources ?? scope?.environment?.sources ?? []) {
    const type = s?.type === undefined || s?.type === "SKILL_REGISTRY" ? 5 : s.type
    if (typeof type !== "number" || !s?.source) continue
    sources.push(fMsg(1, [fVarint(1, type), fStr(2, s.source), fStr(3, s.target ?? "./skills")]))
  }
  if (sources.length) parts.push(fMsg(1, sources))
  const tools = scope?.toolNames ?? scope?.unauthorizedTools?.toolNames ?? []
  if (tools.length) parts.push(fMsg(18, tools.map((t) => fStr(1, t))))
  return parts
}

// When an agent runs past its own limits the server ends the run and the *text* of the turn is
// this transport error: it must not be handed back to the client as if it were the answer.
const ABORTED = "error: agent execution terminated"
export const serverAborted = (text) => String(text ?? "").trim().toLowerCase().startsWith(ABORTED)
// The start of an answer that may still turn out to be that error is not shown yet.
export const mayBeAborted = (text) => {
  const s = String(text ?? "").trim().toLowerCase()
  return s !== "" && (ABORTED.startsWith(s) || s.startsWith(ABORTED))
}

// CreateTaskBidiStreamRequest: field 1 = CreateTaskRequest, field 7 = agent.
export function encodeCreateTask(agentName, prompt, { modelId = null, effort = "high", timezone = "UTC", token, scope = null, catalogs = A2UI_CATALOG_URLS, withContent = true } = {}) {
  const suffix = agentName.split("/").pop() || "agent"
  const creationToken = token ?? `u_${suffix}_${randomUUID().replace(/-/g, "").slice(0, 30)}`
  const part = fMsg(10, [fStr(3, prompt)])
  const userContent = fMsg(12, [fStr(1, "user"), fBytes(2, part)])
  const taskConfig = []
  const env = environmentParts(scope)
  if (env.length) taskConfig.push(fMsg(2, env))
  // An attachment host task carries no prompt at all: the page creates one, uploads into it and
  // then creates the chat task that names the uploaded path.
  if (withContent) {
    const content = [userContent]
    if (catalogs?.length) content.push(fMsg(100, [fMsg(141, [fMsg(2, [catalogList(catalogs)])])]))
    taskConfig.push(fMsg(7, content))
  }
  if (modelId) {
    const modelParts = [fStr(1, modelId.startsWith("publishers/") ? modelId : `publishers/google/models/${modelId}`)]
    if (effort) modelParts.push(fStr(3, effort))
    modelParts.push(fVarint(5, 2)) // USER_SELECTED
    taskConfig.push(fMsg(15, modelParts))
  }
  taskConfig.push(fMsg(24, [fVarint(1, 2)]))
  const labelConsent = fMsg(10, [fStr(1, "connector_consent_banner"), fStr(2, "true")])
  const labelToken = fMsg(10, [fStr(1, "creation_token"), fStr(2, creationToken)])
  const taskMsg = fMsg(3, [fStr(4, agentName), fMsg(5, taskConfig), labelConsent, labelToken])
  const createParts = [fStr(1, agentName), fStr(2, creationToken), taskMsg, fMsg(6, [fStr(3, timezone)])]
  if (catalogs?.length) createParts.push(fMsg(7, [fMsg(1, [fMsg(2, [catalogList(catalogs)])])]))
  const createReq = fMsg(1, createParts)
  return concat(createReq, fStr(7, agentName))
}

// ---------- WebChannel v8 frames ----------
// repeat: <decimal character count>\n<JSON array>; the payload is [[index, payload], ...]
// `last` is the index of the last payload read. A long poll names it as AID when it opens again, so
// the server sends what comes after it; what the server sends again all the same is left out here,
// or the answer would hold that part twice.
export class FrameParser {
  constructor() { this.buf = ""; this.last = -1 }
  feed(text) {
    this.buf += text
    const out = []
    for (;;) {
      this.buf = this.buf.replace(/^[\r\n]+/, "")
      const nl = this.buf.indexOf("\n")
      if (nl < 0) break
      const n = Number(this.buf.slice(0, nl).trim())
      if (!Number.isInteger(n) || n < 0) throw new Error("bad WebChannel frame length")
      if (this.buf.length < nl + 1 + n) break
      const json = this.buf.slice(nl + 1, nl + 1 + n)
      this.buf = this.buf.slice(nl + 1 + n)
      const arr = JSON.parse(json)
      for (const item of arr) {
        if (!Array.isArray(item) || item.length < 2) continue
        if (Number.isInteger(item[0])) {
          if (item[0] <= this.last) continue
          this.last = item[0]
        }
        out.push(item[1])
      }
    }
    return out
  }
  // A poll that was cut in the middle of a frame gets that frame again from the start.
  reopen() { this.buf = "" }
  get pending() { return this.buf.trim() !== "" }
}

function partTexts(msg) {
  const texts = []
  for (const f of fields(msg)) if (f.f === 2 && f.w === 2)
    for (const p of fields(f.b)) if (p.f === 10 && p.w === 2)
      for (const t of fields(p.b)) if (t.f === 3 && t.w === 2) texts.push(text(t.b))
  return texts
}

// A later step may send only its own thought: extend the previous one instead of overwriting it.
export function mergeThought(prev, next) {
  if (!next) return prev
  if (next.startsWith(prev)) return next
  if (prev.startsWith(next)) return prev
  return prev ? prev + "\n\n" + next : next
}

// One base64 payload of a WebChannel frame is a protobuf task event.
export function parseStream(buf) {
  const frame = { taskName: null, role: null, text: "", thought: "", taskState: null, cursorToken: null, usage: null, endMarker: false, isNarration: false }
  for (const f of fields(buf)) {
    if (f.f === 1 && f.w === 2) { for (const s of fields(f.b)) if (s.f === 1 && s.w === 2) frame.taskName = text(s.b) }
    else if (f.f === 3 && f.w === 2) {
      for (const e of fields(f.b)) {
        if (e.f === 12 && e.w === 2) frame.cursorToken = text(e.b)
        else if (e.f === 2 && e.w === 2) { for (const st of fields(e.b)) if (st.f === 1 && st.w === 0) frame.taskState = st.n }
        else if (e.f === 1 && e.w === 2) {
          const parts = []
          for (const c of fields(e.b)) {
            if (c.f === 12 && c.w === 2) {
              for (const m of fields(c.b)) {
                if (m.f === 1 && m.w === 2) frame.role = text(m.b)
                else if (m.f === 2 && m.w === 2) { for (const p of fields(m.b)) if (p.f === 10 && p.w === 2) for (const t of fields(p.b)) if (t.f === 3 && t.w === 2) parts.push(text(t.b)) }
              }
            } else if (c.f === 3 && c.w === 2) {
              const th = partTexts(c.b); if (th.length) frame.thought = th.join("")
            }
          }
          if (parts.length) frame.text = parts.join("")
        } else if (e.f === 13 && e.w === 2) {
          const u = { prompt_tokens: 0, completion_tokens: 0, thought_tokens: 0, total_tokens: 0 }
          for (const x of fields(e.b)) if (x.w === 0) { if (x.f === 7) u.prompt_tokens = x.n; else if (x.f === 11) u.completion_tokens = x.n; else if (x.f === 16) u.thought_tokens = x.n; else if (x.f === 6) u.total_tokens = x.n }
          frame.usage = u
        }
      }
    } else if (f.f === 6) frame.endMarker = true
  }
  if (frame.role === "model" && frame.usage && frame.usage.prompt_tokens === 0 && frame.usage.completion_tokens === 0 && frame.usage.total_tokens === 0) frame.isNarration = true
  return frame
}

// WebChannel errors arrive as a { __sm__: { status: [...] } } payload instead of a data frame.
export function webChannelError(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const sm = payload.__sm__
  if (!sm || !Array.isArray(sm.status)) return null
  for (const item of sm.status) {
    for (const entry of Array.isArray(item) ? item : [item]) {
      if (entry && typeof entry === "object" && entry.error && typeof entry.error === "object") {
        const code = typeof entry.error.code === "number" ? entry.error.code : null
        return { code, message: String(entry.error.message ?? entry.error.status ?? "") }
      }
    }
  }
  return null
}

// ---------- agent lookup ----------
const agentCache = new Map()

// The page knows projectNumber; the default agent id comes from the assistant list.
export async function enterpriseAgent({ cookies, project, fetchImpl = fetch, signal } = {}) {
  if (!project) throw fail("Gemini Enterprise 页面里没有 projectNumber。", "gemini_enterprise_page")
  if (!/^\d+$/.test(String(project))) throw fail("Gemini Enterprise 的 projectNumber 无效。", "gemini_enterprise_page", 400)
  const hit = agentCache.get(project)
  if (hit) return hit
  const url = `${AGENT_VIEWS}/projects/${project}/locations/global/collections/default_collection/engines/global-gemini-enterprise/assistants/default_assistant:listAvailableAgentViews`
  const res = await fetchImpl(url, {
    method: "POST",
    headers: authHeaders(cookies, { "content-type": "application/json" }),
    body: JSON.stringify({ filter: 'agent_type=LONG_RUNNING_AGENT AND metadata.agent_type = "default_agent"', pageSize: 10 }),
    signal,
  })
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw signedOut("Gemini Enterprise 会话被拒绝，需要重新登录 Gemini 网页版。")
    throw fail(`Gemini Enterprise 的 agent 列表回复 HTTP ${res.status}。`, "gemini_enterprise_agent", 502)
  }
  const data = await res.json().catch(() => null)
  const view = (data?.agentViews ?? []).find((v) => typeof v?.name === "string" && v.name.includes("/agents/"))
  if (!view) throw fail("Gemini Enterprise 的 agent 列表里没有默认 agent。", "gemini_enterprise_agent")
  const name = `projects/${project}/locations/global/agents/${view.name.split("/").pop()}`
  agentCache.set(project, name)
  return name
}

const API_REST = "https://aiplatform.clients6.google.com/v1beta1"
const scopeCache = new Map()
const SCOPE_TTL = 6 * 60 * 60_000

const scopeOfTask = (task) => {
  const sc = task?.spec?.scope
  if (!sc) return null
  const sources = (sc.environment?.sources ?? []).filter((s) => s?.source).map((s) => ({ type: s.type ?? "SKILL_REGISTRY", source: s.source, target: s.target ?? "./skills" }))
  const toolNames = [...(sc.unauthorizedTools?.toolNames ?? [])]
  return sources.length || toolNames.length ? { sources, toolNames } : null
}

// The page's CreateTask also carries the account environment (skill sources and unauthorized tool
// names). The page reads it from the workspace defaults; its created tasks hold it in spec.scope.
// Our direct turns do not, so look at an older page-created task once and reuse its scope for a while.
export async function enterpriseScope({ cookies, project, fetchImpl = fetch, signal } = {}) {
  if (!project) return null
  const hit = scopeCache.get(project)
  if (hit && Date.now() - hit.at < SCOPE_TTL) return hit.scope
  const agentName = await enterpriseAgent({ cookies, project, fetchImpl, signal })
  const filter = `((parent_task='' AND has_schedule=false AND NOT labels.archived = "true") AND NOT labels.incognito = "true")`
  const qs = new URLSearchParams({ pageSize: "50", filter })
  const listRes = await fetchImpl(`${API_REST}/${agentName}/tasks?${qs}`, { headers: authHeaders(cookies, { "accept-encoding": "identity" }), signal })
  if (!listRes.ok) return null
  const tasks = (await listRes.json().catch(() => null))?.tasks ?? []
  // page-created tasks are the older, unarchived ones: try the tail first, then the newest ones.
  const order = [...tasks].reverse().slice(0, 12).concat(tasks.slice(0, 12))
  const seen = new Set()
  for (const t of order) {
    if (!t?.name || seen.has(t.name)) continue
    seen.add(t.name)
    const detailRes = await fetchImpl(`${API_REST}/${t.name}`, { headers: authHeaders(cookies, { "accept-encoding": "identity" }), signal })
    if (!detailRes.ok) continue
    const scope = scopeOfTask(await detailRes.json().catch(() => null))
    if (scope) { scopeCache.set(project, { at: Date.now(), scope }); return scope }
  }
  return null
}

// ---------- the turn ----------
const signedOut = (message) => new GeminiError(message, { code: "gemini_signed_out", status: 401, signIn: true })

// One turn at a time per account (the lane key is the account's project). After a turn settles the
// lane waits a short gap before the next one starts, so a fast agent loop does not fire back-to-back.
const lanes = new Map()
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const MIN_GAP_MS = () => { const v = Number(process.env.GEMINI_WEB_ENTERPRISE_MIN_GAP_MS ?? 250); return Number.isFinite(v) && v >= 0 ? v : 250 }
const retryBackoffs = () => (process.env.GEMINI_WEB_ENTERPRISE_RETRY_BACKOFF_MS ?? "1500,4000").split(",").map(Number).filter((n) => Number.isFinite(n) && n >= 0)

async function acquireSlot(key, signal) {
  const lane = lanes.get(key) ?? { tail: Promise.resolve(), last: 0 }
  lanes.set(key, lane)
  const prev = lane.tail
  let release
  lane.tail = new Promise((r) => { release = r })
  try {
    await waitFor(prev, signal)
    signal?.throwIfAborted()
    const gap = lane.last + MIN_GAP_MS() - Date.now()
    if (gap > 0) await waitFor(pause(gap), signal)
    signal?.throwIfAborted()
  } catch (err) { prev.then(release, release); throw err }
  return () => { lane.last = Date.now(); release() }
}

// ---------- attachments ----------
const UPLOAD_BASE = "https://aiplatform.clients6.google.com/upload/v1beta1"
const TASK_RE = /^projects\/[^/]+\/locations\/[^/]+\/agents\/[^/]+\/tasks\/[^/]+$/

// A file reaches the agent through a task workspace: the page creates a task with no prompt at
// all, uploads into it (resumable upload) and then creates the chat task whose prompt names the
// path as [Task file: /workspace/userdata/<name>].
export async function enterpriseHostTask({ cookies, project, fetchImpl = fetch, signal, serverToken = "", timeoutMs = 30_000 } = {}) {
  const agentName = await enterpriseAgent({ cookies, project, fetchImpl, signal })
  const h = (extra) => authHeaders(cookies, extra, serverToken)
  const t = (ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
  let rid = 10000 + Math.floor(Math.random() * 80000)
  const qs0 = new URLSearchParams({ VER: "8", RID: String(rid), CVER: "22", "X-HTTP-Session-Id": "gsessionid", zx: zx(), t: "1" })
  const res = await fetchImpl(`${BIDI}?${qs0}`, { method: "POST", signal: t(30_000), body: "count=0", headers: h({ "content-type": "application/x-www-form-urlencoded", "x-webchannel-content-type": "application/x-protobuf", "accept-encoding": "identity" }) })
  if (!res.ok) throw httpFail(res.status)
  const gsessionid = (res.headers.get("x-http-session-id") ?? "").trim()
  let sid = ""
  for (const payload of new FrameParser().feed(await res.text())) {
    if (Array.isArray(payload) && payload[0] === "c" && typeof payload[1] === "string") { sid = payload[1]; break }
  }
  if (!gsessionid || !sid) throw fail("Gemini Enterprise 的 WebChannel 握手没有返回会话。", "gemini_enterprise_stream")
  rid += 1
  const proto = encodeCreateTask(agentName, "", { withContent: false })
  const qs1 = new URLSearchParams({ VER: "8", gsessionid, SID: sid, RID: String(rid), AID: "0", zx: zx(), t: "1" })
  const body = new URLSearchParams({ count: "1", ofs: "0", req0___data__: Buffer.from(proto).toString("base64") }).toString()
  const posted = await fetchImpl(`${BIDI}?${qs1}`, { method: "POST", signal: t(30_000), body, headers: h({ "content-type": "application/x-www-form-urlencoded", "accept-encoding": "identity" }) })
  if (!posted.ok) throw httpFail(posted.status)
  await posted.text().catch(() => "")
  rid += 1
  const qs2 = new URLSearchParams({ gsessionid, VER: "8", RID: "rpc", SID: sid, AID: "0", CI: "0", TYPE: "xmlhttp", zx: zx(), t: "1" })
  const stream = await fetchImpl(`${BIDI}?${qs2}`, { method: "GET", signal: t(timeoutMs), headers: h({ "accept-encoding": "identity" }) })
  if (!stream.ok) throw httpFail(stream.status)
  const parser = new FrameParser(), decoder = new TextDecoder()
  let taskName = ""
  try {
    for await (const chunk of stream.body) {
      for (const item of parser.feed(decoder.decode(chunk, { stream: true }))) {
        const payload = Array.isArray(item) ? item[0] : item
        if (typeof payload !== "string") continue
        try { const frame = parseStream(Buffer.from(payload, "base64")); if (frame.taskName) { taskName = frame.taskName; break } } catch {}
      }
      if (taskName) break
    }
  } finally { terminate({ cookies, gsessionid, sid, rid, fetchImpl, serverToken }).catch(() => {}) }
  if (!taskName) throw fail("Gemini Enterprise 没有为附件建立任务。", "gemini_enterprise_upload")
  return taskName
}

export const safeFileName = (name, fallback = "file") => {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? ""
  const clean = base.replace(/[^\w.-]+/g, "_").replace(/^[._]+/, "").slice(0, 80)
  return clean || fallback
}

// Where a file of this name lies for the agent; the prompt names it there.
export const taskFile = (name) => `[Task file: /workspace/userdata/${safeFileName(name)}]`

const googleURL = (url) => {
  try { const u = new URL(url); return u.protocol === "https:" && /(^|\.)(google|googleapis)\.com$/.test(u.hostname) } catch { return false }
}

export async function enterpriseUpload({ cookies, taskName, name, mime = "application/octet-stream", bytes, fetchImpl = fetch, signal, serverToken = "" } = {}) {
  if (!TASK_RE.test(String(taskName ?? ""))) throw fail("Gemini Enterprise 的附件任务名无效。", "gemini_enterprise_upload", 400)
  if (!bytes?.length) throw fail("附件是空的。", "gemini_enterprise_upload", 400)
  const file = safeFileName(name)
  const within = (ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
  const started = await fetchImpl(`${UPLOAD_BASE}/${taskName}:upload`, {
    method: "POST", signal: within(30_000),
    headers: authHeaders(cookies, {
      "content-type": "application/json",
      "x-goog-upload-protocol": "resumable",
      "x-goog-upload-command": "start",
      "x-goog-upload-file-name": file,
      "x-goog-upload-header-content-type": mime,
      "x-goog-upload-header-content-length": String(bytes.length),
    }, serverToken),
    body: JSON.stringify({ path: `/workspace/userdata/${file}` }),
  })
  if (!started.ok) throw httpFail(started.status)
  const url = started.headers.get("x-goog-upload-url")
  await started.text().catch(() => "")
  if (!url) throw fail("Gemini Enterprise 没有返回附件上传地址。", "gemini_enterprise_upload")
  // The account's cookies go with the upload, so only to Google.
  if (!googleURL(url)) throw fail("Gemini Enterprise 返回的附件上传地址不是 Google 的。", "gemini_enterprise_upload")
  const put = await fetchImpl(url, {
    method: "PUT", signal: within(300_000),
    headers: authHeaders(cookies, { "content-type": mime, "x-goog-upload-command": "upload, finalize", "x-goog-upload-offset": "0" }, serverToken),
    body: bytes,
  })
  if (!put.ok) throw httpFail(put.status)
  await put.text().catch(() => "")
  return `/workspace/userdata/${file}`
}

// Retried only when nothing has been shown to the caller yet (no answer/thought sent downstream).
const retryable = (e) => e?.retryable === true

export async function enterpriseChat(prompt, { cookies, project, model = "gemini-auto", effort = "high", signal, onUpdate, fetchImpl = fetch, timezone, archive = true, serverToken = "", scope, files = [] } = {}) {
  if (!cookies?.SAPISID) throw signedOut("Gemini Enterprise 账号缺少 cookies。")
  if (prompt.length > ENTERPRISE_MAX_PROMPT) throw fail("Prompt exceeds Gemini Web limit.", "context_length_exceeded", 413)
  signal?.throwIfAborted()
  const release = await acquireSlot(project || "enterprise", signal)
  let host = ""
  try {
    let emitted = false
    const track = (u) => { if (u && (u.text || u.reasoning)) emitted = true; onUpdate?.(u) }
    let env = scope
    if (env === undefined) {
      try { env = await enterpriseScope({ cookies, project, fetchImpl, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000) }) } catch (err) { signal?.throwIfAborted(); env = null }
    }
    debug("scope", env ? `${env.sources.length} skills, ${env.toolNames.length} tools` : "none")
    // Attachments are uploaded once, before the turn: the chat task then names them in its prompt.
    let text = prompt
    if (files.length) {
      host = await enterpriseHostTask({ cookies, project, fetchImpl, signal, serverToken })
      for (const f of files) {
        debug("attached", await enterpriseUpload({ cookies, taskName: host, name: f.name, mime: f.mime, bytes: f.bytes, fetchImpl, signal, serverToken }))
        // A prompt that has the file at its own place in the conversation keeps it there.
        if (!text.includes(taskFile(f.name))) text += taskFile(f.name)
      }
    }
    let lastError
    const backoffs = retryBackoffs()
    for (let attempt = 0; attempt < 1 + backoffs.length; attempt++) {
      if (attempt) await waitFor(pause(backoffs[attempt - 1]), signal)
      try { return await run(text, { cookies, project, model, effort, signal, onUpdate: track, fetchImpl, timezone, archive, serverToken, scope: env }) }
      catch (err) { lastError = err; if (emitted || !retryable(err)) throw err; debug("retry", attempt + 1, err?.message) }
    }
    throw lastError
  } finally {
    if (archive && host) archiveTask({ cookies, taskName: host, fetchImpl, serverToken }).catch(() => {})
    release()
  }
}

async function run(prompt, { cookies, project, model, effort, signal, onUpdate, fetchImpl, timezone, archive, serverToken, scope }) {
  const deadline = Date.now() + ANSWER_WAIT
  const h = (extra) => authHeaders(cookies, extra, serverToken)
  const timeout = (ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
  const tz = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  let gsessionid = "", sid = "", rid = 10000 + Math.floor(Math.random() * 80000), taskName = ""
  try {
    const agentName = await enterpriseAgent({ cookies, project, fetchImpl, signal: timeout(30_000) })
    debug("agent", agentName)

    // 1. handshake: POST count=0 -> gsessionid header + ["c", SID] payload
    {
      const qs = new URLSearchParams({ VER: "8", RID: String(rid), CVER: "22", "X-HTTP-Session-Id": "gsessionid", zx: zx(), t: "1" })
      const res = await fetchImpl(`${BIDI}?${qs}`, {
        method: "POST", signal: timeout(30_000), body: "count=0",
        headers: h({ "content-type": "application/x-www-form-urlencoded", "x-webchannel-content-type": "application/x-protobuf", "accept-encoding": "identity" }),
      })
      if (!res.ok) throw httpFail(res.status)
      gsessionid = (res.headers.get("x-http-session-id") ?? "").trim()
      const events = new FrameParser().feed(await res.text())
      for (const payload of events) {
        if (Array.isArray(payload) && payload[0] === "c" && typeof payload[1] === "string") { sid = payload[1]; break }
      }
      if (!gsessionid || !sid) throw fail("Gemini Enterprise 的 WebChannel 握手没有返回会话。", "gemini_enterprise_stream")
    }
    rid += 1
    debug("handshake ok")

    // 2. the CreateTask protobuf
    const modelId = model && model !== "gemini-auto" ? model : null
    const proto = encodeCreateTask(agentName, prompt, { modelId, effort, timezone: tz, scope })
    {
      const qs = new URLSearchParams({ VER: "8", gsessionid, SID: sid, RID: String(rid), AID: "0", zx: zx(), t: "1" })
      const body = new URLSearchParams({ count: "1", ofs: "0", req0___data__: Buffer.from(proto).toString("base64") }).toString()
      const res = await fetchImpl(`${BIDI}?${qs}`, {
        method: "POST", signal: timeout(30_000), body,
        headers: h({ "content-type": "application/x-www-form-urlencoded", "accept-encoding": "identity" }),
      })
      if (!res.ok) throw httpFail(res.status)
      await res.text().catch(() => "")
    }
    rid += 1
    debug("task sent")

    // 3. long-poll GET streams the task events until the task settles
    {
      const parser = new FrameParser()
      let answer = "", thought = "", sawRunning = false, done = false, succeeded = false, usage = null
      const show = () => onUpdate?.({ text: mayBeAborted(answer) ? "" : answer, reasoning: thought })
      const consume = (payload) => {
        if (payload && typeof payload === "object" && !Array.isArray(payload)) {
          const we = webChannelError(payload)
          if (we) {
            const err = fail(`Gemini Enterprise 的 WebChannel 错误：${we.message || we.code}`, "gemini_enterprise_stream", we.code === 429 ? 429 : 502)
            err.retryable = we.code === 429 || we.code >= 500
            throw err
          }
          return
        }
        // A WebChannel payload is an array: ["noop"], ["<base64 proto>"], ["stop"], ...
        const first = Array.isArray(payload) ? payload[0] : payload
        debug("payload", String(first).slice(0, 80))
        if (first === "stop" || first === "close") { done = true; return }
        if (first === "noop" || first === "c") return
        if (typeof first === "string") {
          const frame = parseStream(Buffer.from(first, "base64"))
          if (frame.taskName) taskName = frame.taskName
          debug("frame", JSON.stringify({ state: frame.taskState, role: frame.role, text: frame.text.slice(0, 60), thought: frame.thought.slice(0, 40), total: frame.usage?.total_tokens, narration: frame.isNarration, task: frame.taskName?.split("/").pop() }))
          if (frame.taskState === 2) sawRunning = true
          else if (frame.taskState !== null && frame.taskState !== 0 && frame.taskState !== 1) throw fail(`Gemini Enterprise 的 task 状态异常：${frame.taskState}`, "gemini_enterprise_task")
          if (frame.thought) {
            const next = mergeThought(thought, frame.thought)
            if (next !== thought) { thought = next; show() }
          }
          if (frame.role === "model" && !frame.isNarration && frame.text) {
            answer += frame.text
            show()
          }
          if (frame.usage && frame.usage.total_tokens > 0) usage = frame.usage
          if (frame.taskState === 1 && (sawRunning || answer)) { succeeded = true; done = true }
        }
      }
      // The server closes a long poll after about a minute while the task keeps running, and a
      // generation that takes minutes can outlive several sockets (undici reports "terminated"),
      // so the poll is opened again until the task settles or the deadline passes. for-await
      // covers both a Web ReadableStream and the Node IncomingMessage fallback (no getReader).
      let polls = 0, pollFailures = 0, quiet = 0
      while (!done && Date.now() < deadline) {
        polls += 1
        const before = parser.last, opened = Date.now()
        parser.reopen()
        const decoder = new TextDecoder()
        try {
          const qs = new URLSearchParams({ gsessionid, VER: "8", RID: "rpc", SID: sid, AID: String(Math.max(0, parser.last)), CI: "0", TYPE: "xmlhttp", zx: zx(), t: "1" })
          // identity keeps the Node IncomingMessage fallback (nodeRequestFetch) readable: it does not unzip.
          const res = await fetchImpl(`${BIDI}?${qs}`, { method: "GET", signal: timeout(Math.max(1000, deadline - Date.now())), headers: h({ "accept-encoding": "identity" }) })
          // A task that is running already is not given up over one poll the server refused to open.
          if (!res.ok) throw Object.assign(httpFail(res.status), { reopen: polls > 1 && (res.status === 429 || res.status >= 500) })
          for await (const chunk of res.body) {
            for (const payload of parser.feed(decoder.decode(chunk, { stream: true }))) consume(payload)
            if (done) break
          }
          pollFailures = 0
        } catch (err) {
          signal?.throwIfAborted()
          if (err instanceof GeminiError && !err.reopen) throw err
          if (done) break
          if (++pollFailures > 5) throw err
          debug("long poll failed", pollFailures, String(err?.message ?? err).slice(0, 60))
          await waitFor(pause(500 * pollFailures), signal)
          continue
        }
        if (!done) {
          // A server that closes each poll at once with nothing new is asked less and less often.
          quiet = parser.last > before || Date.now() - opened > 5000 ? 0 : quiet + 1
          debug("long poll closed, reconnecting", polls)
          await waitFor(pause(Math.min(5000, 200 * 2 ** Math.min(quiet, 5))), signal)
        }
      }
      // The agent answers an over-long request with this transport text as if it were the reply.
      if (serverAborted(answer)) throw fail("Gemini Enterprise 的 agent 在读请求时被服务端中止（请求超出该 agent 的上下文）。请压缩上下文后再试。", "context_length_exceeded", 413)
      if (!succeeded) {
        // Anything already streamed back is still the model's own text: keep it rather than lose it.
        if (answer.trim()) { debug("partial answer", answer.length, "chars; the task never reported completion"); return { text: answer, reasoning: thought, partial: true } }
        const err = fail("Gemini Enterprise 的流在任务完成前结束了。", "gemini_enterprise_stream")
        err.retryable = true
        throw err
      }
      if (!answer.trim()) throw fail("Gemini Enterprise 返回了空答案。", "gemini_enterprise_stream")
      debug("answer", answer.length, "chars, usage", JSON.stringify(usage))
      return { text: answer, reasoning: thought }
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.name === "TimeoutError" || error?.name === "AbortError") throw fail("Gemini Enterprise 回复超时。", "gemini_timeout", 504)
    if (error instanceof GeminiError) throw error
    const e = fail("Gemini Enterprise 请求失败：" + String(error?.message ?? error).slice(0, 200))
    e.retryable = true // network / parse failures are worth a retry when nothing was shown yet
    throw e
  } finally {
    if (gsessionid && sid) terminate({ cookies, gsessionid, sid, rid, fetchImpl, serverToken }).catch(() => {})
    if (archive && taskName) archiveTask({ cookies, taskName, fetchImpl, serverToken }).catch(() => {})
  }
}

function httpFail(status) {
  if (status === 401 || status === 403) return signedOut("Gemini Enterprise 会话被拒绝，需要重新登录 Gemini 网页版。")
  const e = fail(`Gemini Enterprise 的接口回复 HTTP ${status}。`, status === 429 ? "gemini_rate_limited" : "gemini_enterprise_http", status === 429 ? 429 : 502)
  e.retryable = status === 429 || status >= 500
  return e
}

// Best-effort: archive the task this turn created, so it does not pile up in the Enterprise history.
function archiveTask({ cookies, taskName, fetchImpl = fetch, serverToken = "" }) {
  if (!/^projects\/[^/]+\/locations\/[^/]+\/agents\/[^/]+\/tasks\/[^/]+$/.test(taskName)) return Promise.resolve()
  const url = `https://aiplatform.clients6.google.com/v1beta1/${taskName}?updateMask=labels.archived`
  return fetchImpl(url, {
    method: "PATCH",
    headers: authHeaders(cookies, { "content-type": "application/json" }, serverToken),
    body: JSON.stringify({ name: taskName, labels: { archived: "true" } }),
    signal: AbortSignal.timeout(5000),
  }).then((r) => { debug("archive", r.status); return r.text() }).catch(() => {})
}

// Best-effort: close the WebChannel session the way the page does.
function terminate({ cookies, gsessionid, sid, rid, fetchImpl = fetch, serverToken = "" }) {
  const qs = new URLSearchParams({ VER: "8", gsessionid, SID: sid, RID: String(rid), TYPE: "terminate", zx: zx() })
  return fetchImpl(`${BIDI}?${qs}`, {
    method: "POST", body: "",
    headers: authHeaders(cookies, { "content-type": "application/x-www-form-urlencoded;charset=utf-8", "accept-encoding": "identity" }, serverToken),
    signal: AbortSignal.timeout(5000),
  }).then((r) => r.text()).catch(() => {})
}
