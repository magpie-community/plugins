// Qoder's subscriptions as OpenCode provider plugins, one for each of its
// sites, whose accounts exist only on their own:
//   - qoder: the international site, qoder.com
//   - qoder-cn: Qoder CN, qoder.cn (Alibaba Cloud or phone sign-in)
//   - qoder-team: Qoder CN's Teams (团队版) households, signed in on
//     qoder.com.cn, the domain their organization's console lives on
//
// Qoder is signed in to the way its desktop client is: a PKCE device flow
// (qoder.com's page, then a poll of openapi.qoder.sh for the device token),
// whose device token is traded for the job token the model calls use. The
// job token is refreshed with its refresh token before it runs out; Qoder
// spends a refresh token once, so the new pair is saved straight away.
//
// Qoder's models are served on the API its client talks to, api3.qoder.sh's
// agent_chat_generation SSE, signed with the client's COSY envelope and sent
// in its body codec. The fetch here takes the chat completion OpenCode sends,
// writes it as Qoder's request, and turns Qoder's reply back into one; tool
// calls Qoder writes as XML in its text are lifted out as tool calls.
//
// The protocol (endpoints, COSY envelope, body codec, device flow) is ported
// from magpie's internal/qoder, which ported it from CLIProxyAPI's qoder
// support (https://github.com/ufec/CLIProxyAPI, MIT).
//
// Qoder CN speaks the same protocol on its own hosts, as Qoder CN's CLI
// (@qodercn-ai/qoderclicn 1.1.65) builds them in for its "cn" build: the
// sign-in page on qoder.cn, accounts on openapi.qoder.com.cn and models on
// gateway.qoder.com.cn, with the device-flow client id that CLI sends in
// production and no redirect_uri. That CLI chats on the device token itself;
// if qoder.cn won't trade it for a job token, the account does the same.
//
// Qoder CN's Teams (团队版) plans are an organization's seats: members are
// invited by email, phone or the organization's SSO, and the organization is
// managed on qoder.com.cn. qoder.com.cn and qoder.cn serve the same app
// (measured 2026-11-27: the same bytes at / and /users/sign-in, and the same
// device page), so a Teams account speaks the protocol above on the same
// hosts. qoder-team signs in on qoder.com.cn, where the organization's SSO
// and its invitation links point, and keeps the organization its user info
// names (organization_id / organization_name). The account is named for that
// organization, so the same person's personal account on qoder-cn stays a
// row of its own.
//
// A Qoder CN enterprise VPC account (yetone/magpie#312) is signed in to with
// its own method, which asks for the enterprise's instance name. Its calls go
// to the same paths on the instance's own hosts, as Qoder CN's CLI 1.1.64
// rewrites them once a VPC instance is set: qoder.cn becomes
// <instance>.vpc.qoder.com.cn, openapi.qoder.com.cn becomes
// <instance>-openapi.vpc.qoder.com.cn, and gateway.qoder.com.cn becomes
// <instance>-gateway.vpc.qoder.com.cn. The instance is kept on the account,
// and an account with none is served as before.
import { createCipheriv, createDecipheriv, createHash, publicEncrypt, randomBytes, randomUUID, constants } from "node:crypto"
import { execFile } from "node:child_process"
import { readFile, readdir, stat } from "node:fs/promises"
import { STATUS_CODES } from "node:http"
import { homedir, hostname } from "node:os"
import { join, resolve, win32 } from "node:path"
import { domainToASCII } from "node:url"

const CHAT_PATH = "/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1"
const MODELS_PATH = "/algo/api/v2/model/list?Encode=1"
// The build the envelope claims. It has to be the one Qoder's desktop app
// talks through — the worker runtime bundled in the app — because the
// envelope also says Cosy-ClientType: 10 (desktop) and carries that app's
// machine identity; the CLI's channel publishes a different, later number
// that no desktop build runs. Taken from app 0.6.8 (both feeds, Qoder
// and Qoder CN, released 2026-12-10), whose bundled worker runtime's
// runtime-info.json names 1.1.107-hotfix.5, the number its envelope
// (Cosy-Version) says; its chat body is 0.5.20's field for field. 0.6.6
// named 1.1.102-hotfix.6 (plugins#2186: a Qoder CN account was queued
// in a frozen p4 again on 12-11, after 0.6.8 shipped), 0.5.20
// 1.1.96-hotfix.8, and 0.4.8 1.1.69: sending that, every request of
// one Qoder CN account was queued again after each wait, while the app
// answered the same account at once (plugins#1560). Raise it when the app
// moves, not when the CLI does.
const COSY_VERSION = "1.1.107-hotfix.5"
const SIGN_IN_TIMEOUT = 15 * 60 * 1000
const REFRESH_LEAD = 5 * 60 * 1000 // a chat token this close to its end is refreshed before a request
const RENEW_LEAD = 10 * 60 * 1000 // and this close, magpie renews it ahead of time (auth.refresh)
const KEEP_SPENT_MS = 60 * 60 * 1000 // how long what a spent refresh token gave is remembered
const RELOGIN_GAP = 5 * 60 * 1000 // a token renewed this recently that Qoder refuses isn't renewed again
// the waits, one after another, for a save another process of magpie's may
// be making when Qoder turned a refresh token away: the two spent it at
// once, and the one Qoder answered saves what it got a moment after. The
// sign-in has expired only once the store still holds the token turned
// away after them (plugins#1909).
const SETTLE_MS = [250, 500, 750]
const DAY = 24 * 60 * 60 * 1000
const CHAT = "@ai-sdk/openai-compatible"

// Qoder's embedded 1024-bit RSA key (from the client's cosy source): it wraps
// the per-request AES key of the COSY Authorization header.
const RSA_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`

const QODER_SYS = "You are a Qoder agent. Use the instructions below and the tools available to you to assist the user."

// Qoder answers a system prompt that opens with Claude Code's identity
// line with 400 "Cannot find model", on any model; the same request with
// only that line swapped for the Claude Agent SDK's goes through (ByFanX
// on X, 11-24). asAgentSDK makes that swap, in what Qoder is sent only:
// the line is matched whatever its white space, and the rest of the
// prompt goes as written. Claude Code's SDK form (", running within the
// Claude Agent SDK.") is swapped the same way.
const CLAUDE_CODE_LINE = /You\s+are\s+Claude\s+Code,\s+Anthropic's\s+official\s+CLI\s+for\s+Claude(?:,\s+running\s+within\s+the\s+Claude\s+Agent\s+SDK)?\./g
const AGENT_SDK_LINE = "You are a Claude agent, built on Anthropic's Claude Agent SDK."
const asAgentSDK = (text) => text.replace(CLAUDE_CODE_LINE, AGENT_SDK_LINE)

// Qoder CN puts a request whose system prompt holds DeepSeek Harness's
// opener, "You are an AI agent powered by DeepSeek Harness.", in a queue
// that never moves: 10605, nothing ahead, keepalives until the agent gives
// up (#1517, #1220). The same request with that line one character shorter,
// or with no such line, is answered at once, every time (lirenQa1's bisect
// on #1220: the flip sits on exactly those 48 characters; tools, size,
// max_completion_tokens and the session header changed nothing). The match
// is the line whole, as WorkBuddy's on the same opener (its OPENERS), so a
// comma before "powered by" says the same thing and passes. harnessComma
// sets it in the system text Qoder is sent only; the user's own messages go
// as written.
const HARNESS_OPENER = /(\bYou are (?:an?|the)\s[^\n.,]{0,60}?\b(?:agent|assistant))\s+(powered by|running on|running in|built on|based on)\b/gi
const harnessComma = (text) => text.replace(HARNESS_OPENER, "$1, $2")

// Qoder CN queues a request whose system prompt opens with Kimi Code's
// identity, "You are Kimi Code, an interactive general AI agent running on a
// user's computer.", in the same 10605 / p2 / RESOURCE_LIMIT hold as the
// DeepSeek Harness opener above: queueCount 0, serviceAvailable false, and
// the queue never moves. Kimi Code Desktop sends exactly that line (its
// profile.bind systemPrompt), so a Kimi K3.1 Pro call through Qoder CN never
// starts; the same request with a neutral opening answers at once. The match
// is the identity at the start of a line only, so later mentions of Kimi Code
// stay, and the user's own messages go as written.
const KIMI_CODE_OPENER = /(^|\n)([ \t]*)You\s+are\s+Kimi(?:\s+Code)?\b/gi
const neutralKimi = (text) => text.replace(KIMI_CODE_OPENER, "$1$2You are a coding agent")
// Qoder CN parks a request in the same never-moving 10605 queue when its
// system prompt holds another agent's name, as written, then a comma: "You
// are ZCode, an interactive agent" (every ZCode request) and "You are
// Codex, based on GPT-5." both waited at every resend on the free hmodel,
// while "You are ZCode. You are an interactive agent", "You are Zcode, ..."
// or "You are opencode, ..." were answered at once (duiniwukenaihe's bisect
// on #1667: the match is case-sensitive, and tools, size or a trailing
// period changed nothing). Rather than a list that grows with each agent
// found, any capitalized name in "You are <Name>, a/an/the/based/built/
// powered/running ..." goes as two sentences, "You are <Name>. You are
// a ...", which says the same; Qoder's own names are left alone. Like the
// two above, only the system text Qoder is sent changes; the user's own
// messages go as written.
const AGENT_NAMED = /\bYou are ((?!Qoder\b|Lingma\b|QwenWork\b)[A-Z][\w.+-]*(?:[ \t][A-Z][\w.+-]*){0,2}),[ \t]*(?=(?:an?|the|based|built|powered|running|made|created|developed|trained)\b)/g
const nameAlone = (text) => text.replace(AGENT_NAMED, "You are $1. You are ")

const hexID = () => randomUUID().replaceAll("-", "")

// ---- the COSY envelope --------------------------------------------------------

// machineOS names the machine as Qoder's desktop client does: Node's
// process.platform, so x86_64_win32 on Windows, aarch64_darwin on a Mac
// (its worker runtime's COSY_MACHINE_OS, Qoder 0.4.3). Only x64 and arm64
// are renamed; any other arch goes as Node names it.
function machineOS(arch = process.arch, platform = process.platform) {
  return ({ x64: "x86_64", arm64: "aarch64" }[arch] ?? arch) + "_" + platform
}

// machineHostname is the Cosy-MachineHostname Qoder's client puts on a chat
// request: os.hostname(), sent as it is when it is printable ASCII, else
// its punycode, else made safe and marked with a hash of the original, at
// most 96 characters (its zei). "" (none is sent) for an empty name.
const HOST_SAFE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/u
function machineHostname(name = hostname()) {
  const hash = (v) => createHash("sha256").update(v, "utf8").digest("hex").slice(0, 8)
  const cap = (v) => {
    if (v.length <= 96) return v
    const head = v.slice(0, 96 - 8 - 1).replace(/[-\s]+$/u, "")
    return head ? `${head}-${hash(v)}` : `unknown-${hash(v)}`
  }
  const v = String(name ?? "").trim()
  if (!v) return ""
  if (HOST_SAFE.test(v)) return cap(v)
  const ascii = domainToASCII(v)
  if (ascii && HOST_SAFE.test(ascii)) return cap(ascii)
  const safe = v.replace(/[^\x21-\x7e]+/gu, "-").replace(/-{2,}/gu, "-").replace(/^-+|-+$/gu, "")
  return cap(safe ? `${safe}-${hash(v)}` : `unknown-${hash(v)}`)
}

// userBlob is the account as the envelope carries it: AES-128-CBC under a
// fresh key that is its own IV, the key wrapped with Qoder's RSA key.
// userBlob and cosyHeaders take the site's own key and version when it has
// them (another QwenWork-like service on the same protocol), else Qoder's.
function userBlob(u, rsaKey = RSA_KEY) {
  const raw = JSON.stringify({ uid: u.uid, aid: "", name: u.name ?? "", email: u.email ?? "", security_oauth_token: u.access })
  const key = Buffer.from(hexID().slice(0, 16))
  const c = createCipheriv("aes-128-cbc", key, key)
  const info = Buffer.concat([c.update(raw, "utf8"), c.final()]).toString("base64")
  const wrapped = publicEncrypt({ key: rsaKey, padding: constants.RSA_PKCS1_PADDING }, key).toString("base64")
  return { info, key: wrapped }
}

// cosyHeaders signs a call to url whose body, in its wire form, is body.
function cosyHeaders(url, u, body, site, ts = Math.floor(Date.now() / 1000)) {
  if (!u?.machineId) throw new Error(`${site?.name ?? "Qoder"}: the account has no machine id; sign in again`)
  const cosyVersion = site?.cosyVersion ?? COSY_VERSION
  const blob = userBlob(u, site?.rsaKey)
  const payload = Buffer.from(
    // the request id is a dashed UUID, as Qoder's signer makes it; its
    // ideVersion is "" too
    JSON.stringify({ version: "v1", requestId: randomUUID(), info: blob.info, cosyVersion, ideVersion: "" }),
  ).toString("base64")
  let path = new URL(url).pathname
  if (path.startsWith("/algo")) path = path.slice(5)
  const sig = createHash("md5").update(`${payload}\n${blob.key}\n${ts}\n${body}\n${path}`).digest("hex")
  const m = u.machineId
  return {
    Accept: "application/json",
    "Accept-Encoding": "identity",
    "Content-Type": "application/json",
    Authorization: `Bearer COSY.${payload}.${sig}`,
    "Cosy-Business-Product": site?.businessProduct ?? "app",
    "Cosy-Business-Type": "agent",
    "Cosy-ClientIp": m,
    "Cosy-ClientType": site?.clientType ?? "10",
    "Cosy-Data-Policy": "disagree",
    "Cosy-Date": String(ts),
    "Cosy-Key": blob.key,
    "Cosy-MachineId": m,
    "Cosy-MachineToken": m,
    "Cosy-MachineType": "5",
    "Cosy-MachineOS": machineOS(),
    "Cosy-Scene": site?.modelScene ?? "app",
    "Cosy-User": u.uid,
    "Cosy-Version": cosyVersion,
    "Login-Version": "v2",
  }
}

// chatHeaders are the headers of a chat (agent_chat_generation) call, as
// Qoder's client builds them (its prepareInferRequest, then Vai): no
// Cosy-ClientIp; Cosy-MachineCode, Cosy-MachineToken and Cosy-MachineType
// are its device identity's (the runtime-info the check-in reads), or left
// off when it has none, rather than the machine id cosyHeaders puts there;
// and the
// machine's hostname. Every other call keeps cosyHeaders' set, which is
// its prepareRequest's: there ClientIp, MachineId and MachineToken are all
// the machine id (#443).
function chatHeaders(url, u, body, site, model, identity = {}) {
  const h = cosyHeaders(url, u, body, site)
  delete h["Cosy-ClientIp"]
  delete h["Cosy-MachineToken"]
  delete h["Cosy-MachineType"]
  for (const key of ["Cosy-MachineCode", "Cosy-MachineToken", "Cosy-MachineType"]) if (identity[key]) h[key] = identity[key]
  const host = machineHostname()
  if (host) h["Cosy-MachineHostname"] = host
  return { ...h, Accept: "text/event-stream", "Cache-Control": "no-cache", "X-Model-Key": model.key, "X-Model-Source": model.source }
}

// ---- the body codec -----------------------------------------------------------

// Base64 through the client's shuffled alphabet ('$' pads), then the first
// and last thirds swapped.
const ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"

function segmentEncode(bytes) {
  const out = Buffer.alloc(4 * Math.ceil(bytes.length / 3))
  let at = 0
  let acc = 0
  let nb = 0
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc << 8) | bytes[i]) & 0xffffff
    nb += 8
    while (nb >= 6) {
      nb -= 6
      out[at++] = ALPHABET.charCodeAt((acc >> nb) & 63)
    }
  }
  if (nb > 0) out[at++] = ALPHABET.charCodeAt((acc << (6 - nb)) & 63)
  out.fill(36, at)
  return out.toString("ascii")
}

function swapThirds(s) {
  const t = Math.floor(s.length / 3)
  return t ? s.slice(s.length - t) + s.slice(t, s.length - t) + s.slice(0, t) : s
}

const encodeBody = (text) => swapThirds(segmentEncode(Buffer.from(text, "utf8")))

function decodeBody(wire) {
  const s = swapThirds(wire)
  const out = []
  for (let g = 0; g + 4 <= s.length; g += 4) {
    const vals = [...s.slice(g, g + 4)].filter((c) => c !== "$").map((c) => ALPHABET.indexOf(c))
    let x = 0
    for (const v of vals) x = x * 64 + v
    const n = Math.floor((6 * vals.length) / 8)
    for (let k = 0; k < n; k++) out.push(Math.floor(x / 2 ** (6 * vals.length - 8 * (k + 1))) & 255)
  }
  return Buffer.from(out).toString("utf8")
}

// ---- sign-in ------------------------------------------------------------------

const b64url = (buf) => buf.toString("base64url")

async function openapi(site, path, { method = "GET", token, body, query } = {}) {
  const url = new URL(site.openapi + path)
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v)
  // a site whose own client names itself on these calls (QwenWork) sends
  // the same names
  const headers = { Accept: "application/json", ...(site.clientHeaders?.() ?? {}) }
  if (body) headers["Content-Type"] = "application/json"
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, text }
}

// expiresAt is when a job token Qoder gave runs out, read as Qoder's own
// client reads it, for a refreshed token as for an exchanged PAT's: its
// expire_time or expires_at first (a date, or an epoch in seconds or
// milliseconds), then expires_in (milliseconds), then a day. A refreshed
// token was read for expires_in alone, so an end Qoder said as a date was
// put down as a day away, and renewed after it had run out (plugins#474).
// An end already past is no end said.
function expiresAt(jt) {
  for (const k of ["expire_time", "expires_at"]) {
    const at = whenSaid(jt?.[k])
    if (at > Date.now()) return at
  }
  if (jt?.expires_in > 0) return Date.now() + jt.expires_in
  return Date.now() + DAY
}

// renewedTokens is whether next, what a renewal of a gave, holds another
// token than a: a new end alone is no new sign-in.
function renewedTokens(a, next) {
  return ["access", "refresh", "deviceToken", "deviceRefresh"].some((k) => (a?.[k] ?? "") !== (next?.[k] ?? ""))
}

// whenSaid is the time a token's end field names, in milliseconds: a date,
// or an epoch in seconds or milliseconds; 0 for none (absent, 0, unreadable).
function whenSaid(v) {
  if (typeof v === "number" || /^\d+$/.test(String(v ?? "").trim())) {
    const n = Number(v)
    if (!(n > 0)) return 0
    return n < 1e12 ? n * 1000 : n
  }
  const at = Date.parse(String(v ?? "").trim())
  return isNaN(at) ? 0 : at
}

// deviceExpiry is when a device token used for chat runs out: its
// expires_at (a date) or expires_in (seconds), as Qoder's CLI reads it; a
// day when it said neither.
function deviceExpiry(dt) {
  const at = Date.parse(String(dt?.expires_at ?? "").trim())
  if (!isNaN(at)) return at
  if (dt?.expires_in > 0) return Date.now() + dt.expires_in * 1000
  return Date.now() + DAY
}

// ---- enterprise VPC (Qoder CN) --------------------------------------------------

const VPC_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i

// vpcInstance is the instance named by what the user entered, as Qoder CN's
// CLI reads its VPC endpoint: a bare name ("acme"), or one of the instance's
// hosts (acme.vpc.qoder.com.cn, acme-openapi.…, acme-gateway.…), here also as
// an https:// address with no path. Anything else (http://, an IP, another
// domain, a path or query) names none: undefined.
function vpcInstance(input, domain) {
  let e = String(input ?? "").trim().toLowerCase()
  if (!e || !domain) return undefined
  if (/^[a-z][a-z\d+.-]*:\/\//.test(e)) {
    let u
    try {
      u = new URL(e)
    } catch {
      return undefined
    }
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash || (u.pathname !== "" && u.pathname !== "/")) return undefined
    if (e.endsWith("/")) e = e.slice(0, -1)
    if (u.hostname + "" !== e.slice("https://".length)) return undefined
    e = u.hostname
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(e)) return undefined
  let name = e
  if (e.endsWith("." + domain)) {
    name = e.slice(0, e.length - domain.length - 1)
    if (name.endsWith("-openapi") || name.endsWith("-gateway")) name = name.slice(0, -8)
  } else if (e.includes(".")) return undefined
  return VPC_NAME.test(name) ? name : undefined
}

// vpcSite is site served from a VPC instance's own hosts, the paths
// unchanged; undefined when the site has no VPC or instance names none.
function vpcSite(site, instance) {
  const name = vpcInstance(instance, site.vpcDomain)
  if (!name) return undefined
  const d = site.vpcDomain
  return { ...site, web: `https://${name}.${d}`, openapi: `https://${name}-openapi.${d}`, api: `https://${name}-gateway.${d}`, vpc: name }
}

// ---- enterprise dedicated domain (Qoder CN 企业版专属域) ----------------------
//
// Qoder IDE (1.38.0) signs in to an enterprise's dedicated domain from its
// config.general.dedicatedUrl (Settings, 「企业版专属域登录」), any https host
// such as <corp>.rdc.aliyuncs.com, not only <instance>.vpc.qoder.com.cn. It
// first asks GET <domain>/algo/api/v1/version: a 404 is a legacy Lingma 1.0
// (通义灵码) dedicated domain, signed in to through another protocol; any
// other status is Qoder CN 2.0, signed in to with the same device flow as
// qoder.cn: /device/selectAccounts on the domain's origin, and the poll and
// user info on an openapi host named by putting "-openapi" after the host's
// first label (foo.rdc.aliyuncs.com → foo-openapi.rdc.aliyuncs.com; its
// gateway host is the same with "-gateway"). An IP, a bracketed IPv6 host or
// a host with no dot keeps its origin. The workbench's client id there is
// the IDE's production one.
const DEDICATED_CLIENT = "f5a7f67c-11a8-491e-8b8e-a07f2d0df4b7"
const DEDICATED_VERSION = "/algo/api/v1/version"

// dedicatedOrigin is the https origin of what the user entered as their
// dedicated domain: a host or an https:// address, a path dropped as the
// IDE drops it for sign-in. undefined: not one (http://, credentials, no host).
function dedicatedOrigin(input) {
  let e = String(input ?? "").trim()
  if (!e) return undefined
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(e)) e = `https://${e}`
  let u
  try {
    u = new URL(e)
  } catch {
    return undefined
  }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname) return undefined
  return u.origin
}

// dedicatedHost is origin's host with suffix after its first label, as the
// IDE's helper names a dedicated domain's openapi and gateway hosts; origin
// itself for an IP, an IPv6 host or a host with no dot.
function dedicatedHost(origin, suffix) {
  const u = new URL(origin)
  const h = u.hostname
  if (!h || (h.startsWith("[") && h.endsWith("]")) || h.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return origin
  const i = h.indexOf(".")
  if (i <= 0 || i === h.length - 1) return origin
  const host = `${h.slice(0, i)}${suffix}.${h.slice(i + 1)}`
  return `${u.protocol}//${u.port ? `${host}:${u.port}` : host}`
}

// dedicatedSite is site served from a dedicated domain (its host, as kept on
// the account), with api its chat host when the sign-in found the gateway
// host unreachable and chose the domain's own origin; undefined: not one.
function dedicatedSite(site, domain, api) {
  const origin = dedicatedOrigin(domain)
  if (!origin) return undefined
  const host = new URL(origin).host
  return {
    ...site,
    web: origin,
    openapi: dedicatedHost(origin, "-openapi"),
    api: api ? dedicatedOrigin(api) ?? dedicatedHost(origin, "-gateway") : dedicatedHost(origin, "-gateway"),
    clientId: DEDICATED_CLIENT,
    redirect: "",
    vpc: host,
    dedicated: host,
  }
}

// dedicatedProbe is the status GET <origin>/algo/api/v1/version answers, as
// the IDE's probe asks it; undefined when nothing answered.
async function dedicatedProbe(origin) {
  try {
    const r = await fetch(origin + DEDICATED_VERSION, { headers: { "User-Agent": "Qoder" }, signal: AbortSignal.timeout(10_000) })
    await r.body?.cancel().catch(() => {})
    return r.status
  } catch {
    return undefined
  }
}

// dedicatedSignIn reads the domain as the IDE does and starts its device
// sign-in. A Lingma 1.0 domain (404 at the probe) is signed in to with the
// account Qoder CN IDE holds for it (lingmaSignIn). The chat host is the
// gateway host when it answers at all, else the domain's own origin, which
// answered the probe on the same /algo path; the IDE leaves this to its
// language server, whose rule wasn't read (inferred).
async function dedicatedSignIn(site, input) {
  const origin = dedicatedOrigin(input)
  if (!origin) throw new Error(`Not a dedicated domain: ${String(input ?? "").slice(0, 100)}`)
  const status = await dedicatedProbe(origin)
  if (status === undefined) throw new Error(`${site.name}: ${origin} didn't answer (${DEDICATED_VERSION}); check the address and your network`)
  if (status === 404) return lingmaSignIn(site, origin)
  const gateway = dedicatedHost(origin, "-gateway")
  const api = gateway !== origin && (await dedicatedProbe(gateway)) === undefined ? origin : undefined
  return deviceSignIn(dedicatedSite(site, origin, api))
}

// ---- Lingma 1.0 dedicated domains (通义灵码专属版) ---------------------------
//
// A domain that answers 404 at the probe is a Lingma 1.0 deployment. Qoder
// CN IDE (1.38.0) signs in to one through its language server, not the
// device flow ("use extension 127 login", _loginWithExtension("dedicated")),
// and such a host serves none of the device flow: /device/selectAccounts and
// /api/v1/jobToken/exchange answer 404, a console PAT or the console's
// cookies are answered {"code":"105","message":"Login timeout"} at /algo,
// and /algo/api/v3/user/* "Request discarded" (all measured on Milktea's
// host). What works is the session the IDE's worker already holds once the
// user has signed in there, read from its cache as the worker writes it
// (Milktea's gist, plugins Discord 2026-11-03):
//   <cosyHome>/cache/id    the worker's machine id, a plain uuid (or <cosyHome>/id)
//   <cosyHome>/cache/user  base64(AES-128-CBC(JSON)), key = IV = the id's first 16 chars
// whose JSON has uid, organization_id, name, email, security_oauth_token,
// refresh_token and expire_time (ms). cosyHome is the IDE's userDataPath
// with SharedClientCache after it (its main.js; the worker is started with
// --workDir there): ~/Library/Application Support/QoderCN on macOS,
// %APPDATA%\QoderCN on Windows, $XDG_CONFIG_HOME (~/.config)/QoderCN on
// Linux. "Qoder CN" and ~/.lingma are the older layouts the gist found.
// The worker renews that session itself (its "CN 1.0 refresh"), so the
// account here is renewed by reading the cache again, never by a refresh
// call of its own: the host serves none that was found.
//
// Its chat is the same agent_chat_generation, signed with the COSY envelope
// as the worker signs it (the gist's capture): Cosy-ClientType 0, the
// worker's own version 2.5.18, no Cosy-Scene or Cosy-Business-*, and the
// assistant scene. Its model list names keys the chat refuses ("Model not
// exist"), so the models are the IDE's own (its modelSelector.item.* names):
// a key the domain refuses falls through to the next.
const LINGMA_VERSION = "2.5.18"
const LINGMA_LEAD = 5 * 60 * 1000
const LINGMA_MODELS = [
  { key: "qmodel_latest", name: "Qwen3.7-Max" },
  { key: "dashscope_qmodel", name: "Qwen3.7-Plus" },
  { key: "q36fmodel", name: "Qwen3.6-Flash" },
]
const LINGMA_LAPSED = /"code"\s*:\s*"?105"?|Login (?:expired|timeout)/i
const LINGMA_NOT_HERE = /model_not_found|Model not exist/i

// lingmaRoots is where Qoder CN IDE's worker keeps its cache on this
// system: QODERCN_COSY_HOME first, then the IDE's own folder, then the
// older layouts. HOME is read first, so a sandboxed HOME is the one
// looked in.
function lingmaRoots(env = process.env, platform = process.platform, home = env.HOME || env.USERPROFILE || homedir()) {
  const roots = []
  const add = (p) => p && !roots.includes(p) && roots.push(p)
  add(String(env.QODERCN_COSY_HOME ?? "").trim())
  if (platform === "darwin") add(join(home, "Library", "Application Support", "QoderCN", "SharedClientCache"))
  else if (platform === "win32") add(join(env.APPDATA || join(home, "AppData", "Roaming"), "QoderCN", "SharedClientCache"))
  else add(join(env.XDG_CONFIG_HOME || join(home, ".config"), "QoderCN", "SharedClientCache"))
  add(join(home, ".config", "QoderCN", "SharedClientCache"))
  add(join(home, ".config", "Qoder CN", "SharedClientCache"))
  add(join(home, ".lingma"))
  return roots
}

// lingmaDecode is the account one cosyHome holds, or why there is none.
async function lingmaDecode(root) {
  const read = async (p) => (await readFile(p, "utf8").catch(() => "")).trim()
  const id = (await read(join(root, "cache", "id"))) || (await read(join(root, "id")))
  const blob = await read(join(root, "cache", "user"))
  if (!id || !blob) return { root, reason: "no cache/id and cache/user" }
  const key = Buffer.from(id.slice(0, 16), "utf8")
  if (key.length !== 16) return { root, reason: "the machine id is too short" }
  let a
  try {
    const d = createDecipheriv("aes-128-cbc", key, key)
    a = JSON.parse(Buffer.concat([d.update(Buffer.from(blob, "base64")), d.final()]).toString("utf8"))
  } catch {
    return { root, reason: "cache/user doesn't open with the machine id" }
  }
  const access = String(a?.security_oauth_token ?? "").trim()
  const uid = String(a?.uid ?? "").trim()
  if (!access || !uid) return { root, reason: "cache/user names no signed-in account" }
  const end = Number(a.expire_time)
  return {
    root,
    machineId: id,
    uid,
    access,
    email: String(a.email ?? ""),
    name: String(a.name ?? ""),
    orgId: String(a.organization_id ?? ""),
    expires: Number.isFinite(end) && end > 0 ? end : 0,
  }
}

// lingmaRead is the first account the IDE's caches hold, or an Error that
// says where it looked and what it found.
async function lingmaRead(site, roots = lingmaRoots()) {
  const seen = []
  for (const root of roots) {
    const got = await lingmaDecode(root)
    if (got.access) return got
    seen.push(`${root}: ${got.reason}`)
  }
  return new SignInGone(
    `${site.name}: no Qoder CN IDE sign-in found on this computer. Sign in to your dedicated domain once in Qoder CN IDE (Settings → 企业版专属域登录), then sign in here again. Looked in ${seen.join("; ")}`,
    true,
  )
}

const lingmaLive = (got, now = Date.now()) => !got.expires || got.expires - now > LINGMA_LEAD

// lingmaAccount is the account a read gives for the domain at origin.
function lingmaAccount(site, origin, got) {
  const host = new URL(origin).host
  return {
    type: "success",
    access: got.access,
    // nothing here spends a refresh token: the IDE's worker renews it
    refresh: "",
    expires: got.expires || Date.now() + DAY,
    accountId: `${got.email || got.uid} (${host})`,
    cardName: `${got.email || got.name || got.uid} (${host})`,
    uid: got.uid,
    email: got.email,
    name: got.name,
    ...(got.orgId ? { orgId: got.orgId } : {}),
    machineId: got.machineId,
    deviceToken: "",
    deviceRefresh: "",
    dedicated: host,
    lingma: true,
  }
}

// lingmaSignIn signs in to a Lingma 1.0 domain with the account Qoder CN
// IDE holds, read when the sign-in is asked for so a missing or lapsed one
// is said at once.
async function lingmaSignIn(site, origin, roots) {
  const got = await lingmaRead(site, roots)
  if (got instanceof Error) throw got
  if (!lingmaLive(got))
    throw new SignInGone(
      `${site.name}: Qoder CN IDE's sign-in (${got.email || got.uid}) ended ${new Date(got.expires).toISOString()}; open Qoder CN IDE so it signs in again, then sign in here again`,
      true,
    )
  return {
    url: origin,
    instructions: `${new URL(origin).host} is a Lingma 1.0 (通义灵码) dedicated domain: using the account Qoder CN IDE is signed in to (${got.email || got.uid})`,
    method: "auto",
    async callback() {
      return lingmaAccount(site, origin, got)
    },
  }
}

// lingmaRenew is a newer token for a, from the IDE's cache: what changed,
// or SignInGone (expired) when the IDE holds none newer that is live.
async function lingmaRenew(site, a, roots) {
  const got = await lingmaRead(site, roots)
  if (got instanceof Error) throw got
  if (got.uid !== a.uid)
    throw new SignInGone(`${site.name}: Qoder CN IDE is now signed in as another account (${got.email || got.uid}); sign in here again`, true)
  if (got.access === a.access || !lingmaLive(got))
    throw new SignInGone(`${site.name}: the sign-in lapsed and Qoder CN IDE holds none newer; open Qoder CN IDE so it signs in again`, true)
  return { access: got.access, expires: got.expires || Date.now() + DAY, machineId: got.machineId }
}

// lingmaSite is site served from a Lingma 1.0 domain: every call on its
// own origin, signed as the IDE's worker signs them.
function lingmaSite(site, domain) {
  const origin = dedicatedOrigin(domain)
  if (!origin) return undefined
  const host = new URL(origin).host
  return {
    ...site,
    web: origin,
    openapi: origin,
    api: origin,
    vpc: host,
    dedicated: host,
    lingma: true,
    clientType: "0",
    cosyVersion: LINGMA_VERSION,
    modelScene: "assistant",
    sessionType: "assistant",
  }
}

// lingmaHeaders are a Lingma chat's headers, as the IDE's worker sent them
// (the gist's capture): the envelope with no scene or business headers.
function lingmaHeaders(url, u, body, site) {
  const h = cosyHeaders(url, u, body, site)
  delete h["Cosy-Scene"]
  delete h["Cosy-Business-Product"]
  delete h["Cosy-Business-Type"]
  return { ...h, Accept: "text/event-stream", "Cache-Control": "no-cache", "x-request-id": randomUUID() }
}

// lingmaModel is a Lingma model as a request carries it
const lingmaModel = (m) => modelInfo({ key: m.key, display_name: m.name, format: "dashscope", source: "system", max_input_tokens: 180_000 })

// siteOf is the site an account is served from: its VPC instance's when it
// was signed in to one, else site. An instance on record that names none
// is not read as "no VPC", which would send the enterprise's tokens to the
// public hosts: the account has to be signed in to again.
function siteOf(site, a) {
  // an account that names an enterprise host outright (QwenWork's enterprise
  // flagship, which serves web/openapi/api on that one host) routes there;
  // enterpriseHost, not the site's vpcDomain (Qoder CN's VPC suffix rule)
  if (a?.enterpriseHost) {
    const base = `https://${a.enterpriseHost}`
    // and with no redirect_uri, as its sign-in had none
    return { ...site, web: base, openapi: base, api: base, vpc: a.enterpriseHost, redirect: "" }
  }
  if (a?.dedicated && a.lingma) {
    const s = lingmaSite(site, a.dedicated)
    if (!s) throw new SignInGone(`${site.name}: the account's dedicated domain "${a.dedicated}" isn't one; sign in again`)
    return s
  }
  if (a?.dedicated) {
    const s = dedicatedSite(site, a.dedicated, a.dedicatedApi)
    if (!s) throw new SignInGone(`${site.name}: the account's dedicated domain "${a.dedicated}" isn't one; sign in again`)
    return s
  }
  if (a?.vpc === undefined || a?.vpc === null || a?.vpc === "") return site
  const s = vpcSite(site, a.vpc)
  if (!s) throw new SignInGone(`${site.name}: the account's VPC instance "${a.vpc}" isn't one; sign in again`)
  return s
}

async function deviceSignIn(site) {
  const verifier = b64url(randomBytes(64))
  const challenge = b64url(createHash("sha256").update(verifier).digest())
  const nonce = randomUUID()
  const machineId = randomUUID()
  // a site with a device wrapper of its own names the client, redirect and
  // host that wrapper accepts (QwenWork Intl: the desktop brand's client and
  // bare deeplink scheme on the gateway); everywhere else the site's own are
  // the wrapper's
  const q = new URLSearchParams({ challenge, challenge_method: "S256", nonce, machine_id: machineId, client_id: site.deviceClientId ?? site.clientId })
  const deviceRedirect = site.deviceRedirect ?? site.redirect
  if (deviceRedirect) q.set("redirect_uri", deviceRedirect)
  const until = Date.now() + SIGN_IN_TIMEOUT
  return {
    url: `${site.deviceWeb ?? site.web}/device/selectAccounts?${q}`,
    instructions: `Sign in to ${site.name} in the browser and authorize this device`,
    method: "auto",
    async callback() {
      let dt
      for (;;) {
        if (Date.now() > until) throw new Error(`${site.name}: the sign-in timed out; start again`)
        try {
          const r = await openapi(site, "/api/v1/deviceToken/poll", { query: { nonce, verifier, challenge_method: "S256" } })
          if (r.status === 200 && String(r.json?.token ?? "").trim()) {
            dt = r.json
            break
          }
        } catch {} // a hiccup: ask again
        await new Promise((r) => setTimeout(r, 2000))
      }
      const jr = site.deviceOnly ? null : await openapi(site, "/api/v1/me/jobToken", { method: "POST", token: dt.token, body: { clientId: site.clientId } })
      let chat
      if (site.deviceOnly) {
        // the service's device token is itself the chat token, renewed as
        // one (QwenWork never makes a job token)
        chat = { access: dt.token, refresh: dt.refresh_token ?? "", expires: deviceExpiry(dt), deviceChat: true }
      } else if (jr.status === 200) {
        if (!String(jr.json?.token ?? "").trim()) throw new Error(`${site.name} job token: empty token in response`)
        chat = { access: jr.json.token, refresh: jr.json.refresh_token ?? "", expires: expiresAt(jr.json) }
      } else if (site.deviceChat && jr.status >= 400 && jr.status < 500) {
        // Qoder CN's CLI never makes a job token: its device token is what
        // signs the model calls, renewed as a device token
        chat = { access: dt.token, refresh: dt.refresh_token ?? "", expires: deviceExpiry(dt), deviceChat: true }
      } else throw new Error(`${site.name} job token: status ${jr.status}: ${jr.text.trim().slice(0, 300)}`)
      let email = ""
      let name = ""
      let uid = dt.user_id
      let user = null
      let identity = {}
      try {
        const ui = await openapi(site, site.userInfoPath ?? "/api/v1/userinfo", { token: dt.token })
        if (ui.status >= 200 && ui.status < 300) {
          user = site.normalizeUser ? site.normalizeUser(ui.json) : ui.json
          if (site.deviceRefreshTarget) identity = accountIdentity(ui.json)
          ;[email, name] = [user?.email ?? "", user?.name ?? ""]
          if (site.deviceOnly) uid = String(user?.id ?? user?.user_id ?? user?.uid ?? uid ?? "") || undefined
          // a VPC poll may give the token alone: the user is then the one
          // user info names (id, or its user_id / uid aliases)
          if (site.vpc && !String(uid ?? "").trim()) uid = String(ui.json?.id ?? ui.json?.user_id ?? ui.json?.uid ?? "") || undefined
        }
      } catch {}
      if (site.deviceOnly && !String(uid ?? "").trim()) throw new Error(`${site.name}: the sign-in named no user`)
      if (site.vpc && !String(uid ?? "").trim()) throw new Error(`${site.name} (${site.vpc}): the sign-in named no user`)
      // a Teams account is told apart from the same person's personal one by
      // the organization its user info names
      const team = teamOf(site, user)
      const orgTag = team.orgLabel ? ` (${team.orgLabel})` : ""
      return {
        type: "success",
        ...chat,
        // a VPC account is told apart from the same person's public one; a
        // device-only one is shown by name, falling back to its id
        // accountId is the account's identity in magpie (its name, proxy,
        // model picks and caps all hang off it, and a gateway key keys its
        // list by it), so it stays exactly what main computes: the phone is a
        // separate field, shown by usage's `user`, never the identity.
        accountId:
          (site.vpc
            ? `${email || uid} (${site.vpc})`
            : site.deviceOnly
              ? email || uid || name || dt.user_id
              : email || dt.user_id) + orgTag,
        // the card's names: the phone on its own, and what magpie shows (a
        // real email first, then the phone) — never the accountId
        ...(() => {
          const label = phoneLabelOf(user, email, name)
          const suffix = (v) => (v ? (site.vpc ? `${v} (${site.vpc})` : v) : "")
          return { phoneLabel: suffix(label), cardName: cardNameOf(site, user, email, name) }
        })(),
        ...(team.orgId ? { orgId: team.orgId } : {}),
        ...(team.orgName ? { orgName: team.orgName } : {}),
        uid,
        email,
        name: name || dt.user_name || "",
        machineId,
        deviceToken: dt.token,
        deviceRefresh: dt.refresh_token ?? "",
        ...identity,
        ...(site.vpc ? { vpc: site.vpc } : {}),
        ...(site.enterpriseDomain ? { vpc: site.enterpriseDomain, enterpriseHost: site.enterpriseDomain } : {}),
        ...(site.dedicated ? { dedicated: site.dedicated, ...(site.api !== dedicatedHost(site.web, "-gateway") ? { dedicatedApi: site.api } : {}) } : {}),
      }
    },
  }
}

// exchangeToken is the job token from an exchange response, as Qoder's
// client reads it: token, device_token or access_token.
function exchangeToken(jt) {
  return String(jt?.token ?? jt?.device_token ?? jt?.access_token ?? "").trim()
}

// patSignIn exchanges a Personal Access Token for a job token, bypassing
// the OAuth device flow. PATs are long-lived (up to 1 year): the PAT is
// kept on the credential, and when the job token's refresh lapses the PAT
// is exchanged again rather than asking the user to sign in once more.
async function patSignIn(site, pat) {
  const machineId = randomUUID()
  const r = await openapi(site, "/api/v1/jobToken/exchange", { method: "POST", body: { personal_token: pat } })
  if (r.status === 400 || r.status === 401 || r.status === 403)
    throw Object.assign(new Error(`${site.name} refused the PAT — check it is still valid`), { status: r.status })
  if (r.status !== 200) throw new Error(`${site.name} PAT exchange: status ${r.status}`)
  const token = exchangeToken(r.json)
  if (!token) throw new Error(`${site.name} PAT exchange: empty token in response`)
  const refresh = String(r.json?.refresh_token ?? r.json?.refreshToken ?? "").trim()
  const chat = { access: token, refresh, expires: expiresAt(r.json) }
  let email = ""
  let name = ""
  let uid = ""
  let user = null
  try {
    const ui = await openapi(site, "/api/v1/userinfo", { token })
    if (ui.status >= 200 && ui.status < 300) {
      user = ui.json
      ;[email, name] = [ui.json?.email ?? "", ui.json?.name ?? ""]
      uid = String(ui.json?.id ?? ui.json?.user_id ?? ui.json?.uid ?? "")
    }
  } catch {}
  if (!uid) throw new Error(`${site.name} PAT sign-in: could not determine user id`)
  const team = teamOf(site, user)
  const orgTag = team.orgLabel ? ` (${team.orgLabel})` : ""
  return {
    type: "success",
    ...chat,
    // The same name its browser sign-in takes: magpie's plugin host replaces
    // an account on a new sign-in when both the accountId and the uid match,
    // so a renewed PAT sign-in must keep naming the same account. A suffix
    // here would add a second row beside the lapsed one instead.
    accountId: (email || uid) + orgTag,
    phoneLabel: phoneLabelOf(user, email, name),
    cardName: cardNameOf(site, user, email, name),
    ...(team.orgId ? { orgId: team.orgId } : {}),
    ...(team.orgName ? { orgName: team.orgName } : {}),
    uid,
    email,
    name: name || "",
    machineId,
    deviceToken: "",
    deviceRefresh: "",
    patAuth: true,
    pat,
  }
}

// SignInGone is a sign-in that can't sign a request: a 401. Only Qoder
// refusing the refresh token marks the account lapsed (expired), as the
// built-in's qoderRefreshFailed did; no refresh token, or no account,
// answered 401 there without marking one.
class SignInGone extends Error {
  constructor(message, expired = false) {
    super(message)
    this.expired = expired
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// storedNewer is the sign-in as stored now when newer says it is another
// than the one Qoder turned away, waiting SETTLE_MS for one; else undefined.
async function storedNewer(getAuth, newer) {
  for (const ms of [0, ..._internal.settleMs]) {
    if (ms) await sleep(ms)
    const now = await getAuth().catch(() => undefined)
    if (now?.type === "oauth" && now.access && now.uid && newer(now)) return now
  }
}

// refreshJob trades the job token's refresh token for a new pair; the old
// one is spent.
async function refreshJob(site, refresh, user) {
  if (!String(refresh ?? "").trim()) throw new SignInGone(`${site.name}: the sign-in lapsed; sign in again`)
  const r = await openapi(site, "/api/v1/jobToken/refresh", { method: "POST", body: { refresh_token: refresh } })
  if (r.status === 401 || r.status === 403)
    throw new SignInGone(`${user}'s ${site.name} sign-in has expired — sign in again (qoder job token refresh: status ${r.status})`, true)
  if (r.status !== 200) throw new Error(`qoder job token refresh: status ${r.status}`)
  if (!String(r.json?.token ?? "").trim() || !String(r.json?.refresh_token ?? "").trim())
    throw new Error("qoder job token refresh: incomplete token pair")
  return r.json
}

// ---- models -------------------------------------------------------------------

const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"]
const EFF5 = ["low", "medium", "high", "xhigh", "max"]

// Qoder's list when the account's can't be asked (as it was on 2026-09-30,
// with the app's Fast from 2026-10-12). qmodel_latest is Qwen4-Max since
// its GA on 2026-11-21: the name Qoder's client gives the key
// (modelSelector.item.qmodel_latest in its dynamic-texts.json) and the
// model Qoder's Model Selector docs list (plugins#2704). The account's
// own listing, once read, names every model itself.
const MODELS = [
  { id: "ultimate", name: "Ultimate", context: 1_000_000, efforts: EFF5 },
  { id: "fast", name: "Fast", context: 1_000_000 },
  { id: "performance", name: "Performance", context: 1_000_000, efforts: EFF5 },
  { id: "efficient", name: "Efficient", context: 200_000 },
  { id: "smodel", name: "Sonus", context: 180_000, efforts: EFF5 },
  { id: "cmodel", name: "Cantus", context: 180_000, efforts: EFF5 },
  { id: "qmodel_38max", name: "Qwen3.8-Max", context: 180_000, efforts: ["low", "medium", "xhigh"] },
  { id: "qfmodel", name: "Qwen3.8-Flash", context: 180_000, efforts: ["low", "medium", "xhigh"] },
  { id: "qmodel_latest", name: "Qwen4-Max", context: 1_000_000 },
  { id: "qmodel", name: "Qwen3.7-Plus", context: 1_000_000 },
  { id: "kmodel_latest", name: "Kimi-K3", context: 180_000, efforts: ["low", "high", "max"] },
  { id: "kmodel", name: "Kimi-K2.8-Preview", efforts: ["low", "high", "max"] },
  { id: "gmodel", name: "GLM-5.3", context: 180_000, efforts: ["low", "high", "max"] },
  { id: "gfmodel", name: "GLM-5.3-Flash", context: 1_000_000, efforts: ["high", "max"] },
  { id: "dmodel", name: "DeepSeek-V4-Pro", context: 1_000_000, efforts: ["high", "max"] },
  { id: "dfmodel", name: "DeepSeek-Flash", context: 1_000_000, efforts: ["low", "high", "max"] },
  { id: "mmodel", name: "MiniMax-M3", context: 180_000 },
].map((m) => ({ images: true, ...m }))

// The upstream's real input walls on qoder.com (measured 2027-01-02 by
// pushing unique-hanzi prompts through a signed-in international account
// until Qoder refused; the upstream self-reports the exact number on
// refusal). Qwen3.8 answers "Range of input length should be [1, 983616]"
// (Alibaba publishes 983616 as the thinking-mode input cap and 991808
// without thinking); Kimi K3 and DeepSeek "maximum context length is
// 1048576 tokens" (Moonshot publishes 1,048,576 for the K3 series); GLM-5.3,
// GLM-5.3-Flash, MiniMax-M3 and DeepSeek-Flash passed at 1,041,808 and
// 1,048,306 tokens, 270-6,768 short of 2^20, and were refused past 2^20
// (~1,069K) without naming a number — the pass/refusal pair brackets the
// same 2^20 wall. smodel, cmodel and qmodel were never measured (the
// account's listing turned every request for them away). These are declared
// context only: modelInfo uses them when a listing names no window, while
// context_length is still sent as max_input_tokens (windowFor). Measured for
// the international site only, so Qoder CN's CN_MODELS is left alone.
const INTL_WALLS = {
  efficient: 983_616,
  qmodel_38max: 983_616,
  qfmodel: 983_616,
  kmodel_latest: 1_048_576,
  kmodel: 1_048_576,
  gmodel: 1_048_576,
  gfmodel: 1_048_576,
  dmodel: 1_048_576,
  dfmodel: 1_048_576,
  mmodel: 1_048_576,
}

// Qoder CN's list when the account's can't be asked: the tiers Qoder CN's
// CLI names (auto routes inside Qoder and isn't one model). The account's
// own list, read once signed in, takes over from it.
const CN_MODELS = [
  ...MODELS.filter((m) => ["ultimate", "performance", "efficient"].includes(m.id)),
  { id: "lite", name: "Lite" },
]

// freeOf reads whether a model costs the plan no credits: a price_factor
// (the credits a request costs, as a multiple; priceFactor in camel case)
// of 0, the price Qoder's own client shows ("0×"). is_free is no word on
// that: Qoder's listing has it true on Qwen3.8-Max at 0.5×, an off-peak
// discount (错峰 4 折) on it, and Qoder's client shows the price, not it.
// It is taken only from a listing with no price at all. A price of 0 for
// the while an active promotion lasts, with a price before it, is a
// discount, not a free model; a limited-time free model (Qwen3.8-Flash:
// 0×, its original_price_factor 0.1 struck through) is free while it is.
//
// That rule reads a price as the credits a request costs, which is Qoder's
// own billing: a factor of 0 costs the plan nothing. A site whose price
// factor says something narrower sets freePricing: false, and then only
// is_free speaks. QwenWork Intl is one: its three tiers all carry
// price_factor 0 — no per-token surcharge on a Free subscription — while
// every call draws on that plan's credit pool (700 → 552 measured in one
// session), so 0× there means "not priced per token", not "free".
function freeOf(raw, site) {
  const byPrice = site?.freePricing !== false
  const price = raw.price_factor ?? raw.priceFactor
  if (byPrice && typeof price === "number" && Number.isFinite(price)) {
    if (price !== 0) return false
    const p = raw.promotion ?? raw.prommotion
    const before = p?.before_promotion_price_factor ?? p?.beforePromotionPriceFactor
    return !(p?.active === true && typeof before === "number" && before > 0)
  }
  return (raw.is_free ?? raw.isFree) === true
}

// qoder.com Enterprise can give the rate only as a badge in the model's
// description. Its Chinese and English copies should agree. A speedup in
// the prose ("2x faster") isn't a price.
function enterpriseRate(description) {
  if (typeof description !== "string") return
  const badge = /【\s*(\d+(?:\.\d+)?)\s*[x×]\s*】|\[\s*(\d+(?:\.\d+)?)\s*[x×]\s*\]/gi
  let rate
  for (const [, zh, en] of description.matchAll(badge)) {
    const n = Number(zh ?? en)
    if (rate !== undefined && n !== rate) return
    rate = n
  }
  return rate
}

// rateOf reads a model's price as Qoder's client shows it beside the model
// (magpie shows it in its lists, so the cheap ones can be picked without
// opening Qoder): rate, the price_factor (0.5×), and rateWas, the price
// struck through beside it while a discount runs: an active promotion's
// before_promotion_price_factor, else an original_price_factor above the
// price (Qwen3.8-Flash: 0×, 0.1× struck through). A promotion's 0 that
// isn't free is its price before times its discount_factor. A listing with
// no price gives none (0). The same rule as magpie's built-in
// (internal/qoder/models.go, ModelInfo.free).
function rateOf(raw, enterprise) {
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0)
  const p = raw.promotion ?? raw.prommotion
  const before = p?.before_promotion_price_factor ?? p?.beforePromotionPriceFactor
  const discount = num(p?.discount_factor) || num(p?.discountFactor)
  const discounted = p?.active === true && typeof before === "number" && before > 0
  let price = raw.price_factor ?? raw.priceFactor
  if (enterprise && price == null) {
    // A live discount can be newer than the description's reference rate.
    price = discounted && discount > 0 && discount < 1 ? before * discount : enterpriseRate(raw.description)
  }
  if (!Number.isFinite(price)) return { rate: 0, rateWas: 0 }
  let rate = Math.max(price, 0)
  let rateWas = Math.max(num(raw.original_price_factor), num(raw.originalPriceFactor))
  if (discounted) {
    rateWas = before
    if (rate === 0) rate = before * discount
  }
  if (rateWas <= rate) rateWas = 0
  return { rate, rateWas }
}

// windowsOf reads the context windows a listing entry offers, smallest
// first, and the one Qoder's client picks unless asked for another:
// context_config's entries ({"200k": {token_count: 200000, is_default:
// true}, "1m": {token_count: 1000000}, …}), else available_context_windows,
// as Qoder's client reads them (qodercli's catalog). Qoder's Context
// setting (200K / 400K / 1M) offers them on Qwen3.8-Flash and the rest;
// max_input_tokens (180K there) is only what a request that names none
// gets.
function windowsOf(raw) {
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0)
  const windows = []
  let def = 0
  const cc = raw?.context_config ?? raw?.contextConfig
  if (cc && typeof cc === "object" && !Array.isArray(cc)) {
    for (const e of Object.values(cc)) {
      const t = n(e?.token_count)
      if (!t) continue
      if (!windows.includes(t)) windows.push(t)
      if (e.is_default === true || e.is_default === 1 || e.is_default === "1") def = t
    }
  }
  if (!windows.length) {
    const list = raw?.available_context_windows ?? raw?.availableContextWindows
    for (const v of Array.isArray(list) ? list : []) if (n(v) && !windows.includes(v)) windows.push(v)
    def = n(raw?.default_context_window ?? raw?.defaultContextWindow)
    if (!windows.includes(def)) def = 0
  }
  windows.sort((a, b) => a - b)
  return { windows, defaultWindow: def }
}

// modelInfo reads one entry of the account's listing: its efforts and
// default from thinking_config (is_reasoning alone when it has none), and
// its context: the largest window it offers (windowsOf), since a request
// that needs more than the default is sent a larger one (windowFor). A
// listing with no windows declares the measured upstream wall for the
// international site (INTL_WALLS), or max_input_tokens elsewhere; the
// request still sends max_input_tokens, not the declared wall, because
// asking for a larger context may change Qoder's rate.
function modelInfo(raw, site) {
  const { windows, defaultWindow } = windowsOf(raw)
  const enterprise = site?.enterpriseModels && raw.source === "organization"
  const wall = site?.intlWalls && Object.hasOwn(INTL_WALLS, raw.key) ? INTL_WALLS[raw.key] : 0
  const m = {
    key: raw.key,
    source: raw.source ?? "",
    name: raw.display_name || raw.key,
    images: !!raw.is_vl,
    context: windows.length ? windows[windows.length - 1] : wall || raw.max_input_tokens || 0,
    sentContext: raw.max_input_tokens > 0 ? raw.max_input_tokens : 0,
    windows,
    defaultWindow,
    thinks: !!raw.is_reasoning,
    alwaysThinks: false,
    efforts: Array.isArray(raw.reasoning_efforts) ? [...raw.reasoning_efforts] : [],
    defaultEffort: "",
    // qoder.com marks even the organization's quota-limited models free.
    // Only personal models can be spared by spareFree on that site.
    free: !enterprise && freeOf(raw, site),
    ...rateOf(raw, enterprise),
    config: raw,
  }
  const tc = raw.thinking_config
  if (tc && typeof tc === "object") {
    m.thinks = tc.enabled != null
    m.alwaysThinks = m.thinks && tc.disabled == null
    m.efforts = []
    if (m.thinks) {
      for (const [name, e] of Object.entries(tc.enabled.efforts ?? {})) {
        m.efforts.push(name)
        if (e?.is_default) m.defaultEffort = name
      }
      const rank = (s) => (EFFORT_ORDER.includes(s) ? EFFORT_ORDER.indexOf(s) : EFFORT_ORDER.length)
      m.efforts.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    }
  }
  return m
}

// sceneModels is the models an agent can pick from the listing: the "app"
// scene's, which is what Qoder's app shows and what a request names
// (qoderBody's product and session_type "app"), in its order, then any
// "chat" model the app no longer lists, after the model it followed there,
// so a pick made before stays served. On 2026-10-12 the app listed Fast
// (fast, 0.8×) where Performance (1.1×) had been, and chat still listed
// Performance (magpie-community/plugins#97). A listing with only one scene
// gives that one. Each key once: the app's entry wins.
function sceneModels(listing) {
  const app = Array.isArray(listing?.app) ? listing.app : []
  const chat = Array.isArray(listing?.chat) ? listing.chat : []
  const out = [...app]
  let after = -1
  for (const m of chat) {
    const i = out.findIndex((x) => x?.key === m?.key)
    if (i >= 0) {
      after = i
      continue
    }
    out.splice(++after, 0, m)
  }
  return out
}

// An international Enterprise seat can have empty app and chat scenes:
// its models are in byok_enterprise. As in qodercli 1.1.112, append them
// after the scene, once per key (not per label). byok_teams is a separate
// catalog, not the organization's models.
function catalogEntries(listing, site) {
  if (site.modelScene) return Array.isArray(listing?.[site.modelScene]) ? listing[site.modelScene] : []
  const entries = sceneModels(listing)
  if (!site.enterpriseModels) return entries
  // An empty catalog is authoritative; an error object in a 200 isn't.
  if (![listing?.app, listing?.chat, listing?.byok_enterprise, listing?.byok_teams].some(Array.isArray))
    throw new Error(`${site.name} models: no model list in the response`)
  if (Array.isArray(listing.byok_enterprise)) {
    for (const m of listing.byok_enterprise) if (m?.source === "organization") entries.push(m)
  }
  const seen = new Set()
  return entries.filter((m) => {
    if (typeof m?.key !== "string" || m.key.trim() !== m.key || seen.has(m.key)) return false
    seen.add(m.key)
    return true
  })
}

// freeView is whether a listing is the one Qoder gives a caller it doesn't
// take for the account: every model that costs credits off, the free ones
// on. Qoder CN's gateway answers a caller it doesn't know with that list
// (2026-11-01: Qwen3.8-Flash on, Auto, Fast, Qwen3.8-Max, DeepSeek, GLM,
// Kimi and MiniMax off, in every scene), and an enterprise qoder.com
// account's stale job token was answered the same (plugins#484). A listing
// with no model that costs credits, or with one of them on, isn't it.
function freeView(entries, site) {
  let off = false
  for (const m of entries) {
    if (!m || ["", "auto", "default"].includes(String(m.key ?? "").trim()) || freeOf(m, site)) continue
    if (m.enable) return false
    off = true
  }
  return off
}

async function fetchListing(site, cred) {
  const url = site.api + MODELS_PATH
  const res = await fetch(url, { headers: cosyHeaders(url, cred, "", site), signal: AbortSignal.timeout(15_000) })
  const text = await res.text()
  if (!res.ok) {
    // a service that deploys no catalog at all (QwenWork's enterprise
    // flagship answers 503 "Model catalog is unavailable") falls back to
    // the list its site ships
    if (res.status === 503 && site.fallbackModels) return site.fallbackModels
    // QwenWork's "User identity could not be verified" (tnt1223 on
    // Discord): before 0.2.57 a biz account's token was refreshed as
    // personal, and no gateway call named the client. A sign-in records
    // the account's identity, which the refresh then asks for.
    const again = res.status === 403 && site.deviceRefreshTarget && /identity could not be verified/i.test(text)
      ? ` — ${site.name} didn't recognise this sign-in's identity; sign in to the account again`
      : ""
    throw new Error(`${site.name} models: HTTP ${res.status}: ${text.trim().slice(0, 512)}${again}`)
  }
  return JSON.parse(text)
}

function configModel(m) {
  const images = !!m.images
  return {
    name: m.name,
    limit: { context: m.context ?? 0, output: 0 },
    // Said either way, image or no image. A kind left out is not "text only"
    // to magpie: it is "the vendor didn't say", and magpie then falls back to
    // models.dev's vote by bare model id — where a same-named model of
    // another vendor may take images, so a text-only one here is sent them
    // (the same mistake codearts 0.2.3 made, fixed there in 0.2.4). The list
    // a site ships is what magpie has before anyone signs in, and what it
    // keeps when a listing can't be fetched (provider.models falls back to
    // it), so those models are the ones most likely to be asked for an image.
    attachment: images,
    modalities: { input: images ? ["text", "image"] : ["text"], output: ["text"] },
    ...(m.efforts?.length ? { reasoning: true, variants: Object.fromEntries(m.efforts.map((e) => [e, { reasoningEffort: e }])) } : {}),
    tool_call: true,
  }
}

function runtimeModel(site, m) {
  return {
    id: m.id,
    providerID: site.id,
    name: m.name ?? m.id,
    api: { id: m.id, url: site.api, npm: CHAT },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context ?? 0, output: 0 },
    capabilities: {
      temperature: true,
      reasoning: !!m.efforts?.length,
      attachment: !!m.images,
      toolcall: true,
      input: { text: true, image: !!m.images, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: Object.fromEntries((m.efforts ?? []).map((e) => [e, { reasoningEffort: e }])),
    // magpie's own: served at no cost to the plan's credits
    free: !!m.free,
    // magpie's own: the credits a request costs, as a multiple, and the
    // price before a discount running now (0: none)
    rate: m.rate ?? 0,
    rateWas: m.rateWas ?? 0,
  }
}

// ---- the request --------------------------------------------------------------

const EFFORT_RANK = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]

function fitEffort(want, levels) {
  if (want === "ultra" && !levels.includes(want)) want = "max"
  if (!levels.length || levels.includes(want)) return want
  const at = EFFORT_RANK.indexOf(want)
  if (at < 0) return want
  let best = want
  let dist = EFFORT_RANK.length
  for (const l of levels) {
    const i = EFFORT_RANK.indexOf(l)
    if (i < 0 || l === "none") continue
    const d = Math.abs(i - at)
    if (d < dist || (d === dist && i > at)) [best, dist] = [l, d]
  }
  return best
}

// SMALL_BUDGET is the largest max_tokens a request can name and still be
// one no client meant to think in: Anthropic's API takes thinking only with
// a budget of at least 1024 tokens and a max_tokens above it, and a client's
// own short asks (a session title, a classification) name such budgets.
// Thinking by default spends them on reasoning: on WorkBuddy, a title asked
// at 64 tokens ended "length" with 64 reasoning tokens and no text
// (plugins#643, itspig).
const SMALL_BUDGET = 1024

// effortFor is whether to think and at which of the model's efforts ("" for
// none): asked for none, a model that always thinks thinks at its lowest;
// asked for nothing, or a level Qoder doesn't name, at its own default —
// unless the request's own budget (max_tokens, 0 when it named none) is
// SMALL_BUDGET or less, which is asked as none.
function effortFor(asked, m, budget = 0) {
  let want = String(asked ?? "").toLowerCase()
  if (!EFFORT_RANK.includes(want)) want = ""
  if (want === "" && budget > 0 && budget <= SMALL_BUDGET) want = "none"
  if (!m.thinks || (want === "none" && !m.alwaysThinks)) return [false, ""]
  if (!m.efforts.length) return [true, ""]
  if (want === "") return [true, m.defaultEffort]
  if (want === "none") return [true, m.efforts[0]]
  return [true, fitEffort(want, m.efforts)]
}

function imageBlock(p) {
  const url = typeof p.image_url === "string" ? p.image_url : p.image_url?.url
  return url ? { type: "image_url", image_url: { url } } : null
}

function blocksOf(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : []
  const out = []
  for (const p of content ?? []) {
    if (p?.type === "text" && p.text != null) out.push({ type: "text", text: p.text })
    else if (p?.type === "image_url") {
      const b = imageBlock(p)
      if (b) out.push(b)
    }
  }
  return out
}

const textOf = (c) => (typeof c === "string" ? c : blocksOf(c).filter((b) => b.type === "text").map((b) => b.text).join(""))

// qoderMessages is the chat's turns as Qoder takes them: text and image
// blocks, an assistant's tool calls as tool_calls, results as tool turns by
// tool_call_id. A tool turn holds text only, so the images a tool returned
// follow in a user turn — the start of the user's own when one comes next.
//
// Qoder turns the whole request away when a tool turn answers no call of the
// turn before it ("Messages with role 'tool' must be a response to a
// preceding message with 'tool_calls'"), where another API takes the same
// conversation. A client's history reaches here with such a turn because it
// dropped the id: either the call lost it, so the result names one no call
// has, or the result kept none. Both are filled in rather than dropped — a
// call without an id is given one, and the results after it take the ids it
// went out with in order, which is the pairing a dropped id means. Only a
// result with no call of its turn left to answer becomes text in the user's
// own turn, so the words the tool returned stay with the conversation.
// callID is the id a call the client sent without one goes out with: the
// same on every turn of the conversation (#290), made from where the call
// is and what it says, so the history Qoder sees doesn't change under a
// prompt cache from one request to the next.
function callID(at, k, c) {
  const args = c.function?.arguments
  const said = typeof args === "string" ? args : JSON.stringify(args ?? {})
  return "call_" + createHash("sha256").update(`${at}\0${k}\0${c.function?.name ?? ""}\0${said}`).digest("hex").slice(0, 32)
}

// reasoningOf is the thinking an assistant turn of the chat carries back:
// reasoning_content (DeepSeek's spelling, which magpie and most clients
// send), else reasoning (OpenRouter's), else reasoning_details' text, ""
// when it carries none.
function reasoningOf(m) {
  let text = ""
  for (const k of ["reasoning_content", "reasoning"]) if (!text && typeof m[k] === "string") text = m[k]
  if (!text && Array.isArray(m.reasoning_details)) text = m.reasoning_details.map((d) => (typeof d?.text === "string" ? d.text : typeof d?.summary === "string" ? d.summary : "")).join("")
  // A blank one (magpie's gateway sends " " for a tool turn with no
  // thinking) is no thinking at all.
  return text.trim() ? text : ""
}

// An assistant turn's thinking goes back in reasoning_content, as Qoder's
// own client sends it (qoder-agent-sdk, Qoder.app 0.x: its converter sets
// reasoning_content on every earlier assistant turn that had thinking).
// It was left out from the plugin's first version on, so a model behind
// Qoder never saw what it had thought on the turns before (uk.jent on
// Discord): on Qoder, DeepSeek-V4-Pro in a tool loop now recalls what its
// thinking before the call said, and said it had none without it. A turn
// with thinking and nothing else is still left out, as that client leaves
// it.
// Kimi on QwenWork (kimi-k3.1-pro) answers 400 "Error in upstream response"
// to an assistant turn with tool_calls and an empty content, which is how
// every OpenAI client records a call-only turn (nanfei892, #1213: 9-token
// bodies, DeepSeek, GLM and Qwen on the same account fine, " " served).
// QwenWork's own client always writes text beside a call. A Kimi model's
// call-only turn carries one space; other models get the turn as written.
function kimiModel(m) {
  const key = String(m?.key ?? "")
  return /^kmodel/i.test(key) || /kimi/i.test(key + " " + (m?.config?.display_name ?? "") + " " + (m?.name ?? ""))
}

function qoderMessages(msgs, opts = {}) {
  const out = []
  const names = {}
  let seen = []
  const showSeen = () => {
    if (seen.length) out.push({ role: "user", content: seen })
    seen = []
  }
  // turn is the assistant turn being answered: the calls no result has
  // answered yet, in the order they were made, and the ones a result after
  // it names (kept), which a result whose id was lost must not take.
  let turn = null
  const asText = (txt, ims) => {
    const said = txt.trim()
    if (!said && !ims.length) return
    if (seen.length) seen.push({ type: "text", text: "\n\n" })
    if (said) seen.push({ type: "text", text: said })
    seen.push(...ims)
  }
  for (const [i, m] of msgs.entries()) {
    if (m.role === "system" || m.role === "developer") continue
    if (m.role === "user") turn = null
    if (m.role !== "user" && m.role !== "tool") showSeen()
    if (m.role === "tool") {
      let txt = textOf(m.content)
      const ims = Array.isArray(m.content) ? m.content.filter((p) => p?.type === "image_url").map(imageBlock).filter(Boolean) : []
      const named = String(m.tool_call_id ?? "").trim()
      // A result naming a call of this turn answers it; one whose id the
      // client lost — none, or one no call here has — answers the earliest
      // call still open that no other result names, which is the order the
      // calls were made in.
      const at = named ? turn?.open.findIndex((id) => id === named) ?? -1 : -1
      const pick = at >= 0 ? at : turn ? turn.open.findIndex((id) => !turn.kept.has(id)) : -1
      if (pick < 0) {
        asText(txt, ims)
        continue
      }
      const answered = turn.open.splice(pick, 1)[0]
      if (ims.length) {
        let of = "tool call " + answered
        const name = names[answered] || m.name
        if (name) of = `${name} (${of})`
        seen.push({ type: "text", text: `[From the result of ${of}:]` }, ...ims)
        const note = ims.length === 1 ? "[The tool returned an image; it follows in the next message.]" : `[The tool returned ${ims.length} images; they follow in the next message.]`
        txt = txt.trim() ? txt + "\n\n" + note : txt + note
      }
      out.push({ role: "tool", tool_call_id: answered, content: txt })
      continue
    }
    if (m.role === "assistant" && m.tool_calls?.length) {
      // a call the client sent without an id gets one, so its result can
      // answer it instead of being turned into text
      const calls = m.tool_calls.map((c, k) => {
        const id = String(c.id ?? "").trim() || callID(i, k, c)
        names[id] = c.function?.name
        const args = c.function?.arguments
        return { id, type: "function", function: { name: c.function?.name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) } }
      })
      const think = reasoningOf(m)
      out.push({ role: "assistant", content: textOf(m.content) || (opts.callText ?? ""), ...(think ? { reasoning_content: think } : {}), tool_calls: calls })
      const open = calls.map((c) => c.id)
      const kept = new Set()
      for (let j = i + 1; j < msgs.length && msgs[j].role === "tool"; j++) {
        const id = String(msgs[j].tool_call_id ?? "").trim()
        if (open.includes(id)) kept.add(id)
      }
      turn = { open, kept }
      continue
    }
    let blocks = blocksOf(m.content)
    if (m.role === "assistant") blocks = blocks.filter((b) => b.type === "text")
    if (!blocks.length) continue
    if (m.role === "user" && seen.length) [blocks, seen] = [[...seen, ...blocks], []]
    const think = m.role === "assistant" ? reasoningOf(m) : ""
    out.push({ role: m.role, content: blocks, ...(think ? { reasoning_content: think } : {}) })
    // a result after the assistant's own words answers no call before it
    turn = null
  }
  showSeen()
  return out
}

// windowFor is the context window a request is sent (context_length) on a
// model that offers several: the one Qoder's client picks by default
// (max_input_tokens without one) while the request fits it, else the
// smallest that holds it, else the largest. A larger window may cost more
// (Qoder: changing the Context "may change the rate"), so it is asked for
// only when the conversation needs it. The request's size is counted
// generously, a token for every 3 bytes of its UTF-8 JSON, so a window is
// raised a little early rather than late, and the reply's max_tokens is
// counted in it: a window holds the prompt and the reply, so a
// conversation of 180K asking 32K for the reply is sent 400K, not the 200K
// it would overflow while magpie says the model takes 1M (yetone/magpie#700).
function windowFor(chat, m, reply = 0) {
  const base = m.defaultWindow || m.sentContext || (m.config?.max_input_tokens > 0 ? m.config.max_input_tokens : 0) || m.context
  if (!m.windows?.length) return base
  const need = Math.ceil(Buffer.byteLength(JSON.stringify({ m: chat.messages ?? [], t: chat.tools ?? [] })) / 3) + Math.max(0, reply)
  if (base > 0 && need <= base) return base
  return m.windows.find((w) => w >= need) ?? m.windows[m.windows.length - 1]
}

// UNCACHED are the blocks Qoder's client never marks for the prompt cache.
const UNCACHED = new Set(["thinking", "redacted_thinking", "tool_use", "tool_result"])

// cacheMarked is the turns as Qoder's own client sends them for the prompt
// cache (#290): every user turn's blocks also as contents, and the last
// block of the last turn that isn't thinking or a tool's marked
// cache_control ephemeral. That is qoder-agent-sdk's (Qoder.app and
// qodercli 1.1.75 alike): the last message's last such block, and nothing
// when the last turn is a tool's. A model behind Qoder that caches only
// what is marked (Anthropic's) read none of a conversation without it,
// while one that caches on its own (Fast) did. The caller's turns are left
// as they were.
function cacheMarked(msgs) {
  const out = msgs.map((m) => (m.role === "user" && Array.isArray(m.content) ? { ...m, contents: m.content } : m))
  const last = out.at(-1)
  if (last?.role !== "user" || !Array.isArray(last.content)) return out
  const at = last.content.findLastIndex((b) => b?.type && !UNCACHED.has(b.type))
  if (at < 0) return out
  const blocks = last.content.slice()
  blocks[at] = { ...blocks[at], cache_control: { type: "ephemeral" } }
  out[out.length - 1] = { ...last, content: blocks, contents: blocks }
  return out
}

// sessionOf is the session_id a request goes out under: one for every turn
// of a conversation and another for each conversation, as Qoder's client
// sends its own session's (#290). Qoder can keep a conversation where its
// prompt is cached only when its turns say they are one. It is the session
// the agent named (named: DSH's x-deepseek-harness-session-id, OpenCode's
// session, as the chat.headers hook is told it, #330), else the client's
// prompt_cache_key (Codex's thread), else its user, else the
// conversation's opening (its system prompt and first user turn), hashed,
// so no key of the client's goes to Qoder as it is. DSH changes its system
// prompt mid-task (yetone/magpie#3298), so its own session is the one that
// holds for the whole task.
function sessionOf(chat, named = "") {
  let seed = named ? "session\0" + named : String(chat.prompt_cache_key ?? "").trim() ? "key\0" + chat.prompt_cache_key : String(chat.user ?? "").trim() ? "user\0" + chat.user : ""
  if (!seed) {
    const msgs = chat.messages ?? []
    const sys = msgs.filter((x) => x.role === "system" || x.role === "developer").map((x) => textOf(x.content))
    const first = msgs.find((x) => x.role === "user")
    seed = "chat\0" + JSON.stringify([sys, first?.content ?? ""])
  }
  const h = createHash("sha256").update(seed).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

// SESSION carries the session magpie (or OpenCode) names a request's
// conversation by, from the chat.headers hook to the loader's fetch. It
// goes no further: nothing of the request's headers is sent to Qoder.
const SESSION = "x-magpie-qoder-session"
// FALLBACK is "1" when magpie has another candidate after this request
// (another account, provider or routing group member): a queued request is
// then answered at once rather than waited out
const FALLBACK = "x-magpie-fallback"

// namedSession is the session a chat.headers hook is told, "" when it
// names none. magpie, with no session header from the agent, makes one of
// the conversation's first user message ("magpie-" and 24 hex digits):
// that names no session, and sessionOf's own hash is taken instead.
function namedSession(input) {
  const s = String(input?.sessionID ?? "").trim()
  if (!s || /^magpie-[0-9a-f]{24}$/.test(s)) return ""
  return s.slice(0, 128)
}

// A task is what Qoder's client sends under one request_set_id and one
// business record (#330): every model call that answers one user prompt,
// the tool loop's turns included. qoder-agent-sdk (Qoder.app's
// qoder-worker-runtime, AgentLifecycle) makes the record once per prompt
// (business.id the prompt's requestSetId, begin_at when the prompt
// started, stage "start"), keeps it for each call of the loop, and moves
// stage to "processing" once a call is answered; only request_id and
// chat_record_id are new on every call. The plugin made a new record for
// every call, so a 265-call DSH task was 265 tasks to Qoder. A task here is
// a session's last user turn: the tool loop repeats it, and a new prompt
// is a new one. TASKS holds at most TASK_MAX of them, each for TASK_IDLE
// after its last call, so a long-running magpie doesn't grow with them.
const TASKS = new Map()
const TASK_MAX = 512
const TASK_IDLE = 2 * 60 * 60 * 1000

// taskName is the business record's name for a task whose prompt is
// prompt, as Qoder's client names an agent task: the prompt's first ten
// characters (qoder-agent-sdk's AgentLifecycle, hdr → C6s: type
// "code_review" takes the session id, every other the prompt, sliced to
// 10 when longer).
const taskName = (prompt) => (prompt.length > 10 ? prompt.slice(0, 10) : prompt)

// taskOf is the task chat's call belongs to, in session sid: made on its
// first call, the same one on every call after. A task let go, or one of
// the session's before a new prompt, ends (endTask).
function taskOf(sid, chat, now = Date.now()) {
  const msgs = chat.messages ?? []
  const at = msgs.findLastIndex((x) => x?.role === "user")
  const key = createHash("sha256").update(JSON.stringify([sid, at, at < 0 ? null : msgs[at].content ?? null])).digest("hex")
  for (const [k, t] of TASKS) {
    if (now - t.used <= TASK_IDLE) break
    TASKS.delete(k)
    endTask(t)
  }
  let t = TASKS.get(key)
  if (t && now - t.used > TASK_IDLE) {
    endTask(t)
    t = undefined
  }
  TASKS.delete(key)
  if (!t) {
    for (const o of TASKS.values()) if (o.sid === sid) endTask(o)
    t = { id: randomUUID(), sid, begin: now, answered: false, name: taskName(at < 0 ? "" : textOf(msgs[at].content)) }
  }
  t.used = now
  TASKS.set(key, t)
  while (TASKS.size > TASK_MAX) {
    const k = TASKS.keys().next().value
    endTask(TASKS.get(k))
    TASKS.delete(k)
  }
  return t
}

// endTask ends task t: its queue leases are let go (release) now, or when
// its last request in flight is done.
function endTask(t) {
  if (!t) return
  if (t.inflight) t.ended = true
  else void release(t)
}

// Qoder CN's kmodel (Kimi K3.1 Pro) fails a chat whose tools hold a oneOf
// with no type, even of objects only, and takes it with "type": "object"
// beside it (congee949, #378: dsh's REA tools, a 502 here). typedUnions is
// the schema with each such oneOf typed object when each branch is typed
// object itself or through a chain of local $refs; nothing else changes,
// and the caller's own schema is not touched.
const SUB_ONE = ["items", "additionalItems", "unevaluatedItems", "contains", "not", "if", "then", "else", "propertyNames", "additionalProperties", "unevaluatedProperties"]
const SUB_LIST = ["anyOf", "oneOf", "allOf", "prefixItems"]
const SUB_MAP = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]
// eachSchema gives see every schema in s, s first: only where JSON Schema
// has one, so a property named "properties" or a default's data isn't read
// as one.
function eachSchema(s, see, depth = 0) {
  if (!s || typeof s !== "object" || Array.isArray(s) || depth > 64) return
  see(s)
  for (const k of SUB_ONE) eachSchema(s[k], see, depth + 1)
  for (const k of SUB_LIST) for (const v of Array.isArray(s[k]) ? s[k] : []) eachSchema(v, see, depth + 1)
  for (const k of SUB_MAP) if (s[k] && typeof s[k] === "object" && !Array.isArray(s[k])) for (const v of Object.values(s[k])) eachSchema(v, see, depth + 1)
}
function typedUnions(schema) {
  if (!schema || typeof schema !== "object") return schema
  const root = structuredClone(schema)
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v)
  const target = (ref) => {
    if (!ref.startsWith("#/")) return undefined
    let at = root
    for (const k of ref.slice(2).split("/")) at = at?.[k.replaceAll("~1", "/").replaceAll("~0", "~")]
    return isObj(at) ? at : undefined
  }
  const object = (b, seen = []) => {
    if (!isObj(b)) return false
    if ("type" in b) return b.type === "object"
    if (typeof b.$ref !== "string" || seen.includes(b.$ref) || seen.length > 16) return false
    return object(target(b.$ref), [...seen, b.$ref])
  }
  eachSchema(root, (s) => {
    if (!("type" in s) && Array.isArray(s.oneOf) && s.oneOf.length && s.oneOf.every((b) => object(b))) s.type = "object"
  })
  return root
}

// saidRefNames is a tool's schema with no property named $ref in it: Qoder
// CN's oa_qwen-plus-main reads the name as a pointer and refuses the schema
// it finds there ("illegal ref, {"), while it takes a real pointer
// (plugins#2887: SigNoz's dashboard tools, whose CommonJSONRef has that one
// field). The object says the key in its description instead, with the
// key's own schema, and allows keys beyond the ones it lists, so the model
// can still write it and the call's arguments need no translating back.
const refNamed = (s) => s.properties && typeof s.properties === "object" && Object.hasOwn(s.properties, "$ref")
function saidRefNames(schema) {
  if (!schema || typeof schema !== "object") return schema
  const root = structuredClone(schema)
  eachSchema(root, (s) => {
    if (!refNamed(s)) return
    const { $ref: named, ...others } = s.properties
    const must = Array.isArray(s.required) && s.required.includes("$ref")
    s.properties = others
    if (must) s.required = s.required.filter((k) => k !== "$ref")
    if (must && !s.required.length) delete s.required
    for (const k of ["additionalProperties", "unevaluatedProperties"]) if (s[k] === false) delete s[k]
    s.description = [s.description, `${must ? "Must" : "May"} have the key "$ref": ${JSON.stringify(named)}`].filter(Boolean).join(" ")
  })
  return root
}

// resolvedRefs is a tool's schema with no $ref left in it, for a model that
// refuses one (mendRefs): what a pointer names in the schema itself (its
// $defs, its definitions, its components) stands where the pointer stood,
// with the words beside the pointer kept over it. A pointer that names
// nothing in the schema, something outside it, or a definition it is
// already inside of (a tree's node naming itself) is left out, which allows
// anything there: the tool stays usable. REF_NODES is how much may be
// inlined in all, for definitions that name each other many times over
// would grow without end; past it a pointer is left out too.
const REF_NODES = 20_000
function resolvedRefs(schema) {
  if (!schema || typeof schema !== "object") return schema
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v)
  // nothing points at the definitions once this is done
  const { $defs, definitions, ...rest } = schema
  const target = (ref) => {
    if (ref === "#") return rest
    if (!ref.startsWith("#/")) return undefined
    let at = schema
    for (const k of ref.slice(2).split("/")) at = at?.[k.replaceAll("~1", "/").replaceAll("~0", "~")]
    return isObj(at) ? at : undefined
  }
  let left = REF_NODES
  const walk = (node, chain) => {
    if (Array.isArray(node)) return node.map((v) => walk(v, chain))
    if (!isObj(node)) return node
    if (chain.length) left--
    // a property may itself be named $ref: its value is a schema, no string
    const ref = typeof node.$ref === "string" ? node.$ref : undefined
    const out = {}
    for (const [k, v] of Object.entries(node)) if (k !== "$ref" || ref === undefined) out[k] = walk(v, chain)
    if (ref === undefined || chain.includes(ref) || left <= 0) return out
    const at = target(ref)
    return at ? { ...walk(at, [...chain, ref]), ...out } : out
  }
  return walk(rest, [])
}

// REFNAMES are the models, by key, that refused a tool's schema for a
// property named $ref (saidRefNames), and REFLESS those that refused one
// with none left, for its pointers (resolvedRefs). A tool's schema goes out
// as the client wrote it to every other model. mendRefs is whether the
// request body was refused for either, its tools mended if so, the name
// first: resolving is the larger change, and a schema of many pointers
// grows by it. The model is remembered, for later requests to go that way
// from the start, and the caller asks again, at most once for each.
const REFNAMES = new Set()
const REFLESS = new Set()
const ILLEGAL_REF = /\billegal ref\b/i
function mendRefs(f, body, m) {
  if (!ILLEGAL_REF.test(f?.message ?? "")) return false
  const tools = body?.tools ?? []
  let named = false
  for (const t of tools) eachSchema(t.function.parameters, (s) => (named ||= refNamed(s)))
  if (!named && !JSON.stringify(tools).includes('"$ref":"')) return false
  if (m?.key) (named ? REFNAMES : REFLESS).add(m.key)
  for (const t of tools) t.function.parameters = (named ? saidRefNames : resolvedRefs)(t.function.parameters)
  return true
}

// modelConfig is the model_config a request carries for model m, built as
// Qoder's own client builds it (Qoder CN's CLI 1.1.81 and desktop 0.4.3,
// the qoder-agent-sdk worker's model resolution): the listing entry's key,
// name, format, image and reasoning flags, source and input size, with an
// empty model, api_key and url, and is_reasoning off when thinking is.
// Never the listing entry as it came: that also holds minimal_version,
// strategies, prices and thinking_config, which no client sends. While it
// was sent whole, Qoder CN billed DeepSeek-Flash (dfmodel, whose entry
// carries a minimal_version) as Auto at Auto's rate, and Kimi-K3.1-Pro
// (none) as itself (magpie-community/plugins#638, square-235); the entry
// is the likely cause, not confirmed on a Qoder CN account.
// A model with no key of its own is refused: Qoder's worker sends a
// request with none as "auto", which is never what was asked for.
function modelConfig(m, thinking, site) {
  const raw = m.config ?? {}
  const key = String(raw.key ?? m.key ?? "").trim()
  if (!key || ["auto", "default"].includes(key) || key !== m.key) throw new Error(`no Qoder model key for "${m.key ?? ""}"`)
  const max = Number.isInteger(raw.max_input_tokens) && raw.max_input_tokens > 0 ? raw.max_input_tokens : 200_000
  return {
    key,
    ...(site?.enterpriseModels && raw.source === "organization" && raw.enterprise_model_id != null ? { enterprise_model_id: raw.enterprise_model_id } : {}),
    display_name: raw.display_name || key,
    ...(raw.outer_provider ? { outer_provider: raw.outer_provider } : { model: "" }),
    format: raw.format ?? "openai",
    is_vl: !!raw.is_vl,
    is_reasoning: !!raw.is_reasoning && thinking,
    api_key: "",
    url: "",
    source: raw.source || "system",
    max_input_tokens: max,
  }
}

// The business record also names the model: Qoder's CLI (qodercli 1.1.82,
// qoder-worker-runtime v3 → snn + model_key) puts the chosen model's key
// there when a prompt starts, and the server attributes the call's billing
// from it. Without it Qoder and Qoder CN booked the call as Auto whatever
// model_config named (plugins#692, chansee97; the same shape as #638, where
// the model_config fix of 0.2.54 did not change the billing). Qoder.app
// 0.4.3 and QwenWork 1.0.46 build their record without it, so a site that
// ships such a client says businessModelKey: false.
//
// APP_CHAT is what Qoder's desktop app (0.5.20 and 0.6.6, its worker runtime's
// remote chat body) says of every chat request it sends, whatever the
// prompt: a streamed free-input turn, version "3". It goes with
// COSY_VERSION, so only to the sites that speak as that app; QwenWork and
// Lingma, with versions of their own, send their own clients' bodies.
const APP_CHAT = { stream: true, chat_task: "FREE_INPUT", is_reply: true, is_retry: false, source: 1, version: "3", aliyun_user_type: "" }

// A chat's structured output (response_format, which magpie also makes of
// Responses' text.format and Anthropic's output_config.format) has no field
// in Qoder's request: its own CLI (qodercli 1.1.98, the parameters its
// worker runtime sends) names temperature, max_tokens, stop, top_p, top_k,
// the reasoning fields, context_length and tool_choice, and gets a schema
// answered by giving the model a StructuredOutput tool it is told to call
// once. The plugin sent none of it, so a strict json_schema came back with
// extra keys, or as plain text (plugins#1854, Napsta6100k).
//
// So a json_schema of an object, on a request with no tools of its own, is
// asked as Qoder's client asks it: that one tool, required, and its call's
// arguments are the answer's text, finished "stop" (formatAnswer). With
// tools of the caller's own, a schema that isn't an object's, or json_object,
// the format is said in the system prompt in magpie's words (its gateway's
// Format.instruction, as for Devin).
const FORMAT_TOOL = "StructuredOutput"
// FORMAT marks a chat whose format is asked as FORMAT_TOOL's call
const FORMAT = Symbol("qoder.format")

// formatSchema is the schema a response_format holds, under json_schema as
// Chat says it or at its top as Responses' text.format says it; undefined
// when it holds none.
function formatSchema(f) {
  const s = f?.json_schema?.schema ?? f?.schema
  return s && typeof s === "object" && !Array.isArray(s) ? s : undefined
}

// callable is the caller's tools the model may call: none under tool_choice
// none, the one named when one is. Qoder takes no tool_choice, and would
// call any other tool it was given.
function callable(chat) {
  const choice = chat.tool_choice
  if (choice === "none") return []
  const one = typeof choice === "object" ? choice?.function?.name : ""
  return (chat.tools ?? []).filter((t) => t?.type === "function" && t.function?.name && (!one || t.function.name === one))
}

// formatted is the chat as it is asked of Qoder: one whose response_format
// is a json_schema of an object and that has no tools of its own gets
// FORMAT_TOOL as its one tool, required; any other chat is itself.
function formatted(chat) {
  const f = chat?.response_format
  if (f?.type !== "json_schema" || chat[FORMAT]) return chat
  const schema = formatSchema(f)
  if (schema?.type !== "object") return chat
  const own = callable(chat)
  if (own.length) return chat
  const said = String(f.json_schema?.description ?? f.description ?? "").trim()
  const description = "Return the answer as this tool's arguments. You MUST call this tool exactly once." + (said ? " " + said : "")
  return { ...chat, tools: [{ type: "function", function: { name: FORMAT_TOOL, description, parameters: schema } }], tool_choice: "required", [FORMAT]: FORMAT_TOOL }
}

// formatLine is the format said in words, "" for a chat with none or one
// asked as FORMAT_TOOL's call.
function formatLine(chat) {
  const f = chat?.response_format
  if (chat?.[FORMAT] || (f?.type !== "json_schema" && f?.type !== "json_object")) return ""
  const schema = f.type === "json_schema" ? formatSchema(f) : undefined
  if (schema) return "Respond with a single JSON value and nothing else, matching this JSON schema:\n" + JSON.stringify(schema) + "."
  return "Respond with a single JSON object and nothing else."
}

// formatAnswer is a chat reply's events (events') with FORMAT_TOOL's call
// as the answer's text: its arguments are the text, the turn ends "stop",
// and text the model wrote beside the call, which isn't JSON, is dropped.
// Text is held until it is known whether a call comes; with none, it is
// given at the end as written. A second call is dropped too. Reasoning,
// errors and the usage go on as they come.
async function* formatAnswer(it, first) {
  let held = []
  let call // the output index of the call taken, once it began
  try {
    for (let r = first; !r.done; r = await it.next()) {
      const e = r.value
      if (e.text) {
        if (call === undefined) held.push(e)
        continue
      }
      if (e.tool) {
        if (call === undefined) {
          call = e.tool.index
          held = []
          if (e.tool.args) yield { text: e.tool.args }
        }
        continue
      }
      if (e.args) {
        if (e.args.index === call && e.args.text) yield { text: e.args.text }
        continue
      }
      if (e.stop) {
        yield* held
        held = []
        yield { ...e, stop: e.stop === "tool_calls" ? "stop" : e.stop }
        continue
      }
      if (e.error) yield* held
      yield e
    }
    yield* held
  } finally {
    // a client gone mid-answer lets go of Qoder's stream too
    await it.return?.()
  }
}

// qoderBody is the plaintext agent_chat_generation takes for a chat
// completion request, for model m, in the session the agent named (named,
// "" when none) and the task it is a call of (taskOf's, a new one when
// none is given). A site on this protocol with its own values (QwenWork)
// passes itself last.
function qoderBody(chat, m, named = "", task, site) {
  const given = (chat.messages ?? []).filter((x) => x.role === "system" || x.role === "developer").map((x) => textOf(x.content)).filter(Boolean).join("\n\n")
  const system = nameAlone(harnessComma(asAgentSDK(neutralKimi(given))))
  const tools = callable(chat)
  const baseSystem = site?.systemPrompt ?? QODER_SYS
  let sysText = system ? baseSystem + "\n\n" + system : baseSystem
  if ((chat.tool_choice === "required" || chat.tool_choice?.function?.name) && tools.length) sysText += "\nYou must call an available function in this response."
  const format = formatLine(chat)
  if (format) sysText += "\n\n" + format
  const sys = { type: "text", text: sysText }
  const budget = chat.max_completion_tokens || chat.max_tokens || 0
  const [thinking, effort] = effortFor(chat.reasoning_effort, m, typeof budget === "number" ? budget : 0)
  const asked = chat.max_completion_tokens || chat.max_tokens || 32000
  const cap = outputCap(m)
  const params = { enable_thinking: thinking, max_tokens: cap > 0 && asked > cap ? cap : asked }
  if (effort) params.reasoning_effort = effort
  const window = windowFor(chat, m, params.max_tokens)
  if (window > 0) params.context_length = window
  const request = randomUUID()
  const session = sessionOf(chat, named)
  task ??= taskOf(session, chat)
  const body = {
    request_id: request,
    request_set_id: task.id,
    chat_record_id: request,
    session_id: session,
    // what the app's request says of itself beside its version
    ...(site?.cosyVersion ? {} : APP_CHAT),
    parameters: params,
    business: { product: site?.businessProduct ?? "app", version: site?.cosyVersion ?? COSY_VERSION, type: "agent", id: task.id, name: task.name ?? "", begin_at: task.begin, stage: task.answered ? "processing" : "start", ...(site?.businessModelKey === false ? {} : { model_key: m.key }) },
    agent_id: "agent_common",
    task_id: "common",
    session_type: site?.sessionType ?? "app",
    model_config: modelConfig(m, thinking, site),
    system: [sys],
    messages: [{ role: "system", content: [sys] }, ...cacheMarked(qoderMessages(chat.messages ?? [], { callText: kimiModel(m) ? " " : "" }))],
  }
  const schema = (v) => {
    if (REFNAMES.has(m?.key)) v = saidRefNames(v)
    return REFLESS.has(m?.key) ? resolvedRefs(v) : v
  }
  if (tools.length)
    body.tools = tools.map((t) => ({
      type: "function",
      function: { name: t.function.name, description: t.function.description ?? "", parameters: schema(typedUnions(t.function.parameters)) ?? { type: "object", properties: {} } },
    }))
  return body
}

// OUTPUT_CAPS are the largest max_tokens a model takes where its listing
// entry names none: Qoder CN's QoDuck (lmodel) answers a larger one with a
// 400 "Error in upstream response: Range of max_tokens should be [1,
// 131072]", whatever the account (plugins#822, Gruu6y). A client asking
// DeepSeek's 384K output was refused on every try, and each refusal rested
// another account.
const OUTPUT_CAPS = { lmodel: 131072 }
// LEARNED_CAPS are the ceilings Qoder named in such a refusal, by model
// key, for a model whose entry and OUTPUT_CAPS give none or a wrong one: the
// refused request is asked again once at that ceiling, and later ones are
// sent it from the start.
const LEARNED_CAPS = new Map()
// MAX_TOKENS_RANGE is that refusal's own words.
const MAX_TOKENS_RANGE = /\brange of max_tokens should be \[\s*(\d+)\s*,\s*(\d+)\s*\]/i

// outputCap is the largest max_tokens model m takes, 0 when none is known:
// what a refusal named, which is Qoder's own word, else its listing
// entry's own (max_output_tokens), else OUTPUT_CAPS. A request's max_tokens is never sent above it, and one
// asked lower is sent as asked.
function outputCap(m) {
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0)
  const raw = m?.config ?? {}
  return n(LEARNED_CAPS.get(m?.key)) || n(raw.max_output_tokens) || n(raw.maxOutputTokens) || n(OUTPUT_CAPS[m?.key])
}

// reclamp is whether the request body was refused for a max_tokens above
// model m's ceiling (failure's maxTokens), lowered to it if so: the
// ceiling is remembered for the model, and the caller asks again once.
function reclamp(f, body, m) {
  const cap = f?.maxTokens
  if (!(cap > 0) || !(body?.parameters?.max_tokens > cap)) return false
  if (m?.key) LEARNED_CAPS.set(m.key, cap)
  body.parameters.max_tokens = cap
  return true
}

// failure is the status and message for a Qoder failure. Qoder's own code
// says what it is, read as Qoder's client reads it (QoderErrorCode in the
// app's qoder-agent-sdk worker): only 105 (loginExpired) is a lapsed
// sign-in there, so a 401/403 that carries another code isn't one here
// either (#98: a queued 10605 came as a 403 and read as "sign in again").
// A refused chat with no code keeps the built-in's 401, and a quota is a
// 429.
const QUEUED = "10605"
// the codes Qoder's client counts as a plan's usage or credits used up
const QUOTA_CODES = new Set(["110", "112", "113", "114", "115", "116", "117", "118", "119", "122"])
// refusals of this request, not of the account: sensitive content, not
// supported, input too long, too many media, a custom model's service
const REQUEST_CODES = new Set(["406", "416", "430", "80411", "80412", "100400", "100401", "100403"])
// SENSITIVE is Qoder's content safety check refusing the conversation: its
// code 406, or an HTTP 406 whose body names no other code of Qoder's
// ("Session blocked, Please clear context try again"). Qwen Code, Qoder's
// own CLI on the same backend, reads an HTTP 406 as content filtered
// (errorPresentation.ts, CONTENT_FILTERED_MESSAGE), and its maintainers
// confirm it is a content-safety rejection that asking again in the same
// conversation doesn't clear (QwenLM/qwen-code#16915). It goes to magpie
// as its content_filter convention (plugins#1264): a 400 whose error type
// is content_filter, Qoder's 406 kept as the code, so magpie's routing
// decides whether another candidate is asked (its RefusalRetries) and
// rests no account; as a plain 400 or 406 the group ended at it.
const SENSITIVE = "406"
const BUSY_WAIT = 30
// UPSTREAM_FAILED is Qoder saying the model's own vendor behind it failed:
// "Error in upstream response", which Qoder sends as a 400 (SlouchyQuill507
// on Discord, qoder-cn). Nothing is wrong with the request or the account,
// so it is a 502, which magpie asks again or of another account, not a
// 400 that ends the turn as the client's fault. A request too long for the
// model fails the same way, and magpie tells that one apart by its size
// (tooLongUnsaid), at 502 as at 400.
const UPSTREAM_FAILED = /\berror in upstream response\b/i
// CONTEXT_LENGTH is a model's refusal of a request past its context
// window, in the vendor's words: "This model's maximum context length is
// 1048576 tokens. However, you requested 1050184 tokens (921784 in the
// messages, 128400 in the completion). Please reduce the length of the
// messages or completion." Qoder can send it behind "Error in upstream
// response", which read as the vendor failing was a 502, and magpie asks a
// 502 again: a manual /compact on qoder/dfmodel met 6 such 502s with the
// same counts, and the compaction never finished (plugins#3034). The
// request is too long on every account, so it is a 400 with the vendor's
// counts kept, which the client can compact on. magpie's own guess at an
// overflow that says nothing (tooLongUnsaid) reads Qoder's 400, not its
// 502.
const CONTEXT_LENGTH = /\bmaximum context length is \d[\d,]* tokens\b/i
// ALLOWANCE_USED is Qoder saying, with a 401/403, that a plan's allowance
// is used up, in words and with no code of its own. "Daily allowance
// exhausted. Confirm to continue at 0.8 times the normal model price using
// credits." came as a 403 on an international personal_ultra account with
// credits left (plugins#2332); its body and any code weren't recorded, and
// no Qoder client we have (Qoder.app 0.4.3, qodercli 1.1.110) holds the
// words or a code for them, so it is matched on its words. The other two
// are the words Qoder's own client reads as a used-up allowance with no
// code (todayUsageLimitExceeded and usageLimitExceeded in qodercli's
// error-text reader). The sign-in is fine, so it is a quota: a 429 with
// Qoder's words, the sign-in kept and no renewal tried. Continuing on
// credits is the user's own choice, which Qoder's client asks for each
// request: the plugin never confirms it for them.
const ALLOWANCE_USED = /\b(?:daily allowance exhausted|billing daily count exceeded|user quota exhausted)\b/i
// PAID_CONFIRM_CODES are the codes with which Qoder says a model's free
// use for the day is spent and it would go on with the account's Credits
// once the user says so: 145 "Free usage limit reached for this model" and
// 146 "Daily free usage limit reached for this model", whose card in Qoder
// Desktop 0.6.8 has a Continue button (continueWithCredits). The 403
// "Daily allowance exhausted. Confirm to continue at 0.8 times the normal
// model price using credits." came with 146 (KKRainbow, plugins#2332).
// Continue sends the next request with Cosy-Paid-Confirmed: true, for that
// request alone (Qoder Desktop 0.6.8's app.asar: resolveErrorAction answers
// {paidConfirmed: true}, which goes out as extra_headers
// {"Cosy-Paid-Confirmed": "true"}; qodercli 1.1.110's remote-chat stream
// sets the same header). Each is a quota here, and the loader sends the
// request once more with that header only when the user turned on the
// provider's PAID_OPTION switch. Qoder's 147 (an exclusive pack running
// low) has the button too and is left out: it isn't a used-up allowance.
const PAID_CONFIRM_CODES = new Set(["145", "146"])
const PAID_HEADER = "Cosy-Paid-Confirmed"
const PAID_OPTION = "continue_with_credits"

function failure(status, text) {
  if (status < 400 || status > 599) status = 502
  let msg = String(text ?? "").trim()
  let code = ""
  let queue
  try {
    let j = JSON.parse(msg)
    // #167: an HTTP/message wrapper can hold the actual 10605 body.
    // Unwrap only that known queue code; a real auth/credit/request code
    // on the outer body remains authoritative.
    const outerCode = j?.code == null ? "" : String(j.code)
    if (["", "401", "403"].includes(outerCode) && typeof j?.message === "string") {
      try {
        const inner = JSON.parse(j.message.trim())
        if (inner && !Array.isArray(inner) && String(inner.code) === QUEUED) j = inner
      } catch {}
    }
    code = j?.code == null ? "" : String(j.code)
    if (j?.message) msg = String(j.message)
    // An enterprise model's upstream quota comes as a 403 inside the
    // stream. 101400 wraps the vendor's error; its upstream_code, not
    // that wrapper or the HTTP status, says it's a quota (qodercli 1.1.112).
    if (code === "101400" && j.upstream_code === "insufficient_quota") {
      const data = /^data: *(.+)$/m.exec(msg)
      if (data) {
        try { msg = JSON.parse(data[1])?.error?.message || msg } catch {}
      }
      return { status: 429, message: `usage limit reached: ${msg} (Qoder ${code}: ${j.upstream_code})`, code: j.upstream_code, signIn: "" }
    }
    // details is a JSON string, or the object itself (gjson reads either)
    const d = typeof j?.details === "string" ? JSON.parse(j.details.trim()) : j?.details
    if (d?.error?.message) msg += ": " + d.error.message
    // the queue's state: the message itself, as a JSON string, or a field
    queue = j?.queue && typeof j.queue === "object" ? j.queue : undefined
    if (!queue && typeof j?.message === "string" && j.message.trim().startsWith("{")) {
      const q = JSON.parse(j.message.trim())
      if (q && typeof q === "object" && ("isQueued" in q || "serviceAvailable" in q || "retryAfterSeconds" in q)) queue = q
    }
  } catch {}
  msg ||= STATUS_CODES[status] ?? `HTTP ${status}`
  // Qoder's queue for the model: busy for now, with when to ask again. The
  // sign-in is fine (the same token reads the models and the usage), so it
  // is a 503 with Retry-After, which magpie asks again after, and never
  // touches the account's sign-in.
  if (code === QUEUED || queue?.isQueued === true || queue?.serviceAvailable === false) {
    const n = Number(queue?.retryAfterSeconds)
    const wait = Number.isFinite(n) && n > 0 ? Math.ceil(n) : BUSY_WAIT
    const model = queue?.modelKey ? ` for ${queue.modelKey}` : ""
    // queueCount counts the request itself (1 = this request alone, nothing
    // ahead of it; see stuckKey). Say the number ahead, not the queue length.
    const queued = Number(queue?.queueCount)
    const ahead = Number.isFinite(queued) && queued > 1 ? `, ${Math.floor(queued) - 1} ahead` : ""
    const tier = queue?.queueType ? ` (this plan's queue: ${queue.queueType}${ahead})` : ahead ? ` (${ahead.slice(2)})` : ""
    const what = queue?.isQueued === true ? "queued the request" : "is busy"
    return { status: 503, message: `Qoder ${what}${model}${tier}; try again in ${wait}s`, retryAfter: wait, signIn: "", queue: queue ?? {} }
  }
  if (QUOTA_CODES.has(code)) return { status: 429, message: "usage limit reached: " + msg, signIn: "" }
  if (PAID_CONFIRM_CODES.has(code)) return { status: 429, message: "usage limit reached: " + msg, signIn: "", paidConfirm: code }
  if (code === SENSITIVE || (status === 406 && !/^\d+$/.test(code)))
    return {
      status: 400,
      message: `${msg} — Qoder's content safety check refused this conversation (406); sent again with the same history it is refused again, so start a new conversation`,
      signIn: "",
      type: "content_filter",
      code: 406,
    }
  if (REQUEST_CODES.has(code)) return { status: 400, message: `Qoder refused the request (${code}): ${msg}`, signIn: "" }
  // a max_tokens above the model's ceiling, said behind "Error in upstream
  // response": the request's fault on every account, so a 400 that rests
  // none, with the ceiling for ask to send again at (plugins#822)
  const range = MAX_TOKENS_RANGE.exec(msg)
  if (range) return { status: 400, message: `Qoder refused the request's max_tokens: ${msg}`, signIn: "", maxTokens: Number(range[2]) }
  // a request past the model's context, said behind "Error in upstream
  // response" or on its own: the request's 400, the vendor's counts kept
  if (CONTEXT_LENGTH.test(msg)) return { status: 400, message: msg, signIn: "" }
  if (UPSTREAM_FAILED.test(msg)) return { status: 502, message: msg, signIn: "" }
  // a refused chat is the built-in's 401, which never marked the account
  // lapsed: only a refused refresh did (errorResponse says kept). Qoder's
  // own words go with it: a 401 right after signing in isn't a lapsed
  // sign-in, and its reason is what says what is (Yayoi_no_yume on X).
  // lapsed: the job token the call carried was refused, which the loader
  // renews once and asks again with (plugins#474) before it says so.
  if (status === 401 || status === 403) {
    if (code !== "105" && ALLOWANCE_USED.test(msg))
      return { status: 429, message: `usage limit reached: ${msg} (Qoder said ${status}; the plugin never confirms paying with credits for you)`, signIn: "" }
    const said = msg && msg !== STATUS_CODES[status] ? ` (Qoder said ${status}: ${msg.slice(0, 300)})` : ""
    return { status: 401, message: "the sign-in lapsed — sign in again" + said, lapsed: true }
  }
  // Qoder's words go with the status and code they came in, and the reply
  // itself when it says more than the message: a 429 that names no quota
  // ("All models failed", QwenWork) is not shown as an account's limit
  // with nothing to tell it apart (dsh, QwenWork flash)
  if (status === 429 || msg.toLowerCase().includes("quota")) {
    const raw = String(text ?? "").trim()
    const seen = `Qoder replied HTTP ${status}${code ? `, code ${code}` : ""}`
    const body = raw && raw !== msg ? `: ${raw.slice(0, 400)}` : ""
    return { status: 429, message: `usage limit reached: ${msg} (${seen}${body})` }
  }
  return { status, message: msg }
}

// errorResponse is a failure as OpenAI's API gives it. signIn is what it
// means for the account (magpie's X-Magpie-Sign-In): a 401 keeps it unless
// told expired, since the built-in marked only a refused refresh. retryAfter
// (seconds) is sent as Retry-After. type and code, when failure names them
// (a content refusal's content_filter and 406), go in place of qoder_error
// and the status.
const errorResponse = ({ status, message, signIn = status === 401 ? "kept" : undefined, retryAfter, type = "qoder_error", code = status }) =>
  new Response(JSON.stringify({ error: { message, type, code } }), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...(signIn ? { "X-Magpie-Sign-In": signIn } : {}),
      ...(retryAfter > 0 ? { "Retry-After": String(retryAfter) } : {}),
    },
  })

// ---- Qoder's queue -------------------------------------------------------------

// A chat Qoder answers with its queue code (10605) is waited out as Qoder's
// own client waits it (qoder-agent-sdk's worker in Qoder.app 0.4.3, its
// "[ModelQueue]" path): it asks GET /api/v2/service/ask/queue/status with
// the request's requestSetId, the model and the plan's queueType, at once
// and then every retryAfterSeconds (held to 0.5s..30s, 30s when unsaid),
// while the state says isQueued or serviceAvailable false. Once isQueued is
// false it waits that state's retryAfterSeconds, if any, and sends the
// request again in the same request_set_id under a new request_id and
// chat_record_id, up to 10 times; the refused call's stream is closed. Three failed asks
// in a row, a 404 (no queue there) or a state with neither field end the
// wait. Qoder's client waits up to an hour, and so does a streamed request
// here (QUEUE.held, from the request's start): at the first queue answer
// it is given its 200 and an SSE comment at once, and one every
// QUEUE.beat while it waits, so the agent is never left with nothing.
// magpie hears the comments as the reply going on (its plugin host gives
// a body 30 minutes between bytes, its translated replies keep the client
// alive while the upstream is heard from) and tells a Codex client
// response.in_progress for each, the event its 300s idle timeout counts
// (plugins#807: at the old 4-minute cap Codex saw a 503 and a restart).
// What comes of the wait goes on in the same stream: the answer, or the
// refusal as the stream's error. A request not streamed has nothing to
// keep its client alive with, and waits QUEUE.budget at most, then the
// 503 with Retry-After it was before, so magpie may ask another account.
// A queued request holds a lease in Qoder's queue, under its
// request_set_id and model, until Qoder hears /api/v2/service/ask/finish
// (queueFinish); unheard, only Qoder's TTL lets it go. Qoder's client
// (qoderclicn 1.1.98 and Qoder.app's qoder-worker-runtime, "[ModelQueue]")
// registers one on each 10605 and tells finish when its turn ends, when
// its session ends, and at once when the request gives up waiting. The
// plugin never told it (plugins#1560: a Qoder CN account queued in p2 and
// p4 while its plan's credits went unused). Here a lease ends when the
// request gives up the wait, and when its task does: the session's next
// prompt, or the task let go for TASK_IDLE or TASK_MAX.
const QUEUE_STATUS_PATH = "/algo/api/v2/service/ask/queue/status"
const QUEUE_FINISH_PATH = "/algo/api/v2/service/ask/finish?Encode=1"
const QUEUE = {
  budget: 4 * 60 * 1000, // the longest a request not streamed is held, its first answer's wait included
  held: 60 * 60 * 1000, // the longest a streamed one is, as Qoder's client waits
  beat: 10_000, // the longest a held stream's client goes without a comment
  shortest: 500,
  longest: 30_000,
  unsaid: 30_000, // a pause when the queue gives no retryAfterSeconds
  recoveries: 10, // the queue waited out this many times, at most, for one request
  failures: 3, // status asks failing in a row that end the wait
  ask: 30_000, // the longest one status ask may take
  finish: 3_000, // the longest a finish may take, as Qoder's client gives it
  // the longest a call waits for Qoder's first event (headers included).
  // Qoder CN once held a call 15 minutes with nothing sent and nothing to
  // log (#1204); after this it is a 504 that says so, which magpie can
  // fail over from. A queued call answers its 10605 at once, and a
  // thinking model streams its reasoning, so a real answer starts sooner.
  silent: 120_000,
  // the longest a wait goes on with nothing ahead of the request
  // (queueCount 1 or none) and the queue's state the same at every ask.
  // Qoder CN once held such a RESOURCE_LIMIT queue unchanged, 1 in p4,
  // for every request from one hour on (plugins#1220): the hour's hold
  // then left the agent with keepalives only. After this it is the
  // queue's 503 with Retry-After, which magpie can rest the account on
  // or fail over from. A queue with others ahead is waited out as
  // Qoder's client waits it (#807).
  stuck: 5 * 60 * 1000,
  now: () => Date.now(),
  // a line for magpie's log (the plugin host's stderr, app.log's
  // "plugin: " lines): each step of a queued request's wait
  log: (line) => console.warn(line),
  // every calls fn each ms until the returned stop is called
  every: (fn, ms) => {
    const t = setInterval(fn, ms)
    return () => clearInterval(t)
  },
  pause: (ms, signal) =>
    new Promise((ok, no) => {
      if (signal?.aborted) return no(signal.reason ?? new DOMException("aborted", "AbortError"))
      const t = setTimeout(() => {
        signal?.removeEventListener("abort", stop)
        ok()
      }, ms)
      const stop = () => {
        clearTimeout(t)
        no(signal.reason ?? new DOMException("aborted", "AbortError"))
      }
      signal?.addEventListener("abort", stop, { once: true })
    }),
}

// queuePause is how long to wait before asking the queue again: the
// queue's retryAfterSeconds held to 0.5s..30s, or 30s when it said none.
function queuePause(seconds) {
  const n = Number(seconds)
  const ms = Number.isFinite(n) ? n * 1000 : QUEUE.unsaid
  return Math.min(QUEUE.longest, Math.max(QUEUE.shortest, ms))
}

class QueueEnd extends Error {}

// queueSays is a queue state as Qoder gave it, its fields by Qoder's names,
// for magpie's log and the refusal a wait ends with: what the queue said
// (plugins#1560: the reporter had no way to see it).
const QUEUE_FIELDS = ["isQueued", "serviceAvailable", "queueType", "queueCount", "retryAfterSeconds", "waitTime", "subCode", "modelKey"]
function queueSays(st) {
  if (!st || typeof st !== "object") return "nothing of the queue"
  const said = QUEUE_FIELDS.filter((k) => st[k] !== undefined && st[k] !== null && st[k] !== "").map((k) => `${k} ${st[k]}`)
  return said.length ? said.join(", ") : "nothing of the queue"
}

// queueLog logs a step of the wait of ask, the request of site
function queueLog(site, ask, text) {
  try {
    QUEUE.log(`${site?.id ?? "qoder"}: ${ask.modelKey} in request set ${String(ask.requestSetId).slice(0, 8)}: ${text}`)
  } catch {}
}

// queueState is the queue's state in a status reply, found as Qoder's
// client finds it: the object, or one under data/result/message/body, as
// an object or a JSON string, that says isQueued or serviceAvailable.
function queueState(text) {
  let root
  try {
    root = JSON.parse(text)
  } catch {
    return undefined
  }
  const todo = [root]
  const seen = new Set()
  while (todo.length) {
    const o = todo.shift()
    if (!o || typeof o !== "object" || Array.isArray(o) || seen.has(o)) continue
    seen.add(o)
    const flag = (v) => (typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : undefined)
    const isQueued = flag(o.isQueued)
    const serviceAvailable = flag(o.serviceAvailable)
    if (isQueued !== undefined || serviceAvailable !== undefined) {
      const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v))
      const str = (v) => (typeof v === "string" && v ? v : undefined)
      return { isQueued, serviceAvailable, modelKey: str(o.modelKey), queueType: str(o.queueType), retryAfterSeconds: num(o.retryAfterSeconds), queueCount: num(o.queueCount), waitTime: num(o.waitTime), subCode: str(o.subCode) }
    }
    for (const k of ["data", "result", "message", "body"]) {
      const v = o[k]
      if (v && typeof v === "object") todo.push(v)
      else if (typeof v === "string")
        try {
          todo.push(JSON.parse(v))
        } catch {}
    }
  }
  return undefined
}

// queueStatus asks Qoder's queue where the request stands.
async function queueStatus(api, cred, { requestSetId, modelKey, queueType, requestId, sessionId }, signal, deadline, site) {
  const q = new URLSearchParams({ requestSetId, modelKey })
  if (queueType) q.set("queueType", queueType)
  const url = `${api}${QUEUE_STATUS_PATH}?${q}`
  const headers = { ...cosyHeaders(url, cred, "", site), "X-Request-ID": requestId, "X-Session-ID": sessionId }
  delete headers["Content-Type"]
  const left = Math.min(QUEUE.ask, deadline - QUEUE.now())
  if (left <= 0) throw new QueueEnd("the queue's wait ran out")
  const res = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(left)]) : AbortSignal.timeout(left) })
  const text = await res.text()
  if (res.status === 404) throw new QueueEnd("Qoder has no queue status here")
  if (!res.ok) throw new Error(`queue status: HTTP ${res.status}`)
  const st = queueState(text)
  if (!st) throw new QueueEnd("the queue status said nothing of the queue")
  return st
}

// queueReady: the queue lets the request through, as Qoder's client reads
// a status (qoderclicn 1.1.98, qoder-worker-runtime: isQueued false and
// serviceAvailable not false). isQueued false with the service unavailable
// is waited on: sent then, the request is only queued again.
const queueReady = (st) => st.isQueued === false && st.serviceAvailable !== false

// queueFinish tells Qoder's queue a lease is done, as Qoder's client's
// finish does: POST /api/v2/service/ask/finish?Encode=1, signed, its body
// {payload, encodeVersion: "1"} encoded as a chat's is, the payload the
// lease's model_key and request_set_id, the user's id and the
// milliseconds since the lease began. Best effort: it waits QUEUE.finish
// at most, and a failure leaves the lease to Qoder's TTL, as there.
async function queueFinish(lease) {
  const { api, cred, site, requestSetId, modelKey, began } = lease
  if (!cred?.uid) return
  try {
    const url = api + QUEUE_FINISH_PATH
    const payload = JSON.stringify({ model_key: modelKey, request_set_id: requestSetId, user_id: cred.uid, time_consumed: Math.max(0, Math.round(QUEUE.now() - began)) })
    const wire = encodeBody(JSON.stringify({ payload, encodeVersion: "1" }))
    const res = await fetch(url, { method: "POST", headers: cosyHeaders(url, cred, wire, site), body: wire, signal: AbortSignal.timeout(QUEUE.finish) })
    await res.arrayBuffer()
  } catch {}
}

// leaseOf registers the queue's lease for a request of task t, once for
// its request_set_id and model, from the first 10605.
function leaseOf(t, lease) {
  t.leases ??= new Map()
  const key = JSON.stringify([lease.requestSetId, lease.modelKey])
  if (!t.leases.has(key)) t.leases.set(key, lease)
  return key
}

// release tells finish for task t's leases (key's alone when given), and
// forgets them.
function release(t, key) {
  if (!t?.leases?.size) return Promise.resolve()
  const done = key === undefined ? [...t.leases.values()] : t.leases.has(key) ? [t.leases.get(key)] : []
  if (key === undefined) t.leases.clear()
  else t.leases.delete(key)
  return Promise.all(done.map(queueFinish))
}

// stuckKey is what a queue's state says of the request's place in it, or
// "" when others are ahead of it (a queue that moves while they are
// served is waited out, QUEUE.stuck never ends it).
function stuckKey(st) {
  const n = Number(st?.queueCount)
  if (Number.isFinite(n) && n > 1) return ""
  return JSON.stringify([st?.isQueued, st?.serviceAvailable, Number.isFinite(n) ? n : null, st?.queueType ?? null, st?.subCode ?? null, st?.retryAfterSeconds ?? null])
}

// queueWait waits in Qoder's queue for the request, from the state its
// refusal gave, until the queue lets it through (true) or the wait ends
// (false). A wait ended by QUEUE.stuck sets ask.stuck. A cancelled request
// throws.
async function queueWait(api, cred, ask, first, signal, deadline, site) {
  const began = QUEUE.now()
  let q = first ?? {}
  let asked = false
  let failed = 0
  let same = stuckKey(q)
  let since = QUEUE.now()
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError")
    const ranOut = () => (queueLog(site, ask, `the wait ran out after ${Math.round((QUEUE.now() - began) / 1000)}s`), false)
    if (QUEUE.now() >= deadline) return ranOut()
    if (asked) await QUEUE.pause(Math.min(queuePause(q.retryAfterSeconds), Math.max(0, deadline - QUEUE.now())), signal)
    asked = true
    if (QUEUE.now() >= deadline) return ranOut()
    let st
    try {
      st = await queueStatus(api, cred, { ...ask, modelKey: q.modelKey ?? ask.modelKey, queueType: q.queueType ?? ask.queueType }, signal, deadline, site)
    } catch (e) {
      if (signal?.aborted) throw signal.reason ?? e
      if (e instanceof QueueEnd) {
        queueLog(site, ask, `the wait ends: ${e.message}`)
        return false
      }
      queueLog(site, ask, `queue status ask failed: ${e?.message ?? e}`)
      if (++failed >= QUEUE.failures) {
        queueLog(site, ask, `the wait ends: ${failed} status asks failed in a row`)
        return false
      }
      q = { ...q, retryAfterSeconds: undefined }
      continue
    }
    failed = 0
    ask.last = st
    queueLog(site, ask, `queue status: ${queueSays(st)}${queueReady(st) ? "; through, sending it again" : ""}`)
    q = { ...st, modelKey: st.modelKey ?? q.modelKey, queueType: st.queueType ?? q.queueType }
    const key = stuckKey(q)
    if (!key || key !== same) {
      same = key
      since = QUEUE.now()
    } else if (QUEUE.now() - since >= QUEUE.stuck && !queueReady(st)) {
      ask.stuck = true
      queueLog(site, ask, `the wait ends: the queue hasn't moved in ${Math.round(QUEUE.stuck / 60_000)} minutes with nothing ahead`)
      return false
    }
    if (queueReady(st)) {
      if (st.retryAfterSeconds > 0) await QUEUE.pause(Math.min(queuePause(st.retryAfterSeconds), Math.max(0, deadline - QUEUE.now())), signal)
      return QUEUE.now() < deadline
    }
    if (st.serviceAvailable === false || st.isQueued === true) continue
    queueLog(site, ask, "the wait ends: the status is neither queued nor through")
    return false
  }
}

// holdQueued is a streamed request's reply while Qoder's queue holds it
// (queueWait): its 200 and a comment saying the queue now, a comment every
// QUEUE.beat after, and then what came of the wait (follow): the answer's
// stream, or a refusal as the stream's error, as answer ends a stream that
// fails. signal ends the wait when the client goes, by its request's
// signal or by cancelling this stream.
function holdQueued(f, clientSignal) {
  const enc = new TextEncoder()
  const gone = new AbortController()
  let ctl, stop, reader
  let closed = false
  const say = (text) => {
    if (closed) return
    try {
      ctl.enqueue(enc.encode(text))
    } catch {}
  }
  const end = () => {
    stop?.()
    if (closed) return
    closed = true
    try {
      ctl.close()
    } catch {}
  }
  const body = new ReadableStream({
    start(c) {
      ctl = c
      say(`: ${String(f.message).replace(/[\r\n]+/g, " ")}\n\n`)
      stop = QUEUE.every(() => say(": queued\n\n"), QUEUE.beat)
    },
    cancel(reason) {
      stop?.()
      closed = true
      gone.abort(reason ?? new DOMException("the client went away", "AbortError"))
      reader?.cancel(reason).catch(() => {})
    },
  })
  const response = new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
  const follow = async (done) => {
    const res = await done
    stop?.()
    if (closed) return res.body?.cancel().catch(() => {})
    if (!res.ok) {
      let message = res.statusText || `HTTP ${res.status}`
      let code = res.status
      let type
      try {
        const error = (await res.json())?.error
        message = error?.message ?? message
        // The queue already sent HTTP 200. Keep the refusal's wire fields
        // instead of reducing it to the eventual response's HTTP status.
        if (error?.type === "content_filter") {
          type = error.type
          code = error.code ?? code
        }
      } catch {}
      say(`data: ${JSON.stringify({ error: { message, ...(type ? { type } : {}), code } })}\n\n`)
      return end()
    }
    reader = res.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || closed) break
        ctl.enqueue(value)
      }
    } catch (e) {
      say(`data: ${JSON.stringify({ error: { message: e?.message ?? String(e), code: 502 } })}\n\n`)
    }
    end()
  }
  const signal = clientSignal ? AbortSignal.any([clientSignal, gone.signal]) : gone.signal
  return { response, signal, follow: (done) => void follow(done) }
}

// ---- the reply ----------------------------------------------------------------

const CALL_OPEN = "\x3ctool_call\x3e"
const CALL_CLOSE = "\x3c/tool_call\x3e"
const FUNC = /\x3cfunction=([^>]+)\x3e([\s\S]*?)\x3c\/function\x3e/
const PARAM = /\x3cparameter=([^>]+)\x3e([\s\S]*?)\x3c\/parameter\x3e/g

// parseCall reads one tool-call block: JSON {name, arguments}, or the XML
// function/parameter form, its values typed as the tool's schema says
// (xmlArgs).
function parseCall(v, tools = []) {
  try {
    const f = JSON.parse(v.trim())
    if (String(f?.name ?? "").trim() && f.arguments && typeof f.arguments === "object" && !Array.isArray(f.arguments))
      return { name: f.name.trim(), args: JSON.stringify(f.arguments) }
  } catch {}
  const m = FUNC.exec(v)
  if (!m || !m[1].trim()) return null
  const name = m[1].trim()
  const props = propsOf(tools, name)
  const args = {}
  // up to the last end tag: an open one past it would be read to the end of
  // the text for nothing, each of them again
  const params = m[2].slice(0, m[2].lastIndexOf("\x3c/parameter\x3e") + 12)
  for (const pm of params.matchAll(PARAM)) {
    const key = pm[1].trim()
    if (!key) continue
    args[key] = valueOf(pm[2].trim(), props[key])
  }
  return { name, args: JSON.stringify(args) }
}

// propsOf is the parameters the request declared for tool name
const propsOf = (tools, name) => (tools.find((t) => (t.function ?? t)?.name === name)?.function ?? {}).parameters?.properties ?? {}

// valueOf is a parameter's value: its text where the tool's schema says
// string, else its JSON (an array a tool takes), else its text (#323: a
// string holding [1, 2] became an array)
function valueOf(v, prop) {
  if (prop?.type === "string") return v
  try {
    return JSON.parse(v.trim())
  } catch {
    return v
  }
}

// Anthropic's and Qwen's call tags, written bare (no <tool_call> around
// them), as Kimi, MiMo and Qwen models may (#323, as trae's since 0.2.19):
// where one starts, an opener still being written, the openers a wrapper
// is followed by, the next call's opener, a parameter's opener, and what
// is left after a call
const XML_AT = /<(?:antml:)?(?:function_calls>|invoke\s+name\s*=|function=)/
const XML_HOLD = /<(?:antml:)?(?:invoke\s[^<>]{0,300}|function=[^<>]{0,300})$/
const XML_STARTS = ["<invoke ", "<antml:invoke ", "<function="]
const XML_MARKS = ["<function_calls>", "<antml:function_calls>", ...XML_STARTS]
const XML_NEXT = /<(?:antml:)?invoke\s+name\s*=|<function=/
const XML_PARAM = /<(?:antml:)?parameter(?:\s+name\s*=\s*"([^"]+)"|=([^\s<>]+))\s*>/g
const XML_CLOSES = ["</function_calls>", "</antml:function_calls>", "</invoke>", "</antml:invoke>", "</function>"]
const XML_LEFT = /^(?:\s+|<\/(?:antml:)?(?:function_calls|invoke|function)>)+/

// xmlArgs reads the parameters of an invoke or function body, typed by
// the tool's schema; closed is whether every one was closed
function xmlArgs(s, props) {
  const opens = [...s.matchAll(XML_PARAM)]
  const args = {}
  let closed = opens.length > 0
  opens.forEach((m, k) => {
    let v = s.slice(m.index + m[0].length, k + 1 < opens.length ? opens[k + 1].index : s.length)
    const c = v.search(/<\/(?:antml:)?parameter>/)
    if (c >= 0) v = v.slice(0, c)
    else closed = false
    args[m[1] ?? m[2]] = valueOf(v.replace(/^\r?\n|\r?\n$/g, ""), props[m[1] ?? m[2]])
  })
  return { args, closed }
}

// XML_PARAM_AT is XML_PARAM for one at a time
const XML_PARAM_AT = new RegExp(XML_PARAM.source)
const XML_PARAM_END = /<\/(?:antml:)?parameter>/

// xmlStop is where a call's parameters end in body: {at, len} of its
// closing tag, or of the next call with len 0, whichever comes first outside
// a parameter's value. A command may hold either one itself, and a call cut
// there ran half of it (plugins#3219). null while neither is there, and
// while the value they stand in may still be closed; once the answer has
// ended, a value left open ends at them.
function xmlStop(body, closeRe, end) {
  const find = (re, from) => {
    const m = body.slice(from).match(re)
    return m && { at: from + m.index, len: m[0].length }
  }
  for (let from = 0; ; ) {
    const close = find(closeRe, from)
    const next = find(XML_NEXT, from)
    const stop = close && (!next || close.at <= next.at) ? close : next && { at: next.at, len: 0 }
    const open = stop && find(XML_PARAM_AT, from)
    if (!open || open.at > stop.at) return stop
    const value = open.at + open.len
    const ends = find(XML_PARAM_END, value)
    const more = find(XML_PARAM_AT, value)
    if (ends && (!more || ends.at < more.at)) from = ends.at + ends.len
    else if (more && more.at < stop.at) from = more.at
    else return more || end ? stop : null
  }
}

// xmlCall reads a bare call in Anthropic's tags (<function_calls> around
// one or more <invoke name="…"><parameter name="k">v</parameter>
// </invoke>) or Qwen's (<function=…><parameter=k>v</parameter>
// </function>), s starting at its first tag: {call, rest}, {wait} while
// it may still become one, {text} when it is no call (a tool the request
// didn't declare, a tag named in prose), {error} for one cut short. Only
// a declared tool's call counts: these tags are common in prose.
function xmlCall(s, end, tools) {
  const w = s.match(/^<(?:antml:)?function_calls>/)
  if (w) {
    const rest = s.slice(w[0].length).replace(/^\s+/, "")
    if (!end && (!rest || XML_STARTS.some((k) => k.startsWith(rest)))) return { wait: true }
    s = rest
  }
  let m = s.match(/^<(?:antml:)?invoke\s+name\s*=\s*"([^"<>]+)"\s*>/)
  let closeRe = /<\/(?:antml:)?invoke\s*>/
  if (!m) {
    m = s.match(/^<function=([^\s<>]+?)\s*>/)
    closeRe = /<\/function\s*>/
  }
  if (!m) {
    if (!end && (XML_STARTS.some((k) => k.startsWith(s)) || /^<(?:antml:)?(?:invoke\s|function=)[^<>]{0,300}$/.test(s))) return { wait: true }
    return { text: true }
  }
  const name = m[1].trim()
  if (!tools.some((t) => (t.function ?? t)?.name === name)) return { text: true }
  const body = s.slice(m[0].length)
  const stop = xmlStop(body, closeRe, end)
  if (!stop && !end) return { wait: true }
  const region = body.slice(0, stop?.at)
  const p = xmlArgs(region, propsOf(tools, name))
  if (!stop?.len && !p.closed) {
    // no parameter and no close: a tag named in passing; a parameter
    // left open: the call cut short
    if (!/<(?:antml:)?parameter\b/.test(region)) return { text: true }
    return { error: CUT_SHORT }
  }
  return { call: { name, args: JSON.stringify(p.args) }, rest: stop ? body.slice(stop.at + stop.len) : "" }
}

// quoted says text ends inside a code fence or an inline code span: a
// <tool_call> there is prose about one, not a call
function quoted(text) {
  if ((text.match(/```/g)?.length ?? 0) % 2) return true
  const line = text.slice(text.lastIndexOf("\n") + 1).replace(/```/g, "")
  return (line.match(/`/g)?.length ?? 0) % 2 === 1
}

// callish says a block was on its way to being a call: its JSON began, or
// the XML function form
const callish = (v) => v.trimStart().startsWith("{") || v.includes("\x3cfunction=")

// plugins#1113: a reply that is one JSON object holding OpenAI's own
// tool_calls array, written as text ({"tool_calls":[{"name", "arguments"}]}),
// is those calls. It is told apart from text by where it starts: a line of
// its own whose object opens with the "tool_calls" key, outside code.
const JSON_KEY = '{"tool_calls"'
const JSON_AT_ALL = /(^|\n)[ \t]*\{\s*"tool_calls"\s*:/g

// jsonHold is how much of comb's end may still become JSON_KEY on a line
// of its own (start says comb starts a line), so it is held for more
function jsonHold(comb, start) {
  const n = comb.lastIndexOf("\n")
  if (n < 0 && !start) return 0
  const line = comb.slice(n + 1)
  const s = line.replace(/\s+/g, "")
  if (!JSON_KEY.startsWith(s)) return 0
  return line.length
}

// jsonEnd is where the JSON object at the start of v ends, -1 while it is
// not whole yet
function jsonEnd(v) {
  let depth = 0
  let str = false
  for (let k = 0; k < v.length; k++) {
    const c = v[k]
    if (str) {
      if (c === "\\") k++
      else if (c === '"') str = false
    } else if (c === '"') str = true
    else if (c === "{" || c === "[") depth++
    else if (c === "}" || c === "]") {
      if (--depth === 0) return k + 1
    }
  }
  return -1
}

// jsonCalls reads a whole {"tool_calls": [...]} object: its calls, null
// when it holds none (it stays text), or false when one can't be read
function jsonCalls(v) {
  let f
  try {
    f = JSON.parse(v)
  } catch {
    return false
  }
  const list = f?.tool_calls
  if (!Array.isArray(list) || !list.length) return null
  const calls = []
  for (const e of list) {
    const fn = e?.function ?? e
    let args = fn?.arguments
    if (typeof args === "string") {
      try {
        args = JSON.parse(args)
      } catch {
        return false
      }
    }
    if (!String(fn?.name ?? "").trim() || !args || typeof args !== "object" || Array.isArray(args)) return false
    calls.push({ name: fn.name.trim(), args: JSON.stringify(args) })
  }
  return calls
}

const CUT_SHORT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
const UNREADABLE = "the model's tool call, written as text, can't be read; it is not sent on as the answer"

// Splitter holds text until a whole tool-call block has come, then gives
// it as a call. A block on its way to being a call that can't be read, or
// that the stream ended inside, is an error, never the answer (plugins#132,
// as trae's since plugins#38): the turn fails so it can be tried again. A
// block whose JSON is whole when the stream ends without its close is still
// the call; one that is no call at all, or one in code, stays text. A bare
// call in Anthropic's or Qwen's tags (xmlCall) is a call too, for a tool
// the request declared (tools).
class Splitter {
  textBuf = ""
  callBuf = ""
  inCall = false
  sawTool = false
  after = false // a bare call just ended: the closes and blanks after it are dropped
  sent = "" // the text given out so far, to tell a block in code from a call
  jsonBuf = null // a {"tool_calls": ...} object being read (plugins#1113)
  constructor(tools = []) {
    this.tools = tools.filter((t) => (t?.function ?? t)?.name)
  }
  text(out, t) {
    this.sent += t
    out.push({ text: t })
  }
  // bare reads text that may hold a bare call, comb starting at its tag x:
  // the input left to read, null when comb is held for more, or false
  // when the turn ended in an error
  bare(out, comb, x, end) {
    const head = comb.slice(0, x)
    const at = comb.slice(x)
    const opener = at.match(/^<[^<>]*>?/)[0]
    if (quoted(this.sent + head)) {
      this.text(out, head + opener)
      return at.slice(opener.length)
    }
    const b = xmlCall(at, end, this.tools)
    if (b.wait) {
      if (head) this.text(out, head)
      this.textBuf = at
      return null
    }
    if (b.text) {
      this.text(out, head + opener)
      return at.slice(opener.length)
    }
    if (head) this.text(out, head)
    if (b.error) {
      out.push({ error: b.error })
      return false
    }
    this.sawTool = true
    out.push({ call: b.call })
    this.after = true
    return b.rest
  }
  // left drops what is left after a bare call; null while it may still be
  // one of its closes
  left(comb, end) {
    const rest = comb.replace(XML_LEFT, "")
    if (!end && (!rest || XML_CLOSES.some((c) => c.length > rest.length && c.startsWith(rest)))) return null
    this.after = false
    return rest
  }
  // json reads the {"tool_calls": ...} object held in jsonBuf: the input
  // left after it, null while it is not whole, or false when the turn
  // ended in an error
  json(out, end) {
    const v = this.jsonBuf
    const e = jsonEnd(v)
    if (e < 0) {
      if (!end) return null
      this.jsonBuf = null
      out.push({ error: CUT_SHORT })
      return false
    }
    this.jsonBuf = null
    const calls = jsonCalls(v.slice(0, e))
    if (calls === false) {
      out.push({ error: UNREADABLE })
      return false
    }
    if (!calls) {
      this.text(out, v.slice(0, e))
      return v.slice(e)
    }
    this.sawTool = true
    for (const c of calls) out.push({ call: c })
    return v.slice(e).replace(/^\s+/, "")
  }
  feed(input) {
    const out = []
    while (input) {
      if (this.jsonBuf !== null) {
        this.jsonBuf += input
        const next = this.json(out, false)
        if (next === false) return out
        if (next === null) break
        input = next
        continue
      }
      if (!this.inCall) {
        let comb = this.textBuf + input
        this.textBuf = ""
        if (this.after) {
          const rest = this.left(comb, false)
          if (rest === null) {
            this.textBuf = comb
            break
          }
          comb = rest
          if (!comb) break
        }
        const i = comb.indexOf(CALL_OPEN)
        const x = this.tools.length ? comb.search(XML_AT) : -1
        const start = !this.sent || this.sent.endsWith("\n")
        let k = -1
        for (const jm of comb.matchAll(JSON_AT_ALL)) {
          const at = jm.index + jm[1].length
          if ((jm[1] || start) && !quoted(this.sent + comb.slice(0, at))) {
            k = at
            break
          }
        }
        if (k >= 0 && (i < 0 || k < i) && (x < 0 || k < x)) {
          if (k > 0) this.text(out, comb.slice(0, k))
          this.jsonBuf = comb.slice(k).replace(/^[ \t]+/, "")
          input = ""
          const next = this.json(out, false)
          if (next === false) return out
          if (next === null) break
          input = next
          continue
        }
        if (x >= 0 && (i < 0 || x < i)) {
          const next = this.bare(out, comb, x, false)
          if (next === false) return out
          if (next === null) break
          input = next
          continue
        }
        if (i < 0) {
          let keep = 0
          for (const mark of this.tools.length ? [CALL_OPEN, ...XML_MARKS] : [CALL_OPEN])
            for (let n = Math.min(mark.length - 1, comb.length); n > keep; n--)
              if (comb.endsWith(mark.slice(0, n))) {
                keep = n
                break
              }
          const h = this.tools.length ? comb.search(XML_HOLD) : -1
          if (h >= 0) keep = Math.max(keep, comb.length - h)
          keep = Math.max(keep, jsonHold(comb, !this.sent || this.sent.endsWith("\n")))
          if (keep < comb.length) this.text(out, comb.slice(0, comb.length - keep))
          this.textBuf = comb.slice(comb.length - keep)
          break
        }
        if (i > 0) this.text(out, comb.slice(0, i))
        input = comb.slice(i + CALL_OPEN.length)
        this.inCall = true
        continue
      }
      const comb = this.callBuf + input
      this.callBuf = ""
      const j = comb.indexOf(CALL_CLOSE)
      if (j < 0) {
        this.callBuf = comb
        break
      }
      const body = comb.slice(0, j)
      const c = parseCall(body, this.tools)
      if (c) {
        this.sawTool = true
        out.push({ call: c })
      } else if (callish(body) && !quoted(this.sent)) {
        this.inCall = false
        out.push({ error: UNREADABLE })
        return out
      } else this.text(out, CALL_OPEN + body + CALL_CLOSE)
      input = comb.slice(j + CALL_CLOSE.length)
      this.inCall = false
    }
    return out
  }
  flush() {
    if (this.jsonBuf !== null) {
      const out = []
      const next = this.json(out, true)
      if (next) this.text(out, next)
      return out
    }
    if (this.inCall) {
      const body = this.callBuf
      this.inCall = false
      this.callBuf = ""
      if (callish(body) && !quoted(this.sent)) {
        const c = parseCall(body, this.tools)
        if (!c) return [{ error: CUT_SHORT }]
        this.sawTool = true
        return [{ call: c }]
      }
      const t = CALL_OPEN + body
      this.sent += t
      return [{ text: t }]
    }
    if (this.textBuf) {
      let t = this.textBuf
      this.textBuf = ""
      if (this.after) t = this.left(t, true)
      // what was held for a bare call, read to its end: calls, then the
      // text left, or the error of one cut short
      const out = []
      while (t) {
        const x = this.tools.length ? t.search(XML_AT) : -1
        if (x < 0) {
          this.text(out, t)
          break
        }
        const next = this.bare(out, t, x, true)
        if (next === false) break
        t = this.after ? this.left(next, true) : next
      }
      return out
    }
    return []
  }
}

async function* sseLines(body) {
  const dec = new TextDecoder()
  let buf = ""
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true })
    let n
    while ((n = buf.indexOf("\n")) >= 0) {
      yield buf.slice(0, n).trim()
      buf = buf.slice(n + 1)
    }
  }
  if (buf.trim()) yield buf.trim()
}

// events turns Qoder's SSE into chat completion pieces: each data line's
// envelope has a "body" that is an OpenAI chunk, whose content may hold
// tool calls to lift out.
async function* events(body, tools = []) {
  const a = new Splitter(tools)
  let index = -1 // the tool call being given
  const native = new Map() // upstream index -> call and its output index
  const begun = [] // every native call, one an index has moved past too
  // one piece of the split text as an event: a call, text, or a call that
  // can't be read, which ends the turn as a 502
  const piece = (f) =>
    f.call ? { tool: { index: ++index, id: "call_" + hexID(), name: f.call.name, args: f.call.args } } : f.error ? { error: { status: 502, message: f.error } } : { text: f.text }
  let usage
  let fr = ""
  // said: something of the answer has been given (text, reasoning or a
  // call), which a client may already show
  let said = false
  for await (const line of sseLines(body)) {
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    let env
    try {
      env = JSON.parse(payload)
    } catch {
      continue
    }
    const inner = typeof env?.body === "string" ? env.body : ""
    if (env?.statusCodeValue != null && env.statusCodeValue !== 200) {
      yield { error: failure(Number(env.statusCodeValue), inner || payload) }
      return
    }
    if (inner.trim() === "[DONE]") break
    let chunk
    try {
      chunk = JSON.parse(inner.trim())
    } catch {
      continue
    }
    // a refusal said inside an OK frame (a Lingma 1.0 domain's "Model not
    // exist" or 105): the turn's failure, not a chunk to read past into an
    // empty answer
    if (!Array.isArray(chunk?.choices) && (chunk?.error || (chunk?.code != null && chunk?.message))) {
      yield { error: failure(502, inner) }
      return
    }
    const delta = chunk?.choices?.[0]?.delta ?? {}
    if (delta.reasoning_content) {
      said = true
      yield { reasoning: delta.reasoning_content }
    }
    if (typeof delta.content === "string")
      for (const f of a.feed(delta.content)) {
        if (!f.call && !f.error && !f.text) continue
        const e = piece(f)
        yield e
        if (e.error) return
        said = true
      }
    // tool calls served the OpenAI way keep Qoder's id: a result answers it
    for (const tc of delta.tool_calls ?? []) {
      const i = Number(tc.index ?? 0)
      const name = typeof tc.function?.name === "string" ? tc.function.name.trim() : ""
      const args = tc.function?.arguments ?? ""
      if (!tc.id && !name && !args) continue
      let call = native.get(i)
      // A new id at an index already in use is a new call: Qoder Ultimate
      // has sent two calls at index 0, and the second's arguments ran
      // into the first's as {"a"}{"b"} (plugins#930). No id, or the same
      // one, is the open call going on.
      if (!call || (tc.id && call.id && tc.id !== call.id)) {
        call = { id: "", args: "" }
        native.set(i, call)
        begun.push(call)
      }
      if (tc.id) call.id = tc.id
      if (call.index === undefined) {
        // An id or arguments can arrive before the name. Never emit an
        // unnamed tool: clients persist it and other providers reject it.
        call.args += args
        if (!name) continue
        for (const f of a.flush()) {
          const e = piece(f)
          yield e
          if (e.error) return
        }
        a.sawTool = said = true
        call.index = ++index
        yield { tool: { index: call.index, id: call.id || "call_" + hexID(), name, args: call.args } }
      } else if (args) yield { args: { index: call.index, text: args } }
    }
    fr = chunk?.choices?.[0]?.finish_reason || fr
    // the usage comes in a chunk of its own after the finish, with no
    // choices, as the built-in read it (qoder.go): every request was
    // counted as 0 tokens when the finish ended the reading
    const u = chunk?.usage
    if (u) {
      // the credits Qoder charged the request (creditOf): a usage that
      // doesn't say them keeps what an earlier one said, as Qoder's
      // client keeps them
      const credit = creditOf(u.credits) ?? usage?.credit
      usage = {
        prompt_tokens: u.prompt_tokens ?? 0,
        completion_tokens: u.completion_tokens ?? 0,
        total_tokens: (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0),
        ...(u.prompt_tokens_details?.cached_tokens ? { prompt_tokens_details: { cached_tokens: u.prompt_tokens_details.cached_tokens } } : {}),
        ...(u.completion_tokens_details?.reasoning_tokens ? { completion_tokens_details: { reasoning_tokens: u.completion_tokens_details.reasoning_tokens } } : {}),
        ...(credit !== undefined ? { credit } : {}),
      }
    }
  }
  for (const f of a.flush()) {
    const e = piece(f)
    yield e
    if (e.error) return
    said = true
  }
  // A native call the model began and never named is never given: a
  // client keeps an unnamed tool in its history and other providers
  // refuse it. Its arguments, held while it waited for the name, go
  // nowhere, not into the text either. With nothing said before it, the
  // reply is no answer: a 502 (nameless) that ask sends once more, then
  // the gateway's to retry or fail over. After an answer began, the call
  // is dropped and the answer ends as it would have without it, so the
  // text, reasoning and named calls already given are kept: qoder-cn's
  // qfmodel did this now and then, and the whole turn failed with an
  // error the client didn't retry (plugins#579).
  const nameless = begun.filter((call) => call.index === undefined).length
  if (nameless && !said) {
    yield { error: { status: 502, message: NAMELESS, nameless: true } }
    return
  }
  if (nameless) console.warn(`qoder: dropped ${nameless} native tool call${nameless > 1 ? "s" : ""} the model never named (plugins#579)`)
  yield { stop: a.sawTool ? "tool_calls" : fr === "length" ? "length" : "stop", usage }
}

// creditOf is the credits a Qoder usage says the request was charged, as
// magpie's usage.credit takes them (the figure its Usage page shows on the
// request's row beside the estimate, WorkBuddy's since yetone/magpie#2512):
// Qoder's and Qoder CN's usage chunk has `credits` (what was charged),
// `original_credits` (before a discount) and `billable`, and Qoder's own
// client (qoder-worker-runtime 1.1.64 global, 1.1.59 cn: its usage reader
// and the billing summary that sums `credits`) counts `credits` as what
// the request cost. A finite number of 0 or more, else undefined: a 0 is a
// request Qoder charged nothing, never a usage that said none.
function creditOf(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
}

// NAMELESS is the error of a reply whose only answer was a native tool
// call the model never named.
const NAMELESS = "the model's native tool call has no name; it is not sent on as a tool"

// answer turns Qoder's reply into the chat completion OpenAI's API gives.
// A failure before the answer keeps its status; one after it ends the
// stream with an error.
// opened is a chat reply's events and the first of them, read before
// anything is answered: a refusal in the stream (Qoder's queue among them)
// comes first.
async function opened(res, tools, onReader) {
  const reader = res.body.getReader()
  onReader?.(reader)
  const body = async function* () {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        return
      }
      yield value
    }
  }()
  const it = events(body, tools)
  try {
    const first = await it.next()
    return { it, first }
  } finally {
    onReader?.(undefined)
  }
}

async function answer({ it, first }, chat, servedName = chat.model) {
  const id = "chatcmpl-" + hexID()
  const created = Math.floor(Date.now() / 1000)
  if (first.value?.error) return errorResponse(first.value.error)
  if (first.done) return errorResponse({ status: 502, message: "Qoder ended without an answer" })
  if (chat[FORMAT]) {
    it = formatAnswer(it, first)
    first = await it.next()
    if (first.value?.error) return errorResponse(first.value.error)
    if (first.done) return errorResponse({ status: 502, message: "Qoder ended without an answer" })
  }

  if (!chat.stream) {
    const msg = { role: "assistant", content: "" }
    let reasoning = ""
    const calls = []
    let stop = "stop"
    let usage
    for (let r = first; !r.done; r = await it.next()) {
      const e = r.value
      if (e.error) return errorResponse(e.error)
      if (e.text) msg.content += e.text
      if (e.reasoning) reasoning += e.reasoning
      if (e.tool) calls.push({ id: e.tool.id, type: "function", function: { name: e.tool.name, arguments: e.tool.args } })
      if (e.args) calls[e.args.index].function.arguments += e.args.text
      if (e.stop) [stop, usage] = [e.stop, e.usage]
    }
    if (reasoning) msg.reasoning_content = reasoning
    if (calls.length) msg.tool_calls = calls
    return Response.json({ id, object: "chat.completion", created, model: servedName, choices: [{ index: 0, message: msg, finish_reason: stop }], ...(usage ? { usage } : {}) })
  }

  const enc = new TextEncoder()
  const chunk = (delta, finish_reason = null, extra = {}) =>
    enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: servedName, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`)
  let pending = first
  let began = false
  const stream = new ReadableStream({
    async pull(ctl) {
      const r = pending ?? (await it.next())
      pending = null
      if (!began) {
        began = true
        ctl.enqueue(chunk({ role: "assistant", content: "" }))
      }
      if (r.done) {
        ctl.enqueue(enc.encode("data: [DONE]\n\n"))
        return ctl.close()
      }
      const e = r.value
      if (e.text) ctl.enqueue(chunk({ content: e.text }))
      else if (e.reasoning) ctl.enqueue(chunk({ reasoning_content: e.reasoning }))
      else if (e.tool) ctl.enqueue(chunk({ tool_calls: [{ index: e.tool.index, id: e.tool.id, type: "function", function: { name: e.tool.name, arguments: e.tool.args } }] }))
      else if (e.args) ctl.enqueue(chunk({ tool_calls: [{ index: e.args.index, function: { arguments: e.args.text } }] }))
      else if (e.stop) ctl.enqueue(chunk({}, e.stop, e.usage ? { usage: e.usage } : {}))
      else if (e.error) {
        // a content refusal says its type here too; magpie replays nothing
        // once the answer has begun
        const { message, status, type, code = status } = e.error
        ctl.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message, ...(type ? { type } : {}), code } })}\n\n`))
        ctl.close()
      }
    },
    cancel() {
      it.return?.()
    },
  })
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
}

// ---- the plugin ---------------------------------------------------------------

async function bodyText(input, init) {
  const b = init.body ?? (input instanceof Request ? await input.clone().text() : undefined)
  return typeof b === "string" ? b : new TextDecoder().decode(b)
}

// signed is res saying what it means for the sign-in, as the built-in's
// answer did: a renewed job token cleared the mark whatever came of the
// request; without one, a success left the mark as it was.
function signed(res, renewed) {
  const said = renewed ? "renewed" : res.ok ? "kept" : null
  if (!said) return res
  const headers = new Headers(res.headers)
  headers.set("X-Magpie-Sign-In", said)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

// ---- the card's name ----------------------------------------------------------
//
// The card's name is not `accountId` (a uuid is not a name, and accountId is
// the identity magpie keys settings by). Both phone
// sign-ins here carry the phone somewhere in their user info: Qoder CN answers
// `security_mobile` (measured `13800138000`), QwenWork's phone accounts answer
// only the last four digits as `name` plus a synthetic
// `phone_<uuid>@phone.local` email (measured).
const PHONE_EMAIL = /^phone_[0-9a-f-]+@phone\.local$/i

/** A phone number as the cards show it: `0086-…`/`+86 …`/bare → `138****8000`. */
function maskPhone(raw) {
  let digits = String(raw ?? "").replace(/\D/g, "")
  if (digits.startsWith("0086") && digits.length - 4 >= 7) digits = digits.slice(4)
  else if (digits.startsWith("86") && digits.length - 2 >= 7) digits = digits.slice(2)
  // a phone is 11 digits; a shorter run is not a number to mask
  if (digits.length < 11) return ""
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`
}

/**
 * What a renewal puts on the record for the card: `phoneLabel` (the phone the
 * account signs in with, `138****8000` / `****8000`) and `cardName` (a real
 * email first, then the phone) — both with the VPC suffix. It renames nothing:
 * `accountId` is the identity and never changes.
 *
 * The same read supplies the organization for qoder.com's catalog, including
 * for sign-ins saved before it was kept. Only renewals need this read.
 */
async function refreshedNames(site, cred) {
  const key = String(cred.access ?? "")
  if (!key) return {}
  try {
    const ui = await openapi(site, site.userInfoPath ?? "/api/v1/userinfo", { token: key })
    if (ui.status < 200 || ui.status >= 300) return {}
    const user = site.normalizeUser ? site.normalizeUser(ui.json) : ui.json
    const uid = user?.id ?? user?.user_id ?? user?.uid
    if (site.enterpriseModels && uid != null && String(uid) !== String(cred.uid)) return {}
    const organization = site.enterpriseModels && uid != null ? orgOf(user) : undefined
    const label = phoneLabelOf(user, user?.email, user?.name)
    const suffix = (v) => (v ? (site.vpc ? `${v} (${site.vpc})` : v) : "")
    // built as the sign-in builds it: a real email first, then the phone,
    // then the Teams organization
    return { phoneLabel: suffix(label), cardName: cardNameOf(site, user, user?.email, user?.name), organization }
  } catch {
    return {}
  }
}

/** The account's own email, when it is a real one (a synthetic phone email is not). */
function realEmailOf(email) {
  const e = String(email ?? "").trim()
  if (!e || PHONE_EMAIL.test(e)) return ""
  return e
}

/** The phone-derived part of a card's name, or "" when the account has none. */
function phoneLabelOf(user, email, name) {
  const phone = maskPhone(user?.security_mobile ?? user?.phoneNumber ?? user?.phone ?? user?.mobile)
  if (phone) return phone
  // a synthetic phone email is never shown: its four digits are, or nothing
  if (PHONE_EMAIL.test(String(email ?? ""))) {
    const tail = String(name ?? "").trim()
    if (/^\d{4}$/.test(tail)) return `****${tail}`
  }
  return ""
}

/**
 * The organization a Qoder account belongs to, as the CLI reads it from
 * user info: organization_id / organization_name, or a nested
 * `organization` object. A personal account names none.
 */
function orgOf(user) {
  const u = user && typeof user === "object" ? user : {}
  const org = u.organization && typeof u.organization === "object" ? u.organization : {}
  const id = String(u.organization_id ?? u.organizationId ?? u.orgId ?? org.id ?? org.org_id ?? org.orgId ?? "").trim()
  const name = String(u.organization_name ?? u.organizationName ?? org.name ?? org.org_name ?? org.orgName ?? "").trim()
  return id || name ? { ...(id ? { orgId: id } : {}), ...(name ? { orgName: name } : {}) } : {}
}

/**
 * qoder.com keeps the organization for its catalog. Only the separate CN
 * Teams site suffixes the accountId and card with the organization's label.
 */
function teamOf(site, user) {
  if (site.enterpriseModels) return orgOf(user)
  if (!site.orgLabel) return {}
  const org = orgOf(user)
  return org.orgId || org.orgName ? { ...org, orgLabel: org.orgName || org.orgId } : {}
}

/** The card's name as every path builds it: a real email first, then the
 *  phone, the VPC instance's suffix, then the Teams organization's. */
function cardNameOf(site, user, email, name) {
  const shown = realEmailOf(email) || phoneLabelOf(user, email, name)
  // nothing to show is no name at all, as before: a bare " (acme)" or
  // " · Acme" would replace the card's own fallback
  if (!shown) return ""
  const vpc = site.vpc ? ` (${site.vpc})` : ""
  const org = teamOf(site, user).orgLabel
  return `${shown}${vpc}${org ? ` · ${org}` : ""}`
}

// changed is the fields of b that differ from a's: what auth.refresh gives.
function changed(a, b) {
  const out = {}
  for (const k of ["access", "refresh", "expires", "deviceToken", "deviceRefresh", "orgId", "orgName"]) if (b[k] !== a[k]) out[k] = b[k]
  return out
}

// ---- usage --------------------------------------------------------------------
//
// The account pages take the device token, rotated once when refused.
// A PAT sign-in uses the job token from the exchange instead.

class UsageStatus extends Error {
  constructor(status) {
    super(`qoder usage: upstream HTTP ${status}`)
    this.status = status
  }
}

async function usageJSON(site, path, token, timeout = 20_000) {
  if (!String(token ?? "").trim()) throw new Error("qoder usage: missing device token")
  let res
  try {
    res = await fetch(site.openapi + path, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, "Cosy-ClientType": "10", "User-Agent": "Qoder" },
      signal: AbortSignal.timeout(timeout),
    })
  } catch (e) {
    throw new Error(`qoder usage: request failed: ${e?.message ?? e}`)
  }
  if (res.status !== 200) throw new UsageStatus(res.status)
  try {
    return JSON.parse(await res.text())
  } catch (e) {
    throw new Error(`qoder usage: decode response: ${e?.message ?? e}`)
  }
}

// fetchUsage is the usage envelope, {displayMode, qoderUsage}; a site with
// its own usage path (QwenWork's account-context) is read by
// the usage hook's site.usagePath branch instead (parseAccountContext).
async function fetchUsage(site, token) {
  const env = await usageJSON(site, "/sash/api/v2/me/usage", token)
  if (env?.displayMode !== "qoder" && env?.displayMode !== "enterprise") throw new Error("qoder usage: unknown display mode")
  if (env.displayMode === "qoder" && (env.qoderUsage === undefined || env.qoderUsage === null)) throw new Error("qoder usage: missing quota data")
  return env
}

// fetchPlan is the account's plan as Qoder's desktop reads it
// (account.getUserPlan, GET /api/v2/user/plan): user_type names the plan,
// personal_standard the free one. The usage envelope's userType is not the
// plan: qoder.com's says personal_standard for a paid personal_lite
// account (2027-01-02), so the plan is read from here and usage kept only
// as a fallback when this page can't be read.
async function fetchPlan(site, token, timeout) {
  const plan = await usageJSON(site, "/api/v2/user/plan", token, timeout)
  return plan && typeof plan === "object" ? plan : {}
}

// planType is the plan a plan reply names: user_type (or userType), "" when
// it names none.
function planType(plan) {
  const t = plan?.user_type !== undefined ? plan.user_type : plan?.userType
  return typeof t === "string" ? t.trim() : ""
}

// The Enterprise envelope links to a page. Read the numbers from Qoder's
// quota API with the token that read the envelope. If that fails or the
// reply belongs to another account, the plan alone is still good.
async function fetchEnterpriseQuota(site, cred, token) {
  if (!site.enterpriseQuotaPath || site.vpc) return
  try {
    const quota = await usageJSON(site, site.enterpriseQuotaPath, token, 5_000)
    const uid = quota?.userId ?? quota?.user_id
    if (uid != null && String(uid) !== String(cred.uid)) return
    const { orgId } = orgOf(quota)
    if (orgId && cred.orgId && orgId !== cred.orgId) return
    return quota
  } catch {}
}

// CAMPAIGNS is where Qoder lists the account's campaigns — the daily
// credits among them (actionType CLAIM_BENEFIT) — and claims one
// (POST …/{id}/claim), as Qoder's client does, on the device token.
const CAMPAIGNS = "/sash/api/v1/me/campaigns"
const CAMPAIGN_MACHINE_TTL = 60 * 60 * 1000 // Qoder's desktop client renews its native identity hourly

// campaignRuntime uses Qoder's own native device identity helper, installed
// by its desktop client or cached by its CLI. A made-up token (including the
// chat envelope's machine id and type 5) doesn't reveal international claims.
//
// Where each one keeps it (Qoder desktop 0.4.3's packages, qodercli 1.1.66):
//   - desktop: <install>/resources/umid/runtime-info(.exe): Qoder.app on
//     macOS, %LOCALAPPDATA%\Programs\Qoder (the user installer) or
//     %ProgramFiles%\Qoder (a machine-wide install) on Windows,
//     /opt/Qoder (the .deb and the .rpm) on Linux;
//   - CLI: <config>/.bin, where <config> is QODER_CONFIG_DIR, else
//     QODER_CLI_HOME (or the home folder) joined with QODER_CONFIG_DIR_NAME
//     (or .qoder): a file runtime-info-<platform>-<arch>-<hash> on macOS and
//     Linux, a folder umid-win32-<arch>-<hash> holding runtime-info.exe on
//     Windows.
//
// Qoder CN keeps its own (Qoder CN desktop 0.4.9's packages, qoderclicn
// 1.1.77): Qoder CN.app on macOS (its installer's expectedBundleName),
// /opt/Qoder-CN on Linux (the .deb), Qoder CN on Windows (the user
// installer's "Uninstall Qoder CN.exe", electron-builder's
// Programs\<productName>); its CLI's config is QODERCN_CONFIG_DIR, else
// QODERCN_CLI_HOME (or home) joined with QODERCN_CONFIG_DIR_NAME (or
// .qoder-cn). Both ask the helper for environment 0, the international
// ones for 3 (the desktop's `regionCode === "global" ? 3 : 0`, the CLI's
// UMID environment ONLINE = 0, US_ONLINE = 3).
//
// required: international Qoder lists the daily credits only on a request
// carrying the identity. Qoder CN's desktop sends it when it can read it
// and goes on without it when it can't, and a Qoder CN account was offered
// and claimed the credits without one (0.2.21), so there it is sent when
// Qoder CN is installed and left out when it isn't.
const RUNTIMES = {
  qoder: { name: "Qoder", environment: "3", override: "QODER_RUNTIME_INFO", app: "Qoder", linux: "Qoder", cli: "QODER_", dir: ".qoder", required: true },
  "qoder-cn": { name: "Qoder CN", environment: "0", override: "QODERCN_RUNTIME_INFO", app: "Qoder CN", linux: "Qoder-CN", cli: "QODERCN_", dir: ".qoder-cn", required: false },
  // Teams households run Qoder CN's own desktop and CLI, so the identity is
  // read from the same installs and the same cache (the check-in is Qoder
  // CN's too)
  "qoder-team": { name: "Qoder CN", environment: "0", override: "QODERCN_RUNTIME_INFO", app: "Qoder CN", linux: "Qoder-CN", cli: "QODERCN_", dir: ".qoder-cn", required: false },
}

async function campaignRuntime({ home = homedir(), platform = process.platform, arch = process.arch, env = process.env, opt = "/opt", runtime = RUNTIMES.qoder } = {}) {
  if (env[runtime.override]) return resolve(env[runtime.override])
  const name = platform === "win32" ? "runtime-info.exe" : "runtime-info"
  const isFile = async (path) => (await stat(path).catch(() => null))?.isFile() ?? false
  const paths = []
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local")
    paths.push(join(local, "Programs", runtime.app, "resources", "umid", name))
    // the machine-wide installer, as VS Code's system setup places it
    for (const dir of [env.ProgramFiles || env.PROGRAMFILES, env.ProgramW6432]) if (dir) paths.push(join(dir, runtime.app, "resources", "umid", name))
  } else if (platform === "darwin") {
    for (const dir of ["/Applications", join(home, "Applications")]) paths.push(join(dir, runtime.app + ".app", "Contents", "Resources", "umid", name))
  } else if (platform === "linux") {
    paths.push(join(opt, runtime.linux, "resources", "umid", name))
  }
  for (const path of paths) if (await isFile(path)) return path
  const cli = (key) => env[runtime.cli + key]
  const config = cli("CONFIG_DIR") || join(cli("CLI_HOME") || env.GEMINI_CLI_HOME || home, cli("CONFIG_DIR_NAME") || runtime.dir)
  const cache = join(config, ".bin")
  const entries = await readdir(cache, { withFileTypes: true }).catch(() => [])
  const found = []
  // qodercli 1.1.66 cached it on Windows as a folder umid-win32-<arch>-<hash>
  // holding runtime-info.exe and sgsdk.dll; qodercli 1.21.2 caches the file
  // itself, runtime-info-win32-<arch>-<hash>.exe, beside sgsdk.dll in .bin,
  // as elsewhere (plugins#879). Either is taken, the newest first.
  for (const d of entries) {
    let path
    if (platform === "win32" && d.isDirectory()) {
      if (d.name.startsWith(`umid-win32-${arch}-`)) path = join(cache, d.name, name)
    } else if (platform === "win32") {
      if (d.isFile() && d.name.startsWith(`runtime-info-win32-${arch}-`) && d.name.toLowerCase().endsWith(".exe")) path = join(cache, d.name)
    } else if (d.isFile() && d.name.startsWith(`runtime-info-${platform}-${arch}-`) && !d.name.endsWith(".tmp")) {
      path = join(cache, d.name)
    }
    if (path && (await isFile(path))) found.push({ path, time: (await stat(path)).mtimeMs })
  }
  if (found.length) return found.sort((a, b) => b.time - a.time)[0].path
  throw new RuntimeMissing(runtime)
}

// RuntimeMissing: no Qoder desktop or CLI on this machine to read the
// device identity from. Qoder offers the daily credits only on a request
// carrying it (without it the list answers 200 with no CLAIM_BENEFIT), and
// the identity is the output of Qoder's own signed helper, which the plugin
// never makes up. Asking again won't change that until the user installs
// Qoder, so the check-in says what to do once instead of "tries again later".
class RuntimeMissing extends Error {
  constructor(runtime = RUNTIMES.qoder) {
    const { name, override } = runtime
    super(
      `${name} check-in: device identity runtime not found. ${name} gives the daily credits only to a device its own app identifies, and this machine has neither ${name} desktop nor ${name} CLI to read that identity from. Install ${name} desktop (or install ${name} CLI and sign in to it once), or set ${override} to its runtime-info executable; magpie checks in again the next day`,
    )
  }
}

// noCampaign is why a check-in asked with this machine's own device
// identity found nothing to claim: all the list says is that it offered
// that identity no daily credits, not why.
const noCampaign = (name) =>
  `${name} check-in: ${name} offered this device's identity, read from this machine's own ${name} runtime-info, no daily credits campaign right now. ${name} decides per device whether to offer it; if ${name} desktop shows today's credits, claim them there`

// FREE_PLAN is the plan Qoder's and Qoder CN's usage name a free (体验版)
// personal account by. From 2026-11-19 10:00 (Beijing) neither site gives
// such an account the daily credits (plugins#1926), so a check-in that
// finds none for one says that, not that the device is the reason.
const FREE_PLAN = "personal_standard"

// freePlan: env, a usage envelope, says the account is on the free plan.
// Anything else, an envelope that can't be read included, is no word that
// it is.
function freePlan(env) {
  const u = env?.qoderUsage
  if (env?.displayMode !== "qoder" || !u || typeof u !== "object" || Array.isArray(u)) return false
  return (u.userType !== undefined ? u.userType : u.user_type) === FREE_PLAN
}

// freeNoCredits is why a free account gets no daily credits, with the
// site's own page saying so (site.freeCredits: who still gets them, and
// where).
const freeNoCredits = (site) =>
  `${site.name} check-in: this account is on ${site.name}'s free plan, and since 2026-11-19 ${site.name} gives the daily credits only to ${site.freeCredits.who}, not to free accounts (${site.freeCredits.page}); installing ${site.name} won't change that`

// The cmd.exe escaping is adapted from node-cross-spawn (MIT), as
// packages/agy-cli/platform.mjs does it: cmd.exe's metacharacters escaped
// with ^ in the command line it runs.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g

// cmdArgument quotes an argument for a program cmd.exe runs: the C
// runtime's rules (backslashes before a quote doubled, the quote escaped),
// then each cmd metacharacter escaped.
function cmdArgument(value) {
  let argument = String(value)
  if (/[\0\r\n]/.test(argument)) throw new Error("a Windows command argument contains a line break or NUL")
  argument = argument.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  argument = argument.replace(/(?=(\\+?)?)\1$/, "$1$1")
  return `"${argument}"`.replace(CMD_META, "^$1")
}

// runtimeSpawnSpec: how the runtime-info helper is run. On Windows a .cmd
// or .bat can't be spawned directly (Node and Bun answer EINVAL at once),
// so it goes through cmd.exe, its path and args quoted for it (#2606).
// Anywhere else, and for any other file, it is run as it is.
function runtimeSpawnSpec(file, args, platform = process.platform, env = process.env) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} }
  if (/[\0\r\n]/.test(file)) throw new Error("a Windows command path contains a line break or NUL")
  const command = [win32.normalize(file).replace(CMD_META, "^$1"), ...args.map(cmdArgument)].join(" ")
  return {
    file: env.ComSpec || env.COMSPEC || env.comspec || "cmd.exe",
    args: ["/d", "/v:off", "/s", "/c", `"${command}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  }
}

// helperFailure says why the runtime-info helper failed, on one short line
// (#2636): a timeout as one (execFile's own kill is killed + SIGTERM with
// code null), an exit code with what the helper wrote to stderr, else the
// error's own message. execFile's "Command failed: <command>" repeats the
// whole cmd.exe line before stderr, so an exit names stderr instead, and
// everything is flattened and cut at 240 characters.
function helperFailure(err) {
  if (err?.code === "ETIMEDOUT" || (err?.killed && err?.signal === "SIGTERM")) return "timed out after 20s"
  const stderr = String(err?.stderr ?? "").trim()
  const said = typeof err?.code === "number" ? `exit ${err.code}${stderr ? `: ${stderr}` : ""}` : String(err?.message || err)
  const flat = said.replace(/\s+/g, " ").trim()
  return flat.length > 240 ? flat.slice(0, 240).trimEnd() + "…" : flat
}

// Read the SDK identity as Qoder does: environment 3 is international, 0
// Qoder CN; on Windows and macOS the uid goes over stdin, never into the
// command line.
async function campaignMachine(uid, runtime = RUNTIMES.qoder, platform = process.platform) {
  if (!uid) throw new Error("Qoder check-in: device identity needs the account uid; sign in again")
  const file = await campaignRuntime({ runtime, platform })
  const args = platform === "linux" ? [runtime.environment] : [runtime.environment, "--account-stdin"]
  const spec = runtimeSpawnSpec(file, args, platform)
  const text = await new Promise((resolve, reject) => {
    const child = execFile(spec.file, spec.args, { timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20, ...spec.options }, (err, out) => {
      if (err) reject(err)
      else resolve(out)
    })
    child.stdin?.on("error", () => {})
    child.stdin?.end(platform === "linux" ? undefined : JSON.stringify({ account: uid }) + "\n")
  }).catch((err) => {
    throw new Error(`${runtime.name} check-in: could not read device identity (${helperFailure(err)}); restart or update ${runtime.name}, or check ${runtime.override}`)
  })
  try {
    const identity = JSON.parse(text.trim().split(/\r?\n/, 1)[0])
    const headers = {}
    for (const [key, field] of [["Cosy-MachineToken", "machineToken"], ["Cosy-MachineType", "machineType"]]) {
      const value = identity?.[field]?.trim()
      if (!value || value.length > 4096 || !/^[\x20-\x7e]+$/.test(value)) throw new Error("invalid identity")
      headers[key] = value
    }
    // The helper names a machine code beside them, and Qoder's app (its
    // worker runtime 1.1.96 and 1.1.102 alike) sends it as Cosy-MachineCode
    // wherever it sends the token and type: on a chat and on the campaigns
    // pages (plugins#2186). One the helper leaves out, or that isn't a
    // header-safe value, is left off rather than failing the identity.
    const code = typeof identity?.machineCode === "string" ? identity.machineCode.trim() : ""
    if (code && code.length <= 4096 && /^[\x20-\x7e]+$/.test(code)) headers["Cosy-MachineCode"] = code
    return headers
  } catch {
    throw new Error(`${runtime.name} check-in: invalid device identity from ${runtime.name}; restart or update ${runtime.name}`)
  }
}

// campaignPage: url is the site's campaigns page or a claim under it, which
// the account's fetch sends as the account rather than as a chat.
function campaignPage(site, url) {
  try {
    const u = new URL(url)
    return u.origin === new URL(site.openapi).origin && (u.pathname === CAMPAIGNS || /^\/sash\/api\/v1\/me\/campaigns\/[^/]+\/claim$/.test(u.pathname))
  } catch {
    return false
  }
}

// campaignTarget is where a campaigns page url is asked for an account
// served from s: url itself on s's accounts host, or, on a VPC account, the
// same page on its instance when url names the public host (magpie's
// check-in knows only that), as Qoder CN's CLI rewrites it. null: url isn't
// one.
function campaignTarget(base, s, url) {
  if (campaignPage(s, url)) return url
  if (s === base || !campaignPage(base, url)) return null
  const u = new URL(url)
  const to = new URL(s.openapi)
  u.protocol = to.protocol
  u.host = to.host
  return u.href
}

// campaignCall is url asked with the device token; Qoder's answer comes back
// as it is.
async function campaignCall(url, method, body, deviceToken, machine, signal) {
  return fetch(url, {
    method,
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${deviceToken}`, "Cosy-ClientType": "10", "User-Agent": "Qoder", ...machine },
    body: method === "GET" ? undefined : body || "{}",
    signal: signal ?? AbortSignal.timeout(20_000),
  })
}

// deviceRefreshBody is what the device token's refresh is asked with. A
// site with a refresh target (QwenWork) asks as its client does
// (refreshDeviceToken): a biz account for its own team, any other for
// "c", and with the client id and redirect_uri when the site signs in with
// that pair. Asked for "c", a biz account's token was rotated to its
// personal identity.
function deviceRefreshBody(site, refresh, a = {}) {
  if (!site.deviceRefreshTarget) return { refresh_token: refresh }
  const body = a?.identity === "biz" && a?.teamId
    ? { refresh_token: refresh, target: "biz", team_id: a.teamId }
    : { refresh_token: refresh, target: site.deviceRefreshTarget }
  // the pair that minted the token is the one to renew it: the device
  // wrapper's where a site has one of its own (qwenwork-intl, whose wrapper
  // signs in as a different client than the issuer knows), and the site's
  // own otherwise, where the two coincide. Measured at the gateway's own
  // field check with a dummy refresh token, so it settles the shape and not
  // the token — a real refresh token has not been carried through — and the
  // wrapper's pair is the only one that passes it: answered
  // 401 INVALID_REFRESH_TOKEN carrying Ory's own invalid_grant as
  // upstreamError, i.e. forwarded to the issuer. The issuer's pair is 400
  // INVALID_REFRESH_REQUEST with no upstream (refused before it leaves), and
  // so is every mixed pair. Omitting either field is a 400 naming it
  // (field=redirect_uri / field=client_id, missing_required_field).
  const clientId = site.deviceClientId ?? site.clientId
  const redirect = site.deviceRedirect ?? site.redirect
  return clientId && redirect ? { ...body, client_id: clientId, redirect_uri: redirect } : body
}

// refreshDevice trades the device refresh token for a new pair; it rotates
// too, so the caller saves it.
async function refreshDevice(site, refresh, chat = false, a = {}) {
  if (!String(refresh ?? "").trim()) {
    if (chat) throw new SignInGone(`${site.name}: the sign-in lapsed; sign in again`)
    throw new Error("qoder device token refresh: missing refresh token; sign in again")
  }
  let r
  try {
    r = await openapi(site, "/api/v1/deviceToken/refresh", { method: "POST", body: deviceRefreshBody(site, refresh, a) })
  } catch (e) {
    throw new Error(`qoder device token refresh: request failed: ${e?.message ?? e}`)
  }
  if (r.status !== 200) {
    const err = `qoder device token refresh: upstream HTTP ${r.status}`
    if (r.status === 401 || r.status === 403) {
      // a device token that is the chat token too: refused, the sign-in is gone
      if (chat) throw Object.assign(new SignInGone(`${site.name} sign-in has expired — sign in again (${err})`, true), { refused: true })
      // otherwise it serves only the account pages (usage); chat runs on
      // the job token, so a refused one doesn't lapse the account
      throw Object.assign(new Error(`${site.name} usage is unavailable: ${site.name} refused the account-page sign-in (chat still works) — sign in again to see usage (${err})`), { refused: true })
    }
    throw new Error(err)
  }
  const token = r.json?.token || r.json?.device_token || ""
  if (!String(token).trim() || !String(r.json?.refresh_token ?? "").trim()) throw new Error("qoder device token refresh: incomplete token pair")
  return { token, refresh: r.json.refresh_token, expires: deviceExpiry(r.json) }
}

// gfmt is a number as Go's %g writes it.
function gfmt(n) {
  const [m, e] = n.toExponential().split("e")
  const x = Number(e)
  if (x < -4 || x >= 6) return `${m}e${x < 0 ? "-" : "+"}${String(Math.abs(x)).padStart(2, "0")}`
  return String(n)
}

const RFC3339 = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/i

// Qoder's daily credits are a campaign of their own each day, listed from
// 10:00 (UTC+8) to 09:59 the next day: its startAt and endAt, and its own
// words, "Daily reset: 10:00 (UTC+8)" (a live list, 2026-10-28; sdytman on
// Discord: qoder每天10点开始签到). So the check-in's day is the campaign's,
// not the calendar's in any zone: a check-in before 10:00 meets the day
// before's campaign, and the next one opens a day after that one's start,
// a minute after its end. A check-in says when (until, RFC 3339), and
// magpie asks again then, whatever the machine's time zone.
const DAY_MS = 86_400_000
// a minute's room for a computer clock that runs ahead of Qoder's
const OPEN_ROOM_MS = 60_000

// at is a time Qoder gives, in seconds or milliseconds, as milliseconds.
const at = (v) => {
  const n = Number(v)
  if (v === null || v === undefined || v === "" || !Number.isFinite(n) || n <= 0) return undefined
  return n > 1e12 ? n : n * 1000
}

// nextOpens is when the campaign after c is expected to open: a day after
// c's start, or c's end when it runs longer than a day.
const nextOpens = (c) => {
  const start = at(c?.startAt), end = at(c?.endAt)
  if (end === undefined) return undefined
  return start === undefined ? end : Math.max(end, start + DAY_MS)
}

// askAgain is a check-in's until: when to ask again, with room.
const askAgain = (t) => (Number.isFinite(t) ? { until: new Date(t + OPEN_ROOM_MS).toISOString() } : {})

// when is a time Qoder gives: an RFC 3339 string, else seconds or
// milliseconds, as a number or its text.
function when(v) {
  if (typeof v === "string" && RFC3339.test(v) && !isNaN(Date.parse(v))) return new Date(v).toISOString()
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.trim()) : NaN
  if (!isFinite(n) || n <= 0) return undefined
  return new Date(Math.trunc(n < 1e12 ? n * 1000 : n)).toISOString()
}

// SPENT_IN_TURN are the pools Qoder spends one after another before an
// account stops: the plan's credits, the account's own add-on credits and,
// on a team, the organisation's shared add-on credits (docs.qoder.com/Credits
// and account/teams/shared-add-on-credits: the soonest to expire first, the
// plan's before add-on on the same day). So the account has left what
// they have left together: a plan used up beside add-on credits is no
// account used up (magpie-community/plugins#454). The envelope's own
// totalUsagePercentage counts the dedicated packages in as well (6,511 of
// 31,100 on #2058's account), which aren't spent in turn: each is spent
// first only on its own model or agent.
const SPENT_IN_TURN = new Set(["Credits", "Add-on credits", "Shared credits"])

// spentOf is the credits a usage envelope says the account has used of
// what it has ("800 / 800 credits") when the pools spent in turn
// (SPENT_IN_TURN) have none left together, and "" when they have some, or
// when it says no pool at all. A free account's pools of 0 have none.
function spentOf(env) {
  const u = env?.qoderUsage
  if (env?.displayMode !== "qoder" || !u || typeof u !== "object" || Array.isArray(u)) return ""
  let used = 0
  let total = 0
  let pools = 0
  for (const [a, b] of [["userQuota", "user_quota"], ["addOnQuota", "add_on_quota"], ["orgResourcePackage", "org_resource_package"]]) {
    const p = u[a] !== undefined ? u[a] : u[b]
    if (p === null || typeof p !== "object" || Array.isArray(p)) continue
    const t = p.total ?? p.cap
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0) continue
    const n = typeof p.used === "number" ? p.used : typeof p.remaining === "number" ? t - p.remaining : NaN
    if (t > 0 && !Number.isFinite(n)) return ""
    pools++
    total += t
    used += t > 0 ? Math.min(Math.max(n, 0), t) : 0
  }
  if (!pools || used < total) return ""
  return `${gfmt(used)} / ${gfmt(total)} credits`
}

// parseUsage is the plan and each pool of credits the envelope tells. When
// more than one of the pools spent in turn holds credits, "Total credits"
// is what they hold together, the one routing counts, and each pool is
// shown beside it, set aside.
function parseUsage(env, enterpriseQuota) {
  const enterprise = env.displayMode === "enterprise"
  const u = enterprise ? enterpriseQuota : env.qoderUsage
  if (!u || typeof u !== "object" || Array.isArray(u) || (!enterprise && env.displayMode !== "qoder"))
    return enterprise ? { plan: "Enterprise" } : { error: "Qoder: missing quota data" }
  const field = (a, b) => (u[a] !== undefined ? u[a] : u[b])
  const out = { windows: [] }
  const plan = field("userType", "user_type")
  if (enterprise) out.plan = "Enterprise"
  else if (typeof plan === "string") {
    out.plan = plan === "personal_standard" ? "Free" : plan
  }
  const until = when(field("expiresAt", "expires_at"))
  if (until) out.until = until
  const num = (v) => v === undefined || v === null || typeof v === "number"
  const str = (v) => v === undefined || v === null || typeof v === "string"
  const add = (b, name) => {
    if (b === null || typeof b !== "object" || Array.isArray(b)) return
    if (![b.total, b.cap, b.used, b.remaining].every(num) || !str(b.name) || !str(b.unit)) return
    const total = b.total ?? b.cap
    if (total == null || total <= 0 || (b.used == null && b.remaining == null)) return
    const used = b.used != null ? b.used : total - b.remaining
    if (used < 0) return
    const unit = b.unit || "credits"
    // the count too, so magpie says "183 / 2,000 credits left" as Qoder's
    // own panel does, not a bare share (jzing.draw on Discord); the plan's
    // credits refresh when the plan says, as the panel's "refreshes on" does
    const w = { name: b.name || name, used: Math.min(100, (100 * used) / total), display: `${gfmt(used)} / ${gfmt(total)} ${unit}`, amount: used, limit: total, unit }
    if (name === "Credits" && until) w.resetsAt = until
    // The daily check-in's credits (100 a day, each lasting 30 days) are
    // added to the account's add-on credits, the 资源包 pool (Qoder CN's
    // campaign page: 计入 Add-on Credits). What is left there was given for
    // nothing, so a group spending free quota first spends this account
    // first, whatever its plan (Jiabubu on Discord). Qoder answers one
    // add-on pool with no split, so add-on credits bought in a pack count
    // too: there is nothing to tell them apart by.
    if (name === "Add-on credits" && used < total) w.free = true
    out.windows.push(w)
    if (SPENT_IN_TURN.has(name)) turn.push({ w, used: Math.min(used, total), total, unit })
  }
  const turn = []
  add(field("userQuota", "user_quota"), "Credits")
  add(field("addOnQuota", "add_on_quota"), "Add-on credits")
  add(field("orgResourcePackage", "org_resource_package"), "Shared credits")
  // one count only when every pool counts in the same unit
  if (turn.length > 1 && turn.every((p) => p.unit === turn[0].unit)) {
    const used = turn.reduce((a, p) => a + p.used, 0)
    const total = turn.reduce((a, p) => a + p.total, 0)
    for (const p of turn) p.w.aside = true
    const sum = { name: "Total credits", used: Math.min(100, (100 * used) / total), display: `${gfmt(used)} / ${gfmt(total)} ${turn[0].unit}`, amount: used, limit: total, unit: turn[0].unit }
    // the plan's credits renew when the plan says, and what is left of them
    // is lost then: routing reads no window set aside, so the whole renews
    // with the plan's, as WorkBuddy's does (a Teams account renewing
    // tomorrow was ranked as one that never renews, behind an account
    // renewing in 18 days: @tnt12231 on X)
    if (until && turn.some((p) => p.w.resetsAt)) sum.resetsAt = until
    out.windows.unshift(sum)
  }
  // A free account (personal_standard) with no add-on credits has a plan of
  // 0 and nothing else: Qoder's client shows that pool as 0/0 and counts the
  // account as out of credits. Without a window of its own magpie showed no
  // credits at all (Ariel on Discord), so it reads as none left.
  if (!enterprise && out.windows.length === 0) {
    const zero = (b) => b !== null && typeof b === "object" && !Array.isArray(b) && (b.total ?? b.cap) === 0
    const pools = [field("userQuota", "user_quota"), field("addOnQuota", "add_on_quota"), field("orgResourcePackage", "org_resource_package")]
    if (pools.some(zero)) out.windows.push({ name: "Credits", used: 100, display: "0 credits left" })
  }
  // Enterprise seats can have a placeholder userQuota of 0 even when they
  // have shared credits. Only a real pool or an explicit refusal says spent.
  if (enterprise && field("isQuotaExceeded", "is_quota_exceeded") === true && !out.windows.some((w) => !w.aside && w.used === 100))
    out.windows.push({ name: "Usage limit", used: 100, display: "Quota exceeded" })
  // A dedicated package is named and dated as Qoder's own panel does it
  // (Qoder 0.4.3's buildUsageItemGroups): its displayLabels title, else its
  // name, which is an internal id such as act-20261203-307 (#2058), and
  // "Expires on" its expiresAt. Each is spent first on one model or agent
  // only (SOTA's on Sonus, QBot's on QBot), so it is set aside: one used up
  // stops nothing else, and what is left in it lapses on its own day.
  const dedicated = field("dedicatedResourcePackages", "dedicated_resource_packages")
  for (const b of Array.isArray(dedicated) ? dedicated : []) {
    const n = out.windows.length
    add(b, "Dedicated credits")
    const w = out.windows[n]
    if (!w) continue
    // two packages under one title stay two windows, each its own
    const name = packageTitle(b) || w.name
    let k = 1
    while (out.windows.some((o, i) => i !== n && o.name === (k === 1 ? name : `${name} ${k}`))) k++
    w.name = k === 1 ? name : `${name} ${k}`
    w.aside = true
    const lapses = when(b.expiresAt ?? b.expires_at)
    const left = w.limit - Math.min(w.amount, w.limit)
    if (lapses && left > 0) {
      w.runsOutAt = lapses
      w.runsOut = left
    }
  }
  return enterprise && !out.windows.length ? { plan: "Enterprise" } : out
}

// packageTitle is a dedicated package's title as its displayLabels give it
// (dimension "title"): in English, so the window's name stays one whatever
// the language (magpie's quota history goes by it), else in the language
// it has; "" when it has none. The label's bare value ("sota model series")
// is a key Qoder's client looks up in a table of its own, never shown.
function packageTitle(b) {
  const labels = b.displayLabels ?? b.display_labels
  if (!Array.isArray(labels)) return ""
  const l = labels.find((x) => x && typeof x === "object" && typeof x.dimension === "string" && x.dimension.trim().toLowerCase() === "title")
  const i18n = l?.valueI18n ?? l?.value_i18n
  if (!i18n || typeof i18n !== "object" || Array.isArray(i18n)) return ""
  const names = Object.entries(i18n)
    .filter(([, v]) => typeof v === "string" && v.trim())
    .map(([k, v]) => [k.trim().replaceAll("_", "-").toLowerCase(), v.trim()])
  const pick = (f) => names.find(([k]) => f(k))?.[1]
  return pick((k) => k === "en-us") || pick((k) => k === "en" || k.startsWith("en-")) || names[0]?.[1] || ""
}

// SITES are Qoder's two sites, each a subscription of its own.
// QwenWork (千问办公, qwenwork.cn) speaks this protocol on Alibaba's own
// service, with its own scene, client id and RSA key (the same key), as its
// desktop client sends. The models below are the public cloud's qwork list
// at the time of writing — QWENWORK_MODELS is what magpie's config lists
// before a sign-in, and QWORK_FALLBACK_LISTING is what the enterprise
// flagship falls back to: it serves the same scene but deploys no catalog
// service (/algo/api/v2/model/list answers 503 there, signed and verified).
const QWENWORK_MODELS = [
  { id: "flash", name: "标准" },
  { id: "pro", name: "高级" },
  { id: "qwen3.8-max-preview", name: "Qwen3.8-Max" },
]
const QWORK_FALLBACK_LISTING = {
  // is_vl / is_reasoning / max_input_tokens are copied from the public
  // cloud's list, not checked against a flagship's own models
  qwork: [
    { key: "flash", display_name: "标准", is_vl: false, is_reasoning: false, max_input_tokens: 131072 },
    { key: "pro", display_name: "高级", is_vl: false, is_reasoning: false, max_input_tokens: 131072 },
    { key: "qwen3.8-max-preview", display_name: "Qwen3.8-Max", is_vl: false, is_reasoning: false, max_input_tokens: 131072 },
  ],
}
// The international site's catalog is three tiers and nothing else: the
// gateway's /algo/api/v2/model/list answers its 11 scenes with only `qwork`
// filled, holding qwork-auto / qwork-advanced / qwork-ultimate, and every
// named id the public cloud has (flash, pro, qwen3.8-max-preview, qwen4-max,
// deepseek-flash, glm-5.3, kimi-k3.1-pro …) answers `unknown or disabled
// model` there. So this site must not inherit QWENWORK_MODELS: before a
// sign-in magpie would offer models the gateway refuses. Each tier is a
// routing pool, not a model — the upstream answer echoes the tier's own name
// ("Pro"), never the base model behind it.
// images: true is the listing's own is_vl, true on all three. The context
// each offers (200K / 400K / 1M, 180K max_input_tokens when a request names
// none) is left to the signed-in listing, which carries it.
const QWENWORK_INTL_MODELS = [
  { id: "qwork-auto", name: "Standard｜Qwen3.8-Flash", images: true },
  { id: "qwork-advanced", name: "Pro", images: true },
  { id: "qwork-ultimate", name: "Flagship", images: true },
]
const QWENWORK_RSA_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`
// parseAccountContext reads the account-context QwenWork's sign-in already
// reads: plan {name, next_refresh / next_due} and quota {total, used,
// remaining, exceeded} in the plan's credit unit, and the wallets
// (/api/v1/adapter/user/wallets) where the public cloud has them: each
// pool's total_balance (daily_credits, monthly_credits, longterm_credits).
// That is what QwenWork's own client reads (QwenWorkCN.app 1.2.1,
// out/main/main.js: fetchQuotaUsage, fetchUserWallets,
// mergeWalletsIntoCreditBreakdown). A personal account's quota has total
// and used null, so only what is left is known: that is the balance, with
// each pool, and a balance window with no share used made up, on which the
// wallets' batch that ends first says when and how much (nextLapse). An
// account with a total keeps its window of used / total.
const num = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return "0"
  return String(Math.round(n * 100) / 100)
}
// the client's unwrapAdapterResponse: the envelope's data object, else the
// envelope itself
const unwrap = (v) => (v?.data && typeof v.data === "object" && !Array.isArray(v.data) ? v.data : (v && typeof v === "object" ? v : {}))
const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const POOLS = [["daily_credits", "daily"], ["monthly_credits", "monthly"], ["longterm_credits", "long-term"]]
const walletPools = (w) => {
  const d = unwrap(w)
  const out = []
  for (const [key, name] of POOLS) {
    const p = d[key]
    const b = p && typeof p === "object" ? finite(p.total_balance ?? p.totalBalance) : undefined
    if (b !== undefined && b > 0) out.push(`${name} ${num(b)}`)
  }
  return out
}
// nextLapse is the batch of credits the wallets lose first (plugins#1784):
// active_wallets.wallets holds each grant still live, with its balance and
// valid_to, and no pool named, so batches are told apart by when they end
// alone (a day's, a month's, a long-term grant's). A wallet with nothing
// left, or whose valid_to has passed, is skipped. One with a valid_to
// missing or unreadable may end before any other, so the next batch isn't
// known and nothing is said (null). Several ending at once are one batch.
const nextLapse = (w, now) => {
  const d = unwrap(w)
  const list = (d.active_wallets ?? d.activeWallets)?.wallets
  if (!Array.isArray(list)) return null
  let at = 0
  let left = 0
  for (const x of list) {
    const b = finite(x?.balance)
    if (b === undefined || b <= 0) continue
    const to = x.valid_to ?? x.validTo
    const t = typeof to === "string" && to.trim() ? Date.parse(to) : NaN
    if (!Number.isFinite(t)) return null
    if (t <= now) continue
    if (!at || t < at) [at, left] = [t, b]
    else if (t === at) left += b
  }
  return at ? { at, left } : null
}
const parseAccountContext = (ctx, wallets) => {
  const data = unwrap(ctx)
  const q = data.quota && typeof data.quota === "object" && !Array.isArray(data.quota) ? data.quota : null
  const out = {}
  if (data.plan?.name) out.plan = String(data.plan.name)
  const refresh = data.plan?.next_refresh_date ?? data.plan?.next_due_date
  if (refresh) out.until = new Date(refresh).toISOString()
  if (q) {
    const total = finite(q.total)
    const remaining = finite(q.remaining)
    const used = finite(q.used) ?? (total !== undefined && remaining !== undefined ? total - remaining : undefined)
    if (total !== undefined && total > 0 && used !== undefined && used >= 0) {
      out.windows = [{ name: "Credits", used: Math.min(100, (100 * used) / total), display: `${num(used)} / ${num(total)} credits` }]
    }
    if (remaining !== undefined) {
      const pools = wallets ? walletPools(wallets) : []
      out.balance = `${num(remaining)} credits${pools.length ? ` (${pools.join(" · ")})` : ""}`
      // nothing left stops the account: say so as a spent window, since
      // there is no total to show a share of
      const exceeded = q.exceeded === true || q.is_quota_exceeded === true || q.isQuotaExceeded === true || remaining <= 0
      if (!out.windows && exceeded) out.windows = [{ name: "Credits", used: 100, display: "no credits left" }]
      // what is left with no total is a wallet's balance, with no share
      // made up (magpie's balance window), and the batch that ends first
      // on it: when, and how much of what is left goes then (plugins#1784)
      if (!out.windows) {
        const next = wallets ? nextLapse(wallets, Date.now()) : null
        out.windows = [{
          name: "Credits", balance: remaining, unit: "credits", display: `${num(remaining)} credits`,
          ...(next ? { runsOutAt: new Date(next.at).toISOString(), runsOut: Math.min(remaining, next.left) } : {}),
        }]
      }
    }
  }
  if (!out.windows && out.balance === undefined) out.error = "QwenWork: the account reports no credits"
  return out
}

// QWENWORK_APP is the QwenWork desktop release these calls name, as
// QwenWorkCN.app 1.2.1's package.json has it (version, and
// qoderworkUpgradeVersion for the release and its build).
const QWENWORK_APP = { version: "1.2.1", release: "1.2.1-26092107" }

// qwenworkClientHeaders are the names QwenWork's own client puts on every
// gateway call it makes outside a chat (openApiJsonRequest: buildUserAgent,
// a fresh X-Request-Id and getQwenWorkClientHeaders): the sign-in poll, the
// account-context, the device token's refresh. Without them every such
// call went out as no client at all.
const qwenworkClientHeaders = () => ({
  "User-Agent": `qoderwork/${QWENWORK_APP.version}`,
  "X-Request-Id": randomUUID(),
  "X-QwenWork-Version": QWENWORK_APP.version,
  "X-QwenWork-Release-Version": QWENWORK_APP.release,
  "X-QwenWork-Build": QWENWORK_APP.release.split("-")[1],
  "X-QwenWork-Platform": process.platform,
  "X-QwenWork-Arch": process.arch,
  "X-QwenWork-Channel": "stable",
})

// accountIdentity is the identity QwenWork's client reads off the
// account-context (fetchUserInfo over normalizeAccountContext: the
// envelope's data with data.user spread over it; getIdentityFromUser): a
// biz account names its team, which the device token's refresh is asked
// for; anything else is the personal "c" identity, and gives nothing.
function accountIdentity(v) {
  const e = v?.data ?? v
  if (!e || typeof e !== "object") return {}
  const u = e.user && typeof e.user === "object" && !Array.isArray(e.user) ? { ...e, ...e.user } : e
  const str = (o, keys) => {
    for (const k of keys) if (typeof o?.[k] === "string" && o[k].length > 0) return o[k]
    return null
  }
  const org = u.organization && typeof u.organization === "object" ? u.organization : null
  const isBiz = typeof u.is_biz === "boolean" ? u.is_biz : u.isBiz === true
  const orgId = str(u, ["orgId", "organization_id", "organizationId"]) ?? str(org, ["org_id", "orgId", "id"])
  const teamId = str(u, ["team_id", "teamId"]) ?? str(org, ["team_id", "teamId"])
  return isBiz && orgId && teamId ? { identity: "biz", teamId } : {}
}

// QwenWork's shared identity: one product whose sites differ in the client
// the desktop app signs in as and in the redirect that sign-in carries. Both
// are given per site; everything else is the same client.
const qwenworkCommon = ({ clientId, redirect }) => ({
  clientId,
  rsaKey: QWENWORK_RSA_KEY,
  usagePath: "/api/v1/adapter/user/account-context?include=user,plan,quota",
  parseUsage: parseAccountContext,
  cosyVersion: "1.1.59",
  redirect,
  deviceOnly: true, // the device token is itself the chat token
  deviceRefreshTarget: "c",
  clientHeaders: qwenworkClientHeaders,
  modelScene: "qwork", listAllModels: true,
  clientType: "6", businessProduct: "qoder_work", sessionType: "qoder_work", businessModelKey: false,
  userInfoPath: "/api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing",
  normalizeUser: v => (v?.data ?? v)?.user ?? (v?.data ?? v),
  pat: false,      // no /api/v1/jobToken/exchange on gateway.qwenwork.cn
  checkin: false,  // no campaigns endpoint, and no Qoder desktop identity to send
  models: QWENWORK_MODELS,
  systemPrompt: "You are QwenWork (qw), a helpful assistant. Use the instructions below and the tools available to you to assist the user.",
})

const SITES = {
  qoder: {
    id: "qoder",
    name: "Qoder",
    clientId: "732aef47-9cf2-46a2-95fe-4cebb5d0d1fa",
    web: "https://qoder.com",
    openapi: "https://openapi.qoder.sh",
    api: "https://api3.qoder.sh",
    // none, as Qoder's CLI (@qoder-ai/qodercli 1.1.75) sends: the desktop
    // app's qoder-app:// hands the finished page to Qoder.app, when it is
    // installed, instead of leaving it in the tab while this polls (#276)
    redirect: "",
    models: MODELS,
    intlWalls: true,
    enterpriseModels: true,
    enterpriseQuotaPath: "/api/v2/quota/usage",
    freeCredits: { who: "Pro trials and paid personal plans", page: "https://docs.qoder.com/events/100credits" },
    paidContinue: true, // the Continue with Credits switch (PAID_OPTION)
  },
  "qoder-cn": {
    id: "qoder-cn",
    name: "Qoder CN",
    // the production client id of Qoder CN's CLI (@qodercn-ai/qoderclicn)
    clientId: "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb",
    web: "https://qoder.cn",
    openapi: "https://openapi.qoder.com.cn",
    api: "https://gateway.qoder.com.cn",
    redirect: "", // Qoder CN's CLI sends none
    deviceChat: true, // a refused job token falls back to the CLI's device-token chat
    // an enterprise's own instance, <instance>.vpc.qoder.com.cn and its
    // -openapi and -gateway hosts, as Qoder CN's CLI builds it in
    vpcDomain: "vpc.qoder.com.cn",
    models: CN_MODELS,
    freeCredits: { who: "trials, paid personal plans and membership cards (会员卡)", page: "https://docs.qoder.cn/events/100credits" },
    paidContinue: true,
  },
  // Qoder CN's Teams (团队版) households. qoder.com.cn is where an
  // organization is managed and where its invitations and SSO point; it
  // serves the same app as qoder.cn (measured 2026-11-27), and the accounts,
  // hosts and client id are Qoder CN's. The organization is kept on the
  // account and goes in its name, so a personal account of the same person
  // stays a row of its own.
  "qoder-team": {
    id: "qoder-team",
    name: "Qoder Teams",
    clientId: "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb",
    web: "https://qoder.com.cn",
    openapi: "https://openapi.qoder.com.cn",
    api: "https://gateway.qoder.com.cn",
    redirect: "",
    deviceChat: true,
    vpcDomain: "vpc.qoder.com.cn",
    orgLabel: true,
    models: CN_MODELS,
  },
  // QwenWork's public cloud. QWENWORK_ENT_DOMAIN (the enterprise preset)
  // is the only variable read; the sites are these constants.
  qwenwork: {
    ...qwenworkCommon({ clientId: "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb", redirect: "qwenwork-cn://" }),
    id: "qwenwork",
    name: "QwenWork",
    // the public cloud's personal accounts have wallets; the client asks
    // for them beside the account-context, and not for an enterprise one
    walletsPath: "/api/v1/adapter/user/wallets",
    web: "https://gateway.qwenwork.cn",
    openapi: "https://gateway.qwenwork.cn",
    api: "https://gateway.qwenwork.cn",
  },
  // QwenWork's international site. qwenwork.ai is an Ory issuer of its own:
  // its discovery puts authorize on /oauth2/auth, token on /auth/oauth/token,
  // userinfo on /user/info, revoke on /oauth2/revoke, and it knows the desktop
  // client as qwenwork-desktop-app (e883ade2-… is invalid_client there).
  //
  // The issuer's own RFC 8628 device grant is not open to that client (POST
  // /oauth2/device/auth answers invalid_grant, "does not have the
  // 'urn:ietf:params:oauth:grant-type:device_code' grant"), so this site signs
  // in through the site's own device wrapper instead. Each line below is a
  // live measurement:
  // - the wrapper is gateway.qwenwork.ai/device/selectAccounts, and it answers
  //   302 for exactly one pair: client_id cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a
  //   (the brand's oauthClientId, not qwenwork-desktop-app) with
  //   redirect_uri=qwenwork:// (the bare deeplink scheme). Every other pair
  //   measured — qwenwork-desktop-app, the registered callback, no redirect_uri
  //   at all — is 400 INVALID_DEVICE_FLOW, field=query, reason=not_allowed.
  // - that 302 lands on qwenwork.ai/oauth2/auth with client_id
  //   qwenwork-desktop-app, redirect_uri https://gateway.qwenwork.ai/oauth/
  //   callback and scope "openid profile email offline_access qwen_work": the
  //   wrapper is what holds the desktop client, so the redirect above stays
  //   the issuer's registered one and deviceRedirect carries the wrapper's.
  // - the poll is gateway.qwenwork.ai/api/v1/deviceToken/poll, which answers
  //   404 with an empty body until the browser authorizes — the same 404 {} the
  //   CN gateway gives a pending flow — so a 404 is a wait, not a failure.
  "qwenwork-intl": {
    ...qwenworkCommon({ clientId: "qwenwork-desktop-app", redirect: "https://gateway.qwenwork.ai/oauth/callback" }),
    id: "qwenwork-intl",
    name: "QwenWork Intl",
    web: "https://qwenwork.ai",
    openapi: "https://gateway.qwenwork.ai",
    api: "https://gateway.qwenwork.ai",
    // the wrapper, and the client and redirect only it knows
    deviceWeb: "https://gateway.qwenwork.ai",
    deviceClientId: "cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a",
    deviceRedirect: "qwenwork://",
    // the pools behind a personal balance, on the gateway like the rest: it
    // answers 401 INVALID_TOKEN there without a token and 404 to a path it
    // doesn't have (12-23)
    walletsPath: "/api/v1/adapter/user/wallets",
    // the site's catalog, read off its own gateway: three tiers, and none of
    // the public cloud's named models are accepted here
    models: QWENWORK_INTL_MODELS,
    // all three tiers carry price_factor 0, which on this site means "no
    // per-token surcharge", not "free": a Free account pays from its credit
    // pool on every call (700 → 552 observed in one session), and nothing in
    // the catalog states that. So freeOf reads is_free alone here, and magpie
    // stops labelling tiers 免费 while the balance falls
    freePricing: false,
  },
  // QwenWork's enterprise flagship (企业旗舰版): the enterprise's own
  // domain, asked at sign-in — web/openapi/api all live on that one host,
  // and its device flow sends no redirect_uri. QWENWORK_ENT_DOMAIN presets
  // the domain so the sign-in asks nothing.
  "qwenwork-enterprise": {
    ...qwenworkCommon({ clientId: "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb", redirect: "qwenwork-cn://" }),
    id: "qwenwork-enterprise",
    name: "QwenWork 企业版",
    web: "https://gateway.qwenwork.cn",
    openapi: "https://gateway.qwenwork.cn",
    api: "https://gateway.qwenwork.cn",
    fallbackModels: QWORK_FALLBACK_LISTING,
  },
}

const makePlugin = (site) => async (input) => {
  const { client } = input ?? {}
  const ID = site.id
  // the user's own Continue with Credits switch (PAID_OPTION), read at
  // each refusal so a change reaches the next request; off wherever
  // magpie's option isn't there (OpenCode) or the site doesn't offer it
  const paidContinue = () => site.paidContinue === true && input?.magpie?.option?.(ID, PAID_OPTION) === true
  // The SDK identity is account-specific. Share an in-flight read, refresh
  // after an hour, and leave a failed read available for the next attempt.
  const runtime = RUNTIMES[ID]
  const campaignMachines = new Map()
  const machineForCampaign = async (uid) => {
    const now = Date.now()
    let entry = campaignMachines.get(uid)
    if (!entry || now - entry.at >= CAMPAIGN_MACHINE_TTL) {
      entry = { at: now, promise: campaignMachine(uid, runtime) }
      campaignMachines.set(uid, entry)
    }
    try {
      const got = await entry.promise
      if (campaignMachines.get(uid) === entry) readIdentities.set(uid, { at: entry.at, headers: got })
      return got
    } catch (e) {
      if (campaignMachines.get(uid) === entry) campaignMachines.delete(uid)
      throw e
    }
  }
  // chatIdentity: the device identity a chat carries, as Qoder's client puts
  // its native identity on when it has one. Only one this process has
  // already read (a check-in) is used, so a chat never waits on, or is the
  // first to run, Qoder's helper; one an hour old is read again behind the
  // chat, as the desktop client renews its own hourly. {}: none yet.
  const readIdentities = new Map()
  const chatIdentity = (uid) => {
    const known = uid ? readIdentities.get(uid) : undefined
    if (!known) return {}
    const now = Date.now()
    if (now - (known.tried ?? known.at) >= CAMPAIGN_MACHINE_TTL) {
      known.tried = now
      machineForCampaign(uid).catch(() => {})
    }
    return known.headers
  }
  // campaignIdentity: the headers a campaigns request carries, and why
  // there are none where the site goes on without them (Qoder CN).
  const campaignIdentity = async (uid) => {
    if (runtime.required) return { machine: await machineForCampaign(uid) }
    try {
      return { machine: await machineForCampaign(uid) }
    } catch (e) {
      return { machine: {}, unread: e }
    }
  }
  // Serialize checking, rotating and saving tokens per account. A renewal
  // reads user info to learn the new token's organization: its own requests
  // must wait for that, but another account's must not (review #487, C).
  const locks = new Map()
  const accountKey = (a) => `${a?.vpc ?? ""}\0${a?.uid}`
  const locked = async (getAuth, fn) => {
    let stored = await getAuth()
    const key = accountKey(stored)
    const prior = locks.get(key)
    let release
    const tail = new Promise((ok) => { release = ok })
    locks.set(key, tail)
    try {
      if (prior) {
        await prior
        stored = await getAuth()
        // The active account changed while we waited. Drop this lock
        // before waiting for the other one.
        if (accountKey(stored) !== key) return locked(getAuth, fn)
      }
      return await fn(stored)
    } finally {
      if (locks.get(key) === tail) locks.delete(key)
      release()
    }
  }
  // inLock runs fn(held) holding magpie's renewal lock of the account
  // (client.auth.lock), held being its sign-in as saved now. The lock above
  // is this process's only: another host of magpie's (one restarted while
  // the old one finishes its calls, a CLI's) renewed the same sign-in
  // beside it, and Qoder, which spends a refresh token once, turned the
  // second away and the sign-in ended (plugins#332). Under magpie's lock a
  // sign-in another host renewed and saved meanwhile is taken (heldNewer)
  // rather than spent again, and the renewal is saved before it is let go.
  // It is always taken before the lock above, never inside it: magpie's
  // auth.refresh (below) is called holding it and waits on the lock above,
  // so a request holding that one while it waited on magpie's would wait
  // forever. Without it (OpenCode, a magpie before it, whose client answers
  // a method it lacks with a stub that never calls fn) fn runs as before,
  // with nothing held.
  // A lock that fails before fn runs (magpie couldn't take it, or couldn't
  // read the sign-in as saved now) is thrown on, and nothing is renewed: run
  // without it, fn could spend a refresh token another host spent and saved a
  // moment before (plugins#2156).
  const inLock = async (fn) => {
    const take = client?.auth?.lock
    if (typeof take !== "function") return fn(undefined)
    let ran = false
    let out
    await take.call(client.auth, { path: { id: ID } }, async (held) => {
      ran = true
      out = await fn(held)
    })
    return ran ? out : fn(undefined)
  }
  // heldNewer is stored, or the sign-in magpie's lock found saved (held)
  // when it is the same account's with another refresh token: another
  // host's renewal, which is used and not spent again.
  const heldNewer = (stored, held) =>
    held?.type === "oauth" && held.access && held.uid === stored?.uid && ((held.refresh && held.refresh !== stored.refresh) || (held.deviceRefresh && held.deviceRefresh !== stored.deviceRefresh))
      ? { ...stored, ...held }
      : stored
  // spent is what each refresh token this process spent gave, by that
  // token: the chat pair it renewed. magpie saves what auth.refresh gives
  // only once the hook has returned, and a request may read the account in
  // between, or the hook be handed the account as it was before a request
  // renewed it: either follows spent rather than spending the token again.
  const spent = new Map()
  const latest = (a) => {
    for (let i = 0; i < 16 && a?.refresh; i++) {
      const s = spent.get(a.refresh)
      if (!s) break
      a = { ...a, ...s.got }
    }
    return a
  }
  const spend = (refresh, got) => {
    const now = Date.now()
    for (const [k, v] of spent) if (now - v.at > KEEP_SPENT_MS) spent.delete(k)
    spent.set(refresh, { got, at: now })
    return got
  }
  // A public and a VPC account can name the same uid. On qoder.com keep
  // organizations apart, even on older sign-ins (one machineId per login).
  const listings = new Map()
  // the sign-ins (by listingKey) whose listing has named an organization's
  // model: an empty catalog is theirs (plugins#2704)
  const organizations = new Set()
  // an empty catalog is the account's own only on an organization's seat,
  // whose models are in byok_enterprise: a personal sign-in with nothing
  // on (every model off once its credits are spent, the scenes empty)
  // lists the declared models, named, as up to 0.2.103 (plugins#2704)
  const emptyIsOwn = (cred) => !!site.enterpriseModels && !!(cred.orgId || cred.orgName || organizations.has(listingKey(cred)))
  const listingKey = (cred) => {
    const account = accountKey(cred)
    return site.enterpriseModels ? `${account}\0${cred.machineId}\0${cred.orgId || cred.orgName || ""}` : account
  }
  // A renewal can reveal a different membership, or the first one on an
  // old sign-in. Retire its previous catalog even if that key (notably
  // the one with no organization) comes back later.
  const organizationChanges = (cred, org) => {
    const fields = {}
    if (!site.enterpriseModels || !org) return fields
    for (const k of ["orgId", "orgName"]) {
      if ((org[k] ?? "") !== (cred[k] ?? "")) fields[k] = org[k] ?? ""
    }
    if (listingKey(cred) !== listingKey({ ...cred, ...fields })) {
      listings.delete(listingKey(cred))
      organizations.delete(listingKey(cred))
    }
    return fields
  }

  // renew spends a's chat refresh token, under the lock: the fields it
  // changes, recorded in spent. A PAT account whose job refresh has lapsed
  // exchanges the PAT again: the PAT lasts a year, the refresh two days.
  const renew = async (a, forCard = false) => {
    const s = siteOf(site, a)
    // a Lingma 1.0 account: the token Qoder CN IDE's worker renewed
    if (a.lingma) return lingmaRenew(s, a)
    // A request can renew a token before magpie's refresh hook does. Read
    // membership under the same lock and publish it with the new pair, so
    // a retry sees a change of organization. A PAT exchange already read it.
    const finish = async (pair, exchanged) => {
      const checkOrg = s.enterpriseModels && (a.orgId || a.orgName || listings.get(listingKey(a))?.some((m) => m.source === "organization"))
      if (forCard || checkOrg || exchanged) {
        const info = exchanged ?? await refreshedNames(s, { ...a, ...pair })
        Object.assign(pair, organizationChanges(a, exchanged ?? info.organization))
        if (forCard && info.phoneLabel) pair.phoneLabel = info.phoneLabel
        if (forCard && info.cardName) pair.cardName = info.cardName
      }
      return spend(a.refresh, pair)
    }
    if (a.deviceChat) {
      // the device token is the chat token: renewed as a device token,
      // both pairs being the one pair
      const dt = await refreshDevice(s, a.refresh, true, a)
      return finish({ access: dt.token, refresh: dt.refresh, expires: dt.expires, deviceToken: dt.token, deviceRefresh: dt.refresh })
    }
    let jt
    try {
      jt = await refreshJob(s, a.refresh, a.accountId || a.email || a.uid)
    } catch (e) {
      if (!(e instanceof SignInGone) || !a.patAuth || !a.pat) throw e
      let ex
      try {
        ex = await patSignIn(s, a.pat)
      } catch (p) {
        // a PAT lapses too — out of date, or revoked: Qoder's refusal ends
        // the sign-in as a lapsed device one does, not as a server fault
        if (!p?.status) throw p
        throw new SignInGone(`${site.name} refused the PAT — sign in again with a new one`, true)
      }
      if (s.enterpriseModels && String(ex.uid) !== String(a.uid)) throw new SignInGone(`${site.name} PAT identifies another account — sign in again`, true)
      return finish({ access: ex.access, refresh: ex.refresh, expires: ex.expires }, ex)
    }
    return finish({ access: jt.token, refresh: jt.refresh_token, expires: expiresAt(jt) })
  }
  // the accounts fresh renewed: the built-in took the lapse mark off on a
  // renewed job token (qoderPersist), whatever the request then met
  const renewals = new WeakSet()
  // the accounts the models hook renewed: that hook has no way to say so
  // and still answer the list, so the account's next usage read or answer
  // says "renewed" for it
  const unsaid = new Set()
  const renewed = (cred) => {
    const was = unsaid.delete(listingKey(cred))
    return renewals.has(cred) || was
  }

  // unsaved is the renewals whose save failed, by the token the store held
  // (the one each spent): while the store still holds it, the renewal is
  // used and saved again. Another renewal saved meanwhile stands.
  const unsaved = new Map()

  // save keeps a renewed sign-in, tried three times: Qoder has spent the
  // refresh token it replaces, so one that never reaches the store signs
  // the account out at the next start (plugins#1909). One that fails is
  // said in magpie's log and kept in unsaved, by spentToken.
  const save = async (body, spentToken) => {
    if (typeof client?.auth?.set !== "function") return undefined
    let why
    for (let i = 0; i < 3; i++) {
      if (i) await sleep(100 * i)
      try {
        await client.auth.set({ path: { id: ID }, body })
        return true
      } catch (e) {
        why = e
      }
    }
    try {
      await client.app?.log?.({ body: { service: ID, level: "error", message: `saving the renewed ${site.name} sign-in: ${why?.message ?? why}; tried again at its next use` } })
    } catch {}
    if (spentToken) {
      unsaved.set(spentToken, body)
      while (unsaved.size > 32) unsaved.delete(unsaved.keys().next().value)
    }
    return false
  }

  // withUnsaved is stored with a renewal whose save failed, while the store
  // still holds the token it spent; saved again now when live (getAuth reads
  // the store, not a copy handed to a hook).
  const withUnsaved = async (stored, live) => {
    for (const k of [stored?.refresh, stored?.deviceRefresh]) {
      const left = k && unsaved.get(k)
      if (!left) continue
      if (live && (await save(left, k))) unsaved.delete(k)
      return { ...stored, ...left }
    }
    return stored
  }

  // theirs is the sign-in another process saved, or is saving, when Qoder
  // turned a's refresh token away (e): a stored one holding another refresh
  // token than a's and the one read (stored).
  const theirs = (getAuth, e, a, stored) =>
    e?.expired && !a.lingma ? storedNewer(getAuth, (n) => !!n.refresh && n.refresh !== a.refresh && n.refresh !== stored.refresh) : undefined

  // saveRenewed keeps what a renewal of a gave: saved only when it is
  // another token (a refresh can hand back the one it was asked with, and
  // a save that changes nothing has magpie read every sign-in again, from a
  // models listing too: plugins#1670). spentToken is the one the store holds.
  const saveRenewed = async (a, next, spentToken) => {
    if (!renewedTokens(a, next)) return
    renewals.add(next)
    await save(next, spentToken)
  }

  // fresh is the account with a live job token, refreshed and saved near
  // its end. live says getAuth reads the store (not a copy handed to a
  // hook): a refresh token Qoder turned away is then waited on for another
  // process's save. One still live is given without magpie's lock; one to
  // renew is looked at again under it (inLock).
  const fresh = async (getAuth, live = true) =>
    (await locked(getAuth, (a) => freshIn(a, getAuth, live, 0, true))) ?? inLock((held) => locked(getAuth, (a) => freshIn(a, getAuth, live, 0, false, held)))
  // freshIn is fresh's work, under the lock: peek gives undefined rather
  // than renew, held is the sign-in magpie's lock found saved.
  const freshIn = async (stored, getAuth, live, again = 0, peek = false, held) => {
    if (stored?.type !== "oauth" || !stored.access || !stored.uid) throw new SignInGone(`${site.name}: not signed in`)
    siteOf(site, stored) // a VPC instance on record that names none is no sign-in
    stored = heldNewer(stored, held)
    // renewed already (by magpie's auth.refresh), the store not yet saying so
    const a = latest(await withUnsaved(stored, live))
    if (a.expires - Date.now() > REFRESH_LEAD) return a
    if (peek) return undefined
    let got
    try {
      got = await renew(a)
    } catch (e) {
      // spent by someone else (another process of magpie's), who saved the
      // new one, or is saving it: that one is used (plugins#1909)
      const newer = live && again < 3 && await theirs(getAuth, e, a, stored)
      if (newer && accountKey(newer) === accountKey(a)) return freshIn(newer, getAuth, live, again + 1)
      throw e
    }
    const next = { ...a, ...got }
    await saveRenewed(a, next, stored.refresh)
    return next
  }

  // relogin is the account to ask again with once Qoder refused the job
  // token refused (a chat's 401/403 "Login expired"), or undefined to say
  // the refusal as it is. Under the lock, as fresh: the sign-in as saved
  // now (another request, magpie's auth.refresh or another process may
  // have renewed it meanwhile, and then that is what is used, with no
  // refresh), else the job token renewed once and saved. Qoder has been
  // seen to refuse a job token it had put down as a day away for minutes
  // before magpie renewed it (plugins#474), and a request then failed
  // until the renewal came. A token this process renewed only minutes ago
  // that is refused too isn't renewed again: a refusal that isn't about the
  // token's end would otherwise spend a refresh token on every request.
  // live is as for fresh.
  const relogin = (getAuth, refused, live = true) =>
    inLock((held) => locked(getAuth, async (stored) => {
      if (stored?.type !== "oauth" || !stored.access || !stored.uid) throw new SignInGone(`${site.name}: not signed in`)
      siteOf(site, stored)
      stored = heldNewer(stored, held)
      const a = latest(await withUnsaved(stored, live))
      if (a.access !== refused) return a
      const now = Date.now()
      for (const v of spent.values()) if (v.got.access === refused && now - v.at < RELOGIN_GAP) return undefined
      let got
      try {
        got = await renew(a)
      } catch (e) {
        // spent by another process, which saved (or is saving) its renewal:
        // that one is asked with (plugins#1909)
        const newer = live ? await theirs(getAuth, e, a, stored) : undefined
        if (newer) return latest(newer)
        throw e
      }
      const next = { ...a, ...got }
      await saveRenewed(a, next, stored.refresh)
      return next
    }))

  // Keys a missing model can renew a token for. An organization's private
  // keys belong to that sign-in alone, never the site's shared set.
  const served = new Set(site.models.map((m) => m.id))
  // the job tokens a renewal gave that Qoder still listed the free view for
  const stillFree = new Set()
  const readModels = async (cred) => {
    // a Lingma 1.0 domain's listing names keys its chat refuses: the IDE's own
    if (cred.lingma) return LINGMA_MODELS.map(lingmaModel)
    const s = siteOf(site, cred)
    const listing = await fetchListing(s, cred)
    // "auto" and "default" route inside Qoder and aren't one model.
    const entries = catalogEntries(listing, s).filter((m) => !["", "auto", "default"].includes(String(m?.key ?? "").trim()))
    const personal = s.enterpriseModels ? entries.filter((m) => m.source !== "organization") : entries
    if (personal.length < entries.length) organizations.add(listingKey(cred))
    // QwenWork's qwork scene carries its whole catalog, disabled too.
    const l = entries.filter((m) => s.listAllModels || m.enable).map((m) => modelInfo(m, s))
    // A missing personal key (e.g. a saved pick from the bundled list)
    // is normal for an Enterprise seat. Renew only for subscription
    // models explicitly listed off on a mixed account.
    l.renewMissing = !s.enterpriseModels || (personal.length > 0 && personal.length === entries.length)
    // Only the subscription models say whether credits are gone or a
    // stale job token has left the account with just the free models.
    l.off = new Set()
    for (const m of personal) {
      served.add(m.key)
      if (!m.enable) l.off.add(m.key)
    }
    if (!s.modelScene) l.freeView = freeView(personal, s)
    return l
  }
  // Commit only a confirmed catalog. A free view can be provisional until
  // a second read with the renewed token, both here and in a chat. Don't
  // revive a catalog retired by a renewal while the read was in flight.
  const rememberModels = (cred, ms) => {
    const key = listingKey(cred)
    if (!site.enterpriseModels || listingKey(latest(cred)) === key) listings.set(key, ms)
    return ms
  }
  const models = async (cred) => listings.get(listingKey(cred)) ?? rememberModels(cred, await readModels(cred))

  // deviceToken is a device token newer than the one Qoder just refused:
  // the one saved since, else a rotated one, saved.
  const deviceToken = (getAuth, attempted) =>
    inLock((held) => locked(getAuth, async (current) => {
      const stored = heldNewer(current, held)
      const a = latest(await withUnsaved(stored, true))
      if (a?.deviceToken !== attempted) return a?.deviceToken
      let dt
      try {
        dt = await refreshDevice(siteOf(site, a), a.deviceRefresh, !!a.deviceChat, a)
      } catch (e) {
        // spent by another process, which saved (or is saving) the device
        // pair it got: that one is used (plugins#1909)
        if (!e?.refused) throw e
        const newer = await storedNewer(getAuth, (n) => !!n.deviceRefresh && n.deviceRefresh !== a.deviceRefresh && n.deviceRefresh !== stored?.deviceRefresh)
        if (newer) return latest(newer).deviceToken
        throw e
      }
      const next = { ...a, deviceToken: dt.token, deviceRefresh: dt.refresh }
      // the pair it spent was the chat pair too
      if (a.deviceChat) Object.assign(next, spend(a.refresh, { access: dt.token, refresh: dt.refresh, expires: dt.expires, deviceToken: dt.token, deviceRefresh: dt.refresh }))
      await save(next, a.deviceChat ? stored?.refresh : stored?.deviceRefresh)
      return dt.token
    }))

  // spareFree has the credit windows not count the models that cost none
  // (notModels): Qoder's own docs say "When Credits run out, you can
  // continue using free basic models, subject to daily and monthly limits"
  // (docs.qoder.com/Credits; the zh page the same: "Credits 用尽后，仍可使用
  // 免费基础模型"). Counted, a plan used up (or a free account's "0 credits
  // left") put the account last for Qwen3.8-Flash and DeepSeek-Flash too,
  // which it still serves (coeo91 on Discord). Free is the listing's own
  // price (freeOf: 0×, not a discount's 0 for a while). A listing that can't
  // be read leaves every model counted, as before. Qoder and Qoder CN only:
  // QwenWork reads its usage elsewhere and says nothing of free models.
  const spareFree = async (cred, out) => {
    if (!out?.windows?.length) return out
    let free = []
    try {
      free = (await models(cred)).filter((m) => m.free).map((m) => m.key)
    } catch {}
    if (free.length) for (const w of out.windows) w.notModels = free
    return out
  }

  // usage is the account's allowance, magpie's own hook. signIn is what the read means for the sign-in, as the built-in's did:
  // a refused job refresh marks it, a renewed one clears it, and nothing
  // else does — not a clean read, nor a refused device token, which serves
  // only the account pages
  const usage = async (getAuth) => {
    let signIn = "kept"
    try {
      const cred = await fresh(getAuth)
      if (renewed(cred)) signIn = "renewed"
      // the card's name: magpie takes usage's `user` for it and never as a key
      const who = cred?.cardName ? { user: cred.cardName } : {}
      // a Lingma 1.0 domain serves no usage read that was found
      if (cred.lingma) return { windows: [], signIn, ...who }
      // a site with its own usage path (QwenWork's account-context, signed
      // like any other call and answered with its own envelope) is read
      // there; a 401 rotates the device token once, as the qoder path does
      if (site.usagePath) {
        const read = async (token, path = site.usagePath) => {
          const s = siteOf(site, cred)
          const res = await fetch(`${s.openapi}${path}`, {
            headers: { Accept: "application/json", ...(s.clientHeaders?.() ?? {}), Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(20_000),
          })
          if (res.status !== 200) throw new UsageStatus(res.status)
          return res.json()
        }
        let env
        let token = cred.deviceToken ?? cred.access
        try {
          env = await read(token)
        } catch (e) {
          if (!(e instanceof UsageStatus) || (e.status !== 401 && e.status !== 403)) throw e
          if (!cred.deviceToken) throw e
          token = await deviceToken(getAuth, cred.deviceToken)
          env = await read(token)
        }
        // the pools behind the balance, as the client asks for a personal
        // account's; a failed read leaves the balance without them
        let wallets
        const ctxUser = (env?.data ?? env)?.user
        if (site.walletsPath && ctxUser?.is_biz !== true && ctxUser?.isBiz !== true) {
          try { wallets = await read(token, site.walletsPath) } catch {}
        }
        return { ...(site.parseUsage ? site.parseUsage(env, wallets) : { windows: [] }), signIn, ...who }
      }
      const { env, token, site: s } = await usageEnv(getAuth, cred)
      const quota = env.displayMode === "enterprise" ? await fetchEnterpriseQuota(s, cred, token) : undefined
      const out = await spareFree(cred, parseUsage(env, quota))
      // The plan shown beside the quotas: the usage envelope's `userType` is
      // not the plan (plugins#1926, #3247: qoder.com says personal_standard
      // for a paid personal_lite account, and Qoder desktop's own read of
      // that page says "invalid"), so the plan page names it, as
      // #3246 made the check-in do. An Enterprise card names its plan itself
      // and is left as it was. A plan page that can't be read leaves the
      // envelope's word: the quotas are still what they read.
      if (out.plan !== undefined && env.displayMode !== "enterprise") {
        const plan = await planOf(cred, s, token)
        if (plan) out.plan = plan === FREE_PLAN ? "Free" : plan
      }
      return { ...out, signIn, ...who }
    } catch (e) {
      return { error: e?.message ?? String(e), signIn: e?.expired ? "expired" : signIn }
    }
  }

  // accountRead reads an account page with the device token; a refused one
  // is rotated once and the page asked again. A PAT sign-in uses its
  // exchanged job token instead, with no device pair to rotate.
  const accountRead = async (getAuth, cred, read) => {
    if (cred.patAuth && !cred.deviceToken) return read(cred.access)
    try {
      return await read(cred.deviceToken)
    } catch (e) {
      if (!(e instanceof UsageStatus) || (e.status !== 401 && e.status !== 403)) throw e
      return read(await deviceToken(getAuth, cred.deviceToken))
    }
  }

  // The token that read the envelope also reads the Enterprise quota. A
  // refused device token is rotated once. A PAT sign-in uses its exchanged
  // job token instead, with no device pair to rotate.
  const usageEnv = async (getAuth, cred) => {
    const s = siteOf(site, cred)
    const read = async (token) => ({ env: await fetchUsage(s, token), token, site: s })
    return accountRead(getAuth, cred, read)
  }

  // plans are the plan each sign-in is on, as the plan page names it. The
  // usage read runs often and a plan changes when the account's subscription
  // does, so an hour of not asking again is the point of the map — as
  // cursor's GetPlanInfo cache is (packages/cursor/index.mjs:594 and
  // PLAN_TTL there). A sign-in renewed keeps its device token and its entry;
  // one signed in again has another device token, so its plan is asked
  // again, not carried over from the sign-in that ended.
  const plans = new Map()
  const PLAN_TTL = 60 * 60 * 1000
  const PLAN_RETRY = 10 * 60 * 1000

  // planOf is the plan the page names, "" when it names none: a plan read
  // for this sign-in before its age is kept, as it beats no word at all. It
  // is asked with the token that just read the quotas, so a refusal is the
  // page's and rotates no device token, and only for a few seconds, as the
  // quotas wait for it. One that gave no plan is asked again in ten minutes,
  // not at the next usage read.
  const planOf = async (cred, s, token) => {
    const key = `${cred.uid}|${cred.deviceToken || cred.access || ""}`
    const had = plans.get(key)
    if (had && Date.now() < had.until) return had.plan
    let plan = ""
    try {
      plan = planType(await fetchPlan(s, token, 5_000))
    } catch {}
    const until = Date.now() + (plan ? PLAN_TTL : PLAN_RETRY)
    plan ||= had?.plan ?? ""
    plans.set(key, { until, plan })
    while (plans.size > 32) plans.delete(plans.keys().next().value)
    return plan
  }

  // creditsSpent is the credits the account has used of what it has
  // ("800 / 800 credits") when its usage says none are left (spentOf), and
  // "" when some are, or when it can't be read. Qoder and Qoder CN only:
  // QwenWork reads its usage elsewhere. A PAT account's is read on its job
  // token, as usage reads it.
  const creditsSpent = async (getAuth) => {
    if (site.usagePath) return ""
    try {
      const cred = await fresh(getAuth)
      if (cred.lingma) return ""
      return spentOf((await usageEnv(getAuth, cred)).env)
    } catch {
      return ""
    }
  }

  // onFreePlan: the account is on the free plan. Asked only once a
  // check-in has found no daily credits to claim, to say why; false when
  // the site has no such rule or no plan can be read, which leaves the
  // reason as it was. The plan endpoint names the plan itself (fetchPlan);
  // the usage envelope's userType is taken only when that page can't be
  // read, as it can say personal_standard for a paid account.
  const onFreePlan = async (getAuth, cred) => {
    if (!site.freeCredits || site.usagePath) return false
    try {
      if (cred.lingma) return false
      const s = siteOf(site, cred)
      let plan = ""
      try {
        plan = planType(await accountRead(getAuth, cred, (token) => fetchPlan(s, token)))
      } catch {}
      if (plan) return plan === FREE_PLAN
      return freePlan((await usageEnv(getAuth, cred)).env)
    } catch {
      return false
    }
  }
  // unclaimed is the check-in's answer when there was nothing to claim for
  // the reason given (outcome, message), unless the account is on the free
  // plan: then that is the reason, an answer for the day
  const unclaimed = async (getAuth, cred, outcome, message) =>
    (await onFreePlan(getAuth, cred)) ? { outcome: "ineligible", message: freeNoCredits(site) } : { outcome, message }

  // campaign is a campaigns page (the daily check-in) asked as the account:
  // a refused device token is rotated once, as usage does, and asked again
  const campaign = async (getAuth, input, url, init) => {
    const body = await bodyText(input, init)
    let cred
    try {
      cred = await fresh(getAuth)
      url = campaignTarget(site, siteOf(site, cred), url)
    } catch (e) {
      return signedInError(e)
    }
    if (!url) return errorResponse({ status: 404, message: "only chat completions are served" })
    const method = String(init.method ?? input?.method ?? "GET").toUpperCase()
    try {
      const { machine } = await campaignIdentity(cred.uid)
      // A PAT account has no device token: its job token signs the campaigns
      // pages too, as it does the usage read. Nothing is rotated on that
      // path — the refusal is the answer.
      const patToken = cred.patAuth && !cred.deviceToken
      const token = patToken ? cred.access : cred.deviceToken
      let res = await campaignCall(url, method, body, token, machine, init.signal)
      if (!patToken && (res.status === 401 || res.status === 403))
        res = await campaignCall(url, method, body, await deviceToken(getAuth, cred.deviceToken), machine, init.signal)
      return signed(res, renewed(cred))
    } catch (e) {
      if (e?.expired) return signedInError(e)
      return errorResponse({ status: 502, message: e?.message ?? String(e) })
    }
  }

  // checkin claims the daily credits through the same campaigns page as
  // Qoder's client. A campaign already claimed is done; one not available
  // is inactive, never an error that magpie would retry all day.
  const checkin = async (getAuth) => {
    let cred
    try {
      if ((await getAuth())?.lingma) return { outcome: "inactive", message: "a Lingma 1.0 dedicated domain has no daily credits" }
      cred = await fresh(getAuth)
    } catch (e) {
      return { outcome: "failed", message: e?.message ?? String(e), ...(e?.expired ? { signIn: "expired" } : {}) }
    }
    const base = campaignTarget(site, siteOf(site, cred), site.openapi + CAMPAIGNS)
    if (!base) return { outcome: "inactive", message: "no campaigns page for this account" }
    try {
      const { machine, unread } = await campaignIdentity(cred.uid)
      // A PAT account has no device token: the campaigns pages take the job
      // token the exchange gave, as the usage endpoint does. A live Qoder CN
      // PAT account answered 200 to the list and CLAIMED to a claim, so the
      // check-in works there as it does on a device-token account. That path
      // has no second token to rotate, so a refusal is the answer.
      const patToken = cred.patAuth && !cred.deviceToken ? cred.access : ""
      const call = async (url, method, body) => {
        let res = await campaignCall(url, method, body, patToken || cred.deviceToken, machine)
        if (patToken) return res
        if (res.status === 401 || res.status === 403) {
          const token = await deviceToken(getAuth, cred.deviceToken)
          const current = latest(await getAuth())
          cred = { ...current, deviceToken: token }
          res = await campaignCall(url, method, body, token, machine)
        }
        return res
      }
      const listRes = await call(base, "GET")
      let list = {}
      let listRaw = ""
      try {
        listRaw = await listRes.text()
        list = JSON.parse(listRaw) ?? {}
      } catch {
        return { outcome: "failed", message: `campaigns: unreadable reply ${listRaw.trim().slice(0, 120) || "(empty)"}` }
      }
      if (listRes.status !== 200) return { outcome: "failed", message: `campaigns: HTTP ${listRes.status}` }
      const now = Date.now()
      const active = (c) => (at(c.startAt) ?? -Infinity) <= now && now < (at(c.endAt) ?? Infinity)
      const campaigns = (Array.isArray(list.campaigns) ? list.campaigns : []).filter((x) => x?.actionType === "CLAIM_BENEFIT")
      const campaign = campaigns.find((x) => x.claimStatus === "CLAIMABLE")
      if (!campaign) {
        const done = campaigns.find((x) => x.claimStatus === "CLAIMED" && active(x))
        if (done) {
          const amount = Number(done.benefit?.amount)
          return { outcome: "done", ...(Number.isFinite(amount) && amount > 0 ? { credit: amount } : {}), ...askAgain(nextOpens(done)) }
        }
        // the next day's credits open at a time the list says: ask then,
        // not half an hour later. A free account is listed the campaign and
        // never offered it (plugins#1926, onezion12344: "today's credits
        // aren't offered yet" on a Free card, retried all day), so once no
        // campaign listed is still to start, the plan is the reason. One
        // yet to start (before 10:00 Beijing) is waited for whatever the
        // plan: a Qoder CN membership card may read as free.
        if (campaigns.length) {
          const next = Math.min(...campaigns.flatMap((c) => [at(c.startAt), nextOpens(c)]).filter((t) => t > now))
          const notYet = { outcome: "failed", message: "campaigns: today's credits aren't offered yet", ...askAgain(next) }
          if (campaigns.some((c) => at(c.startAt) > now)) return notYet
          return (await onFreePlan(getAuth, cred)) ? { outcome: "ineligible", message: freeNoCredits(site) } : notYet
        }
        // Asked without Qoder CN's identity and offered nothing: what an
        // international list says to a request without one, so say why
        // (no Qoder CN on this machine) or ask again (it didn't answer).
        // A free account gets none on any device since 2026-11-19
        // (plugins#1926), so that is said instead, and when the helper
        // couldn't be read too: no identity would bring them.
        if (unread instanceof RuntimeMissing) return unclaimed(getAuth, cred, "ineligible", unread.message)
        if (unread) return unclaimed(getAuth, cred, "failed", unread.message)
        // Asked with this machine's own identity and still offered nothing:
        // Qoder decides per device (plugins#304, a Linux CLI identity was
        // offered none while the same account's desktop identity was), so
        // say that much, and where the credits can still be claimed, unless
        // the account is free.
        return unclaimed(getAuth, cred, "inactive", noCampaign(site.name))
      }
      const claimRes = await call(base.replace(/\/$/, "") + "/" + encodeURIComponent(campaign.campaignId) + "/claim", "POST", "{}")
      let claim = {}
      let claimRaw = ""
      try {
        claimRaw = await claimRes.text()
        claim = JSON.parse(claimRaw) ?? {}
      } catch {
        return { outcome: "failed", message: `claim: unreadable reply ${claimRaw.trim().slice(0, 120) || "(empty)"}` }
      }
      const said = claim?.status ?? claim?.data?.status
      if (claimRes.status !== 200) return { outcome: "failed", message: `claim: HTTP ${claimRes.status}` }
      if (said === "CLAIMED") {
        const amount = Number(claim?.benefit?.amount ?? claim?.data?.benefit?.amount ?? campaign.benefit?.amount)
        return { outcome: "claimed", ...(Number.isFinite(amount) && amount > 0 ? { credit: amount } : {}), ...askAgain(nextOpens(campaign)) }
      }
      return { outcome: "failed", message: `claim: ${said || "unknown answer"}` }
    } catch (e) {
      // no Qoder on this machine: an answer for the day, not a failure
      // magpie would ask again every 30 minutes (plugins#304); on a free
      // account, installing Qoder wouldn't bring them either (plugins#1926)
      if (e instanceof RuntimeMissing) return unclaimed(getAuth, cred, "ineligible", e.message)
      return { outcome: "failed", message: e?.message ?? String(e), ...(e?.expired ? { signIn: "expired" } : {}) }
    }
  }

  const signedInError = (e) =>
    errorResponse({
      status: e instanceof SignInGone ? 401 : 502,
      message: String(e?.message ?? e).replace(new RegExp(`^${site.name}: `), ""),
      signIn: e?.expired ? "expired" : undefined,
    })

  // ask is the answer to a chat completion on the live account cred.
  // asked is what ask asked with: the account it ended on, which a refused
  // job token's renewal (relogin, given getAuth) changes.
  const ask = async (chat, cred, init, named = "", fallback = false, getAuth, asked = {}) => {
    asked.cred = cred
    let m
    let relogged = false
    let renamed = false
    let reclamped = false
    let mended = 0
    // paid: Qoder asked to confirm paying with Credits (145/146) and the
    // user's switch says yes, so the request goes once more with
    // Cosy-Paid-Confirmed, and its queue resends with it too
    let paid = false
    const listed = (ms) => ms.find((x) => x.key === chat.model)
    // A different sign-in may have replaced this one while the request
    // was in flight. Never replay this conversation into that account.
    const switched = (next) => site.enterpriseModels && listingKey(next) !== listingKey(cred)
    const changedAccount = () => errorResponse({ status: 409, message: "the Qoder account or organization changed; refresh the model list and select a model again" })
    try {
      const cached = await models(cred)
      let ms = cached
      m = listed(cached)
      if (!m) {
        ms = await readModels(cred)
        m = listed(ms)
      }
      // A model Qoder serves that the account's listing leaves out, or has
      // off, on a job token Qoder no longer honours in full: the token is
      // renewed once (relogin, as for a refused chat) and the list asked
      // again. On an enterprise qoder.com account (plugins#484) the listing
      // had only the free dfmodel and qfmodel on while the job token was
      // stale, and every other model was answered 400 here, before a chat
      // could be refused and renew it. The free view can hide the entire
      // organization catalog, including a saved key on the first chat. As
      // in provider.models, check that view once, without sharing the key.
      const hidden = site.enterpriseModels && ms.freeView && !stillFree.has(cred.access)
      if (!m && getAuth && (ms.off.has(chat.model) || (ms.renewMissing && (served.has(chat.model) || hidden)))) {
        // Off because the credits are used up (plugins#880): on an
        // international personal_professional_trial account Qoder's listing
        // had dfmodel off once the 800 credits were spent, and on again
        // when the daily credits came back. That is the account's quota,
        // not the request's fault, so it is said as Qoder's own quota codes
        // are (429 usage limit reached), which a routing group fails over
        // on and rests the account for. Only a model the live listing names
        // and has off, on an account whose usage read says no credits are
        // left; a usage that can't be read says nothing, and the model goes
        // on to the renewal and the 400 below as before.
        if (ms.off.has(chat.model)) {
          const spent = await creditsSpent(getAuth)
          if (spent) {
            rememberModels(cred, ms)
            return errorResponse({
              status: 429,
              message: `usage limit reached: the account's credits are used up (${spent}), and Qoder lists "${chat.model}" off for it until they refresh`,
              signIn: "",
            })
          }
        }
        relogged = true
        const next = await relogin(getAuth, cred.access)
        if (next) {
          if (switched(next)) return changedAccount()
          cred = asked.cred = next
          ms = await readModels(cred)
          if (ms.freeView) stillFree.add(cred.access)
          m = listed(ms)
        }
      }
      if (ms !== cached) rememberModels(cred, ms)
    } catch (e) {
      if (e instanceof SignInGone || e?.expired) return signedInError(e)
      return errorResponse({ status: 502, message: e?.message ?? String(e) })
    }
    if (!m) return errorResponse({ status: 400, message: `unknown or disabled model "${chat.model}"` })
    const name = m.name?.trim()
    const servedName = name && name !== m.key ? name : chat.model
    const api = siteOf(site, cred).api
    const CHAT_URL = api + CHAT_PATH
    const task = taskOf(sessionOf(chat, named), chat)
    let body
    try {
      body = qoderBody(chat, m, named, task, siteOf(site, cred))
    } catch (e) {
      return errorResponse({ status: 400, message: e?.message ?? String(e) })
    }
    // Qoder's queue is waited out (queueWait) and the request sent again
    // under the request_set_id the queue knows, with a new request_id and
    // chat_record_id, as Qoder's client sends it (its o4i before each
    // resend). On a real qoder.com account (plugins#427) the free models
    // are queued in p3 for RESOURCE_LIMIT, about 30s at a time, and a
    // resend can be queued again before it is answered.
    const began = QUEUE.now()
    let deadline = began + QUEUE.budget
    const ask = { requestSetId: body.request_set_id, requestId: body.request_id, sessionId: body.session_id, modelKey: m.key }
    // a streamed request queued: its 200 goes to the client at once (held),
    // and what comes of the wait follows in that stream
    let held, onHeld
    let signal = init.signal
    const heard = new Promise((ok) => (onHeld = ok))
    const run = async () => {
      for (let sent = 0, waited = 0; ; sent++) {
        if (sent) {
          body.request_id = body.chat_record_id = randomUUID()
          ask.requestId = body.request_id
        }
        const wire = encodeBody(JSON.stringify(body))
        const headers = chatHeaders(CHAT_URL, cred, wire, siteOf(site, cred), m, chatIdentity(cred.uid))
        if (paid) headers[PAID_HEADER] = "true"
        // a refused call's stream is closed: Qoder keeps a 10605 stream open
        // after its one event, and a connection held open while the call is
        // waited out and sent again is one more the account holds
        const call = new AbortController()
        const callSignal = signal ? AbortSignal.any([signal, call.signal]) : call.signal
        let res, open
        let silent = false
        let pendingRead
        const hush = setTimeout(() => {
          silent = true
          call.abort()
          pendingRead?.cancel().catch(() => {})
        }, QUEUE.silent)
        try {
          res = await fetch(CHAT_URL, { method: "POST", headers, body: wire, signal: callSignal })
          if (silent)
            return errorResponse({
              status: 504,
              message: `${siteOf(site, cred).name ?? "Qoder"} sent nothing for ${Math.round(QUEUE.silent / 1000)}s after the request (no first event); the call was dropped`,
              signIn: "",
            })
          if (res.ok)
            open = await opened(
              res,
              callable(chat),
              (reader) => {
                pendingRead = reader
              },
            )
        } catch (e) {
          if (silent) {
            const who = siteOf(site, cred).name ?? "Qoder"
            return errorResponse({ status: 504, message: `${who} sent nothing for ${Math.round(QUEUE.silent / 1000)}s after the request (${res ? "no first event" : "no reply headers"}); the call was dropped`, signIn: "" })
          }
          return errorResponse({ status: 502, message: e.message })
        } finally {
          clearTimeout(hush)
          pendingRead = undefined
        }
        if (silent)
          return errorResponse({
            status: 504,
            message: `${siteOf(site, cred).name ?? "Qoder"} sent nothing for ${Math.round(QUEUE.silent / 1000)}s after the request (no first event); the call was dropped`,
            signIn: "",
          })
        const f = !res.ok ? failure(res.status, (await res.text()).slice(0, 1 << 20)) : open.first.value?.error
        if (f) call.abort()
        // a refused job token: renewed once (or the one renewed meanwhile)
        // and the request sent again, before the refusal is said
        if (f?.lapsed && getAuth && !relogged) {
          relogged = true
          let next
          try {
            next = await relogin(getAuth, cred.access)
          } catch (e) {
            return signedInError(e)
          }
          if (next) {
            if (switched(next)) return changedAccount()
            cred = asked.cred = next
            continue
          }
        }
        // Qoder asking whether to go on with the account's Credits (145,
        // 146): sent once more with Cosy-Paid-Confirmed, as Qoder's
        // Continue does, only when the user turned Continue with Credits
        // on; a second ask is the 429. Off, it is the 429 with the way on.
        if (f?.paidConfirm && !paid && paidContinue()) {
          paid = true
          continue
        }
        if (f?.paidConfirm && !paid && site.paidContinue)
          f.message += ` (Qoder ${f.paidConfirm}: going on would spend the account's Credits, which magpie does only with this provider's "Continue with Credits" switch on)`
        // a reply whose only answer was a native tool call the model never
        // named (plugins#579): nothing of it was given, so it is asked once
        // more, under a new request_id; a second one is the gateway's 502 to
        // retry or fail over
        if (f?.nameless && !renamed) {
          renamed = true
          continue
        }
        // a max_tokens above the model's ceiling: asked again once at it
        if (!reclamped && reclamp(f, body, m)) {
          reclamped = true
          continue
        }
        // a tool's $ref the model refuses: asked again with it mended, once
        // for a property of that name and once for the pointers
        if (mended < 2 && mendRefs(f, body, m)) {
          mended++
          continue
        }
        // an answered call moves its task on, as Qoder's client moves it
        if (!f) task.answered = true
        // with another account, provider or group member after this one
        // (magpie's X-Magpie-Fallback), a queued request isn't waited out:
        // its 503 goes back at once, saying the queue, and the next is asked
        if (!f?.queue) return f ? errorResponse(f) : answer(open, chat, servedName)
        // queued: the lease Qoder's queue now holds for it, let go at once
        // when the request gives up waiting, else when its task ends
        const lease = leaseOf(task, { api, cred, site: siteOf(site, cred), requestSetId: ask.requestSetId, modelKey: m.key, began: QUEUE.now() })
        const giveUp = (r) => {
          void release(task, lease)
          return r
        }
        const said = siteOf(site, cred)
        queueLog(said, ask, `queued (${QUEUED}) on send ${sent + 1}: ${queueSays(f.queue)}`)
        if (fallback) {
          queueLog(said, ask, "not waited: another candidate follows")
          return giveUp(errorResponse(f))
        }
        // the queue said it was through each time, and each resend was
        // queued again: said in the refusal, with the queue's last status,
        // so the reason is readable where the error is (plugins#1560)
        if (waited >= QUEUE.recoveries) {
          const again = `Qoder's queue let it through ${waited} times and queued each resend again; its last status: ${queueSays(ask.last)}`
          queueLog(said, ask, `the wait ends: ${again}`)
          return giveUp(errorResponse({ ...f, message: `${f.message} (${again})` }))
        }
        if (chat.stream && !held) {
          held = holdQueued(f, init.signal)
          signal = held.signal
          deadline = began + QUEUE.held
          onHeld(held.response)
        }
        try {
          if (!(await queueWait(api, cred, ask, f.queue, signal, deadline, siteOf(site, cred))))
            return giveUp(errorResponse(ask.stuck ? { ...f, message: `${f.message} (the queue hasn't moved in ${Math.round(QUEUE.stuck / 60_000)} minutes with nothing ahead)` } : f))
        } catch (e) {
          return giveUp(errorResponse({ status: 502, message: e?.message ?? String(e) }))
        }
        waited++
      }
    }
    task.inflight = (task.inflight ?? 0) + 1
    const done = run()
      .catch((e) => errorResponse({ status: 502, message: e?.message ?? String(e) }))
      .finally(() => {
        if (--task.inflight === 0 && task.ended) void release(task)
      })
    const res = await Promise.race([done, heard])
    if (res !== held?.response) return res
    held.follow(done)
    return res
  }

  // askLingma is ask for a Lingma 1.0 account: the IDE's models, signed as
  // its worker signs them, a model the domain refuses ("Model not exist",
  // said inside the stream) followed by the next, and a refused token (105)
  // asked again once with the token the IDE renewed meanwhile.
  const askLingma = async (chat, cred, init, named, getAuth, asked) => {
    asked.cred = cred
    const list = LINGMA_MODELS.map(lingmaModel)
    const want = list.find((x) => x.key === chat.model)
    if (!want) return errorResponse({ status: 400, message: `unknown model "${chat.model}"; this dedicated domain serves ${list.map((x) => x.key).join(", ")}` })
    const order = [want, ...list.filter((x) => x !== want)]
    const task = taskOf(sessionOf(chat, named), chat)
    const tools = callable(chat)
    let relogged = false
    let reclamped = false
    let mended = 0
    for (let i = 0; ; ) {
      const m = order[i]
      const s = siteOf(site, cred)
      const url = s.api + CHAT_PATH
      let body
      try {
        body = qoderBody(chat, m, named, task, s)
      } catch (e) {
        return errorResponse({ status: 400, message: e?.message ?? String(e) })
      }
      const wire = encodeBody(JSON.stringify(body))
      const call = new AbortController()
      const signal = init.signal ? AbortSignal.any([init.signal, call.signal]) : call.signal
      let res, open
      try {
        res = await fetch(url, { method: "POST", headers: lingmaHeaders(url, cred, wire, s), body: wire, signal })
        if (res.ok) open = await opened(res, tools)
      } catch (e) {
        return errorResponse({ status: 502, message: e.message })
      }
      const f = !res.ok ? failure(res.status, (await res.text()).slice(0, 1 << 20)) : open.first.value?.error
      if (f) call.abort()
      if (f && (f.lapsed || LINGMA_LAPSED.test(f.message))) {
        if (getAuth && !relogged) {
          relogged = true
          let next
          try {
            next = await relogin(getAuth, cred.access)
          } catch (e) {
            return signedInError(e)
          }
          if (next) {
            cred = asked.cred = next
            continue
          }
        }
        return errorResponse({ status: 401, message: `the sign-in lapsed — open Qoder CN IDE so it signs in again (${String(f.message).slice(0, 300)})` })
      }
      if (!reclamped && reclamp(f, body, m)) {
        reclamped = true
        continue
      }
      if (mended < 2 && mendRefs(f, body, m)) {
        mended++
        continue
      }
      if (f && LINGMA_NOT_HERE.test(f.message) && i + 1 < order.length) {
        console.warn(`qoder-cn: ${s.dedicated} doesn't serve ${m.key}; asking ${order[i + 1].key}`)
        i++
        continue
      }
      if (f) return errorResponse(f)
      task.answered = true
      return answer(open, chat, m.key === chat.model ? chat.model : m.key)
    }
  }

  return {
    // the session the request is part of, for session_id and its task
    // (#330): magpie names it here (DSH's x-deepseek-harness-session-id
    // among the agents' own), as OpenCode does, and the loader's fetch
    // reads it back. Every plugin's hook sees every provider's requests,
    // so it is put on this site's alone.
    async "chat.headers"(input, output) {
      if (input?.model?.providerID !== ID && input?.provider?.info?.id !== ID) return
      const s = namedSession(input)
      if (s) output.headers[SESSION] = s
    },
    auth: {
      provider: ID,
      // magpie's switches for the provider (#2038), read with
      // input.magpie.option at each refusal: Continue with Credits, off
      // unless the user turns it on (plugins#2332)
      options: site.paidContinue
        ? [
            {
              key: PAID_OPTION,
              label: "Continue with Credits",
              labels: { zh: "额度用完后使用 Credits 继续", "zh-TW": "額度用完後使用 Credits 繼續", ja: "上限後は Credits で続行", de: "Mit Credits fortfahren" },
              description:
                "When a model's free use for the day is spent and Qoder offers to go on with Credits (145, 146), the request is sent once more with that confirmation, as Qoder's Continue does. Later requests can spend Credits.",
              descriptions: {
                zh: "模型当日免费次数用完、Qoder 提示可消耗 Credits 继续时（145、146），带上确认再发一次这个请求，和 Qoder 的“继续”一样。之后的请求可能扣 Credits。",
                "zh-TW": "模型當日免費次數用完、Qoder 提示可消耗 Credits 繼續時（145、146），帶上確認再送一次這個請求，和 Qoder 的「繼續」一樣。之後的請求可能扣 Credits。",
                ja: "モデルの当日の無料枠を使い切り、Qoder が Credits での続行を求めたとき（145、146）、Qoder の「続行」と同じく確認を付けてリクエストをもう一度送ります。以降のリクエストで Credits を消費することがあります。",
                de: "Ist die freie Nutzung eines Modells für heute aufgebraucht und bietet Qoder an, mit Credits weiterzumachen (145, 146), wird die Anfrage wie mit Qoders „Fortfahren“ mit dieser Bestätigung noch einmal gesendet. Spätere Anfragen können Credits verbrauchen.",
              },
              confirm: "Requests past a model's free daily use will spend the account's Credits, at the price Qoder states, without asking each time.",
              confirms: {
                zh: "模型当日免费次数用完后，请求会按 Qoder 说明的价格扣这个账号的 Credits，不再逐次询问。",
                "zh-TW": "模型當日免費次數用完後，請求會按 Qoder 說明的價格扣這個帳號的 Credits，不再逐次詢問。",
                ja: "モデルの当日の無料枠を超えたリクエストは、毎回確認せずに Qoder が示す価格でこのアカウントの Credits を消費します。",
                de: "Anfragen über die freie Tagesnutzung eines Modells hinaus verbrauchen ohne Rückfrage die Credits des Kontos, zu dem Preis, den Qoder nennt.",
              },
              default: false,
            },
          ]
        : undefined,
      // magpie renews the chat token RENEW_LEAD before its end, once for
      // the account, before its requests, models and usage ask for it; the
      // check before each request (REFRESH_LEAD) stays for OpenCode, which
      // doesn't call this. The device token of a job-token account has no
      // end on record: usage rotates it once Qoder refuses it, as before.
      refreshLead: RENEW_LEAD,
      rotating: true,
      async refresh(auth) {
        // a Lingma 1.0 account: the IDE's newer token, when it has one;
        // nothing when it hasn't yet (fresh says so once it is needed)
        if (auth?.type === "oauth" && auth.lingma && auth.access && auth.uid) {
          const a = latest(auth)
          const next = await lingmaRenew(siteOf(site, a), a).catch(() => undefined)
          return next ? changed(auth, { ...a, ...next }) : undefined
        }
        if (auth?.type !== "oauth" || !auth.access || !auth.uid || !String(auth.refresh ?? "").trim()) return undefined
        const out = await locked(() => auth, async () => {
          // a request renewed it meanwhile (or magpie hasn't saved this
          // hook's last answer, or the request's save failed): what that
          // gave, not a second refresh
          const a = latest(await withUnsaved(auth, false))
          if (a.access !== auth.access && a.expires - Date.now() > RENEW_LEAD) return changed(auth, a)
          let got
          try {
            got = await renew(a, true)
          } catch (e) {
            if (e?.expired) throw Object.assign(new Error(e.message), { signIn: "expired" })
            throw e
          }
          const fields = changed(auth, { ...a, ...got })
          if (got.phoneLabel) fields.phoneLabel = got.phoneLabel
          if (got.cardName) fields.cardName = got.cardName
          return fields
        })
        // handed to magpie, which saves what this gives (plugins#1909)
        unsaved.delete(auth.refresh)
        if (auth.deviceRefresh) unsaved.delete(auth.deviceRefresh)
        return out
      },
      async loader(getAuth) {
        const a = await getAuth()
        if (a?.type !== "oauth") return {}
        let base = site
        try {
          base = siteOf(site, a)
        } catch {} // its requests say so
        return {
          baseURL: base.api,
          apiKey: "qoder",
          // every chat completion written as Qoder's own request
          async fetch(input, init = {}) {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            if (campaignPage(site, url) || campaignPage(base, url)) return campaign(getAuth, input, url, init)
            if (!/\/chat\/completions$/.test(new URL(url).pathname))
              return errorResponse({ status: 404, message: "only chat completions are served" })
            let chat
            try {
              chat = JSON.parse(await bodyText(input, init))
            } catch {
              return errorResponse({ status: 400, message: "a request that isn't JSON" })
            }
            // a json_schema answer asked as Qoder's client asks it (plugins#1854)
            chat = formatted(chat)
            let cred
            try {
              cred = await fresh(getAuth)
            } catch (e) {
              return signedInError(e)
            }
            const h = new Headers(input instanceof Request ? input.headers : undefined)
            new Headers(init.headers ?? {}).forEach((v, k) => h.set(k, v))
            const asked = {}
            const named = h.get(SESSION)?.trim().slice(0, 128) ?? ""
            const res = cred.lingma ? await askLingma(chat, cred, init, named, getAuth, asked) : await ask(chat, cred, init, named, h.get(FALLBACK) === "1", getAuth, asked)
            return signed(res, renewed(cred) || (asked.cred !== cred && renewed(asked.cred)))
          },
        }
      },
      methods: [
        { type: "oauth", label: `Sign in with ${site.name}`, authorize: () => deviceSignIn(site) },
        // PAT sign-in: exchange a Personal Access Token for a job token,
        // bypassing the OAuth device flow. PATs last up to 1 year.
        // Offered on both sites: Qoder CN's /api/v1/jobToken/exchange takes
        // a PAT too (verified: HTTP 200 and a jt- token), and that job token
        // signs the model list and chat calls with the COSY envelope as on
        // qoder.com, so the exchange gives a token the chat endpoint accepts.
        // A site that serves no exchange path (QwenWork) sets pat: false.
        ...(site.pat === false
          ? []
          : [{
          type: "oauth",
          label: `Sign in with ${site.name} PAT`,
          prompts: [
            {
              type: "password",
              key: "pat",
              message: `Your ${site.name} Personal Access Token (from ${site.web}/account/integrations)`,
              placeholder: "pt-...",
              validate: (v) => (String(v ?? "").trim().startsWith("pt-") ? undefined : "PAT must start with pt-"),
            },
          ],
          authorize: (inputs) => {
            const pat = String(inputs?.pat ?? "").trim()
            if (!pat) throw new Error("enter your Personal Access Token")
            return {
              url: `${site.web}/account/integrations`,
              instructions: `Create a PAT at ${site.web}/account/integrations if you don't have one`,
              method: "auto",
              async callback() {
                return patSignIn(site, pat)
              },
            }
          },
          }]),
        // an enterprise VPC instance (Qoder CN), a method of its own so
        // that the sign-in above asks nothing new
        ...(site.vpcDomain
          ? [
              {
                type: "oauth",
                label: `Sign in with ${site.name} Enterprise (VPC)`,
                prompts: [
                  {
                    type: "text",
                    key: "vpc",
                    message: `Your enterprise's VPC instance: its name, or its address (<instance>.${site.vpcDomain})`,
                    placeholder: `acme or acme.${site.vpcDomain}`,
                    validate: (v) => (vpcInstance(v, site.vpcDomain) ? undefined : `Not a VPC instance: enter its name (letters, digits, -) or https://<instance>.${site.vpcDomain}`),
                  },
                ],
                authorize: (inputs) => {
                  const s = vpcSite(site, inputs?.vpc)
                  if (!s) throw new Error(`Not a VPC instance: ${String(inputs?.vpc ?? "").slice(0, 100)}`)
                  return deviceSignIn(s)
                },
              },
              // an enterprise dedicated domain (企业版专属域), as Qoder IDE's
              // settings take one: any https host, e.g. <corp>.rdc.aliyuncs.com
              {
                type: "oauth",
                label: `Sign in with ${site.name} Enterprise dedicated domain (企业版专属域)`,
                prompts: [
                  {
                    type: "text",
                    key: "dedicated",
                    message: "Your enterprise's dedicated domain, as set in Qoder IDE (企业版专属域地址)",
                    placeholder: "your-corp.rdc.aliyuncs.com or https://your-corp.rdc.aliyuncs.com",
                    validate: (v) => (dedicatedOrigin(v) ? undefined : "Not a dedicated domain: enter its host or https:// address"),
                  },
                ],
                authorize: (inputs) => dedicatedSignIn(site, inputs?.dedicated),
              },
            ]
          : []),
      ],
      usage,
      // the daily check-in reads the vendor's desktop device identity and
      // posts it to the campaign endpoint: a site without one (QwenWork)
      // sets checkin: false and gets none
      ...(site.checkin === false ? {} : { checkin }),
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: site.name,
        npm: CHAT,
        api: site.api,
        ...was,
        models: { ...Object.fromEntries(site.models.map((m) => [m.id, configModel(m)])), ...(was.models ?? {}) },
      }
    },
    // the account's own list, as Qoder's client asks it
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "oauth") return provider.models
        let cred = auth
        let ms
        let fellBack = false
        try {
          cred = await fresh(async () => auth, false)
          if (renewals.has(cred)) unsaid.add(listingKey(cred))
          ms = await readModels(cred)
          // The free view (freeView) on a job token is what Qoder lists for
          // a token it no longer takes in full: the token is renewed once,
          // as a chat for a model the list has off renews it (plugins#484),
          // and the list read again. Without it the account's list is the
          // free model alone, and magpie's agents see only that one (Qoder
          // CN, star21321321124_93024 on Discord, 2026-11-01). A token the
          // free view came back on after a renewal is not renewed again for
          // it: that account lists only the free models.
          if (ms.freeView && !stillFree.has(cred.access)) {
            let next
            try {
              next = await relogin(async () => auth, cred.access, false)
            } catch (e) {
              if (e?.expired || (site.enterpriseModels && listings.has(listingKey(cred)))) throw e
            }
            // a renewal that gave the same token back renewed nothing: the
            // free view is that account's list, as for a renewed token
            if (next && next.access === cred.access) stillFree.add(cred.access)
            else if (next) {
              if (renewals.has(next)) unsaid.add(listingKey(next))
              cred = next
              ms = await readModels(cred)
              if (ms.freeView) stillFree.add(cred.access)
            }
          }
          rememberModels(cred, ms)
        } catch (e) {
          if (e?.expired) throw Object.assign(new Error(e.message), { signIn: "expired" })
          // Keep this sign-in's last good catalog through an outage. The
          // personal defaults may share labels but none of its keys.
          ms = site.enterpriseModels && listings.get(listingKey(cred))
          if (!ms) return provider.models
          fellBack = true
        }
        if (!ms.length && !emptyIsOwn(cred)) return provider.models
        const s = siteOf(site, cred)
        const out = Object.fromEntries(
          ms.map((m) => [m.key, runtimeModel(s, { id: m.key, name: m.name, context: m.context, images: m.images, efforts: m.thinks ? m.efforts : [], free: m.free, rate: m.rate, rateWas: m.rateWas })]),
        )
        if (fellBack) out[Symbol.for("magpie.fellBack")] = true
        return out
      },
    },
  }
}

export const QoderAuthPlugin = makePlugin(SITES.qoder)
export const QoderCNAuthPlugin = makePlugin(SITES["qoder-cn"])
export const QoderTeamAuthPlugin = makePlugin(SITES["qoder-team"])
export const QwenWorkAuthPlugin = makePlugin(SITES.qwenwork)
export const QwenWorkIntlAuthPlugin = makePlugin(SITES["qwenwork-intl"])

// enterpriseDomain reads what the user entered as their enterprise's
// address, as the desktop client's enterprise mode reads its endpoint
// override: a bare host, or an https:// address with no path. Loopback- and
// intranet-looking names are refused too. Anything else names none.
function enterpriseDomain(input) {
  let e = String(input ?? "").trim().toLowerCase()
  if (!e) return undefined
  if (/^[a-z][a-z\d+.-]*:\/\//.test(e)) {
    let u
    try { u = new URL(e) } catch { return undefined }
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash || (u.pathname !== "" && u.pathname !== "/")) return undefined
    if (e.endsWith("/")) e = e.slice(0, -1)
    if (u.hostname + "" !== e.slice("https://".length)) return undefined
    e = u.hostname
  }
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(e)) return undefined // a bare IP is not a domain
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/.test(e)) return undefined // loopback / intranet suffixes
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(e)) return undefined
  return e
}

// The enterprise flagship's sign-in: the same device flow against the
// enterprise's own host, which it asks for (QWENWORK_ENT_DOMAIN presets it),
// with no redirect_uri — the flagship's /device/selectAccounts refuses one.
export async function QwenWorkEnterpriseAuthPlugin({ client }) {
  const base = SITES["qwenwork-enterprise"]
  const preset = enterpriseDomain(process.env.QWENWORK_ENT_DOMAIN ?? "")
  const siteFor = (domain) => ({ ...base, web: `https://${domain}`, openapi: `https://${domain}`, api: `https://${domain}`, redirect: "", enterpriseDomain: domain, vpc: domain })
  const plugin = await makePlugin(base)({ client })
  plugin.auth.methods.splice(0, plugin.auth.methods.length, {
    type: "oauth",
    label: preset ? `Sign in with ${base.name} (${preset})` : `Sign in with ${base.name}（输入企业域名）`,
    prompts: preset ? [] : [
      {
        type: "text",
        key: "domain",
        message: "你企业的千问办公旗舰版域名（企业管理后台地址栏的域名，如 your-company.vpc.qwenwork.cn）",
        placeholder: "your-company.vpc.qwenwork.cn 或 https://your-company.vpc.qwenwork.cn",
        validate: (v) => (enterpriseDomain(v) ? undefined : "请输入企业域名（或 https:// 开头的完整地址），不要带路径"),
      },
    ],
    authorize: (inputs) => {
      const domain = preset || enterpriseDomain(inputs?.domain)
      if (!domain) throw new Error("请输入企业域名（或设置 QWENWORK_ENT_DOMAIN 环境变量）")
      return deviceSignIn(siteFor(domain))
    },
  })
  return plugin
}

// for another service on this same protocol (QwenWork ships one): the
// plugin factory and its pieces, a site built as SITES' entries are (see
// the site fields those hooks read — modelScene, listAllModels, clientType,
// businessProduct, sessionType, systemPrompt, userInfoPath, normalizeUser,
// deviceOnly, deviceRefreshTarget, rsaKey, cosyVersion, fallbackModels and
// the vpcDomain branch of siteOf), and the openapi fetch.
export const protocol = { makePlugin, deviceSignIn, openapi, siteOf }

// for tests
export const _internal = { settleMs: SETTLE_MS, spentOf, OUTPUT_CAPS, LEARNED_CAPS, outputCap, fetchListing, accountIdentity, deviceRefreshBody, refreshDevice, qwenworkClientHeaders, freeView, maskPhone, phoneLabelOf, realEmailOf, orgOf, teamOf, cardNameOf, chatHeaders, machineOS, machineHostname, cosyHeaders, typedUnions, resolvedRefs, saidRefNames, REFLESS, REFNAMES, Splitter, campaignRuntime, campaignMachine, runtimeSpawnSpec, RUNTIMES, campaignPage, campaignTarget, vpcInstance, vpcSite, dedicatedOrigin, dedicatedHost, dedicatedSite, lingmaRoots, lingmaDecode, lingmaSite, lingmaHeaders, LINGMA_MODELS, parseUsage, packageTitle, gfmt, when, failure, modelInfo, qoderBody, formatted, formatLine, formatAnswer, FORMAT_TOOL, answer, asAgentSDK, harnessComma, neutralKimi, nameAlone, qoderMessages, kimiModel, cacheMarked, sessionOf, namedSession, taskOf, TASKS, TASK_MAX, TASK_IDLE, SESSION, SITES, decodeBody, events, QUEUE, queueState, queueReady }
