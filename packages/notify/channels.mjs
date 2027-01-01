// Where a notification goes. Each channel is one HTTPS POST to a service
// the user chose, with their own topic, key or webhook; nothing is sent
// anywhere else. send() never throws: it answers { ok, status?, error? }.
import { createHmac } from "node:crypto"
import { connect as netConnect, isIP } from "node:net"
import { connect as tlsConnect } from "node:tls"

const TIMEOUT = 10_000

// A failed fetch or a refusal body can echo the endpoint back; webhook URLs,
// query credentials, tokens in paths and secrets in headers or bodies are all
// credentials, so they never ride an error string. Three layers, each testable:
//  1. the channel's own configured secrets (token, key, webhook URL, header
//     values…) are replaced literally, wherever they appear;
//  2. hard credential keys (authorization, appToken, pushkey, …) are masked by
//     shape, quoted JSON keys included;
//  3. soft keys (token, key, uid, user) also appear in human prose (Pushover
//     answers errors.token with a sentence), so their quoted JSON values are
//     masked by shape only when they look like a token: no whitespace.
const HARD = "authorization|x-gotify-key|access[_-]?token|app[_-]?token|appToken|push[_-]?key|pushKey|api[_-]?key|device[_-]?key|secret|password|sign"
const SOFT = "token|key|uid|user"
const SECRET_FIELDS = ["token", "key", "appToken", "app_token", "pushKey", "pushkey", "secret", "pass", "password", "uid", "user"]

function channelSecrets(c) {
  const out = new Set()
  const add = (v, min = 4) => { if (typeof v === "string") { const s = v.trim(); if (s.length >= min) out.add(s) } }
  if (!c || typeof c !== "object") return []
  for (const k of SECRET_FIELDS) add(c[k])
  if (c.headers && typeof c.headers === "object") for (const v of Object.values(c.headers)) add(v)
  for (const k of ["url", "webhook"]) {
    const u = c[k]
    if (typeof u !== "string" || !u) continue
    add(u)
    try {
      const p = new URL(u)
      // long path segments only: "hook" or "message" in a sentence is not a secret
      for (const seg of p.pathname.split("/")) add(seg, 8)
      for (const v of p.searchParams.values()) add(v)
      add(p.username); add(p.password)
    } catch {}
  }
  // a server URL may carry userinfo or query credentials (e.g. OneBot's access_token)
  if (typeof c.server === "string") {
    try {
      const p = new URL(c.server)
      add(p.username); add(p.password)
      for (const v of p.searchParams.values()) add(v)
    } catch {}
  }
  // SMTP AUTH LOGIN sends the user and password base64-encoded: a reply that
  // echoes them must not expose either form
  if (c.type === "smtp") {
    for (const k of ["user", "pass"]) {
      if (typeof c[k] === "string" && c[k]) add(Buffer.from(c[k], "utf8").toString("base64"))
    }
  }
  return [...out].sort((a, b) => b.length - a.length)
}

function redact(s, c) {
  let out = String(s)
  for (const secret of channelSecrets(c)) out = out.split(secret).join("[redacted]")
  return out
    .replace(/(https?:\/\/)[^\s"'<>]*@/gi, "$1[redacted]@")
    .replace(/\bBearer\s+[^\s"',}\]]+/gi, "[redacted]")
    .replace(/\bBasic\s+[^\s"',}\]]+/gi, "[redacted]")
    // credential-bearing path segments: /bot<token>/ (Telegram),
    // /send/<key>.send (Server酱, Qmsg), /key/<secret>/, /hooks?/<secret>,
    // /api/webhooks/<id>/<token> (Discord), /services/<…> (Slack) — not
    // ordinary words like /send/message
    .replace(/(https?:\/\/[^\s"'<>]*?)(\/bot)[^\s"'<>/?]+/gi, (_, p, a) => p + a + "[redacted]")
    .replace(/(https?:\/\/[^\s"'<>]*?)(\/(?:send|key)\/)[^\s"'<>/?]+/gi, "$1$2[redacted]")
    .replace(/(https?:\/\/[^\s"'<>]*?)(\/hooks?\/)[^\s"'<>/?]+/gi, "$1$2[redacted]")
    .replace(/(https?:\/\/[^\s"'<>]*?\/webhooks\/)(?:[^\s"'<>/?]+\/)?[^\s"'<>/?]+/gi, "$1[redacted]")
    .replace(/(https?:\/\/[^\s"'<>]*?\/services\/)(?:[^\s"'<>/?]+\/)*[^\s"'<>/?]+/gi, "$1[redacted]")
    .replace(/([?&](?:(?:access|app|api|bot|device)[_-]?)?(?:token|key|secret|password|pushkey|sign)=)[^&\s"']*/gi, "$1[redacted]")
    // hard keys: quoted JSON keys ("appToken":"S") and bare ones (form
    // fields, headers), value quoted or not
    .replace(new RegExp(`(\\b(?:${HARD})["']?\\s*[:=]\\s*)(?!\\[redacted\\])(?:"[^"]*"|'[^']*'|[^\\s"',;&}]+)`, "gi"), "$1[redacted]")
    // soft keys, quoted value without whitespace: "token":"SECRET" is masked,
    // "token":"invalid application token" (a sentence) is kept
    .replace(new RegExp(`(\\b(?:${SOFT})["']?\\s*[:=]\\s*)(["'])(?!\\[redacted\\])(?:[^\\s"']+)\\2`, "gi"), "$1$2[redacted]$2")
    // soft keys with a bare value: token=abc in a form body or a query; a
    // quoted soft value stays prose unless it looks like a token (rule above)
    .replace(new RegExp(`(\\b(?:${SOFT})\\s*=\\s*)(?!\\[redacted\\])[^\\s"',;&}]+`, "gi"), "$1[redacted]")
    // prose: "with token SECRET"
    .replace(new RegExp(`\\b(${HARD}|token)\\s+(?!\\[redacted\\])[^\\s"',;}\\]]+`, "gi"), "$1 [redacted]")
}

// A 307/308 redirect preserves method and body, and fetch carries custom
// headers such as Authorization to the new origin. Every send therefore uses
// redirect: "manual"; only a same-origin 307/308 is repeated (same origin,
// method and body kept), and anything else fails instead of leaking the
// credential or message body or passing a 3xx off as success.
function sameOrigin(a, b) {
  try {
    const u = new URL(a), v = new URL(b)
    return u.origin === v.origin
  } catch { return false }
}

// One deadline per channel send: the first hop (redirects === 0) makes the
// total-timeout signal and every same-origin 307/308 hop reuses it, so a
// redirect chain shares one TIMEOUT budget instead of taking a fresh 10s on
// each hop (three redirects could otherwise stretch one send to ~40s).
// `redirect: "manual"`, cross-origin refusal and the same method/body on a
// 307/308 are unchanged; an already-aborted signal stops the chain before the
// next request is issued.
async function post(url, body, headers = {}, form = false, method = "POST", codes, redirects = 0, signal) {
  const hdrs = { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", ...headers }
  const budget = signal ?? AbortSignal.timeout(TIMEOUT)
  if (budget.aborted) return { ok: false, status: 0, error: "timed out" }
  const res = await fetch(url, {
    method,
    headers: hdrs,
    body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    signal: budget,
    redirect: "manual",
  })
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers?.get?.("location")
    if (!loc) return { ok: false, status: res.status, error: "refused redirect without location" }
    let target
    try { target = new URL(loc, url).toString() } catch { return { ok: false, status: res.status, error: "refused redirect" } }
    if (!sameOrigin(url, target)) return { ok: false, status: res.status, error: "refused cross-origin redirect" }
    if ((res.status === 307 || res.status === 308) && redirects < 3) {
      if (budget.aborted) return { ok: false, status: 0, error: "timed out" }
      return post(target, body, headers, form, method, codes, redirects + 1, budget)
    }
    return { ok: false, status: res.status, error: "refused redirect" }
  }
  // the IM robots answer 200 with an error code in the body; `codes` states
  // the one key and the values that mean success for a single service, so no
  // service's convention (WxPusher's 1000, Pushover's status 1) is read as
  // success for all the others
  let data
  try { data = await res.json() } catch {}
  const okBody = codes
    ? (codes.check
      ? codes.check(data)
      : data != null && typeof data === "object" && codes.success.includes(data[codes.key]))
    : (data?.ok !== false && (data?.code == null || data?.code === 0 || data?.code === 200)
      && (data?.errcode == null || data?.errcode === 0 || data?.errcode === 200)
      && (data?.StatusCode == null || data?.StatusCode === 0 || data?.StatusCode === 200))
  const errors = data?.errors && typeof data.errors === "object" ? JSON.stringify(data.errors) : null
  const raw = String(data?.msg ?? data?.errmsg ?? data?.description ?? data?.errorDescription
    ?? (typeof data?.error === "string" ? data.error : null) ?? data?.message ?? errors ?? res.statusText ?? "")
  return res.ok && okBody
    ? { ok: true, status: res.status }
    : { ok: false, status: res.status, error: raw.slice(0, 2000) }
}

const trimSlash = (s) => String(s).replace(/\/+$/, "")
const enc = encodeURIComponent

// Join a path onto a server base without breaking query credentials: string
// concatenation turns `http://host?token=x` + `/send` into `?token=x/send`.
function withPath(base, path, query) {
  const u = new URL(base)
  u.pathname = u.pathname.replace(/\/+$/, "") + path
  if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v)
  return u.toString()
}

function text(m) { return m.title + (m.body ? "\n" + m.body : "") }

// Services cap message length in Unicode characters (Discord 2000, Pushover
// message 1024 / title 250). Count code points, not UTF-16 units, so CJK and
// emoji get their full allowance, and trim with an ellipsis rather than
// letting the service reject the whole push.
function capChars(s, max) {
  const chars = Array.from(String(s))
  return chars.length <= max ? String(s) : chars.slice(0, max - 1).join("") + "…"
}

function topicIds(c) {
  const raw = String(c.topicIds ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  if (raw.length > 5) return []
  const ids = raw.map((s) => (/^\d+$/.test(s) ? Number(s) : NaN))
  if (ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) return []
  return ids
}

// OneBot v11 declares group_id / user_id as `number`, without a stated upper
// bound; a 64-bit QQ/group id does not survive a JS Number round-trip. Accept
// only plain decimal integers: safe integers go out as JSON numbers, larger
// digit strings stay strings so no digits are lost. An unsafe Number was
// already lossy before we ever saw it, so refuse it instead of pretending.
function onebotId(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("bad onebot target: unsafe integer")
    return value
  }
  const s = typeof value === "string" ? value.trim() : ""
  if (!/^[0-9]+$/.test(s)) throw new Error("bad onebot target: expected a decimal integer")
  const n = Number(s)
  return Number.isSafeInteger(n) ? n : s
}

export const kinds = {
  // ntfy (ntfy.sh or your own server): JSON publish to the server root
  ntfy: (c, m) => post(trimSlash(c.server ?? "https://ntfy.sh"), {
    topic: c.topic, title: m.title, message: m.body, priority: c.priority ?? 3, tags: c.tags ?? [m.tag ?? (m.ok ? "white_check_mark" : "x")],
  }, c.token ? { authorization: `Bearer ${c.token}` } : {}),

  // Bark (iOS): api.day.app or your own bark-server
  bark: (c, m) => post(`${trimSlash(c.server ?? "https://api.day.app")}/push`, {
    device_key: c.key, title: m.title, body: m.body, group: c.group ?? "magpie", ...(c.sound ? { sound: c.sound } : {}),
  }),

  // Gotify: self-hosted push notifications
  gotify: (c, m) => post(`${trimSlash(c.server)}/message`, {
    title: m.title, message: m.body, ...(c.priority != null ? { priority: c.priority } : {}), ...(c.extras ? { extras: c.extras } : {}),
  }, { "X-Gotify-Key": c.token }),

  // Server酱 Turbo (SCT…) and Server酱³ (sctp<uid>t…)
  serverchan: (c, m) => {
    const key = String(c.key ?? "")
    const v3 = key.match(/^sctp(\d+)t/i)
    const url = v3 ? `https://${v3[1]}.push.ft07.com/send/${key}.send` : `https://sctapi.ftqq.com/${key}.send`
    return post(url, { title: m.title, desp: m.body }, {}, true)
  },

  // 飞书 / Lark custom robot, with its optional signing secret
  feishu: (c, m) => {
    const body = { msg_type: "text", content: { text: text(m) } }
    if (c.secret) {
      const timestamp = String(Math.floor(Date.now() / 1000))
      body.timestamp = timestamp
      body.sign = createHmac("sha256", `${timestamp}\n${c.secret}`).update("").digest("base64")
    }
    return post(c.webhook, body)
  },

  // 钉钉 custom robot, with its optional 加签 secret
  dingtalk: (c, m) => {
    let url = c.webhook
    if (c.secret) {
      const timestamp = String(Date.now())
      const sign = createHmac("sha256", c.secret).update(`${timestamp}\n${c.secret}`).digest("base64")
      url += `${url.includes("?") ? "&" : "?"}timestamp=${timestamp}&sign=${enc(sign)}`
    }
    return post(url, { msgtype: "text", text: { content: text(m) } })
  },

  // 企业微信 group robot
  wecom: (c, m) => post(c.webhook, { msgtype: "text", text: { content: text(m) } }),

  // Telegram bot
  telegram: (c, m) => post(withPath(trimSlash(c.server ?? "https://api.telegram.org"), `/bot${c.token}/sendMessage`), {
    chat_id: c.chatId, text: text(m), disable_web_page_preview: true,
  }),

  // PushPlus (WeChat push service)
  pushplus: (c, m) => post("https://www.pushplus.plus/send", {
    token: c.token, title: m.title, content: text(m), template: "txt", ...(c.topic ? { topic: c.topic } : {}),
  }, {}, false, "POST", { key: "code", success: [200] }),

  // Slack incoming webhook
  slack: (c, m) => post(c.url, { text: `*${m.title}*\n${m.body}` }),

  // Discord webhook: wait=true so the response confirms the message object,
  // allowed_mentions disables pings, and content stays within 2000 characters
  discord: (c, m) => post(withPath(c.url, "", { wait: "true" }), {
    content: capChars(`**${m.title}**\n${m.body}`, 2000),
    allowed_mentions: { parse: [] },
  }, {}, false, "POST", { check: (d) => d != null && typeof d === "object" && (typeof d.id === "string" || typeof d.id === "number") && d.id !== "" }),

  // WxPusher: app token, either a uid or 1–5 positive numeric topic ids
  wxpusher: (c, m) => {
    const raw = String(c.topicIds ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    const ids = topicIds(c)
    if (raw.length && ids.length !== raw.length) throw new Error("wxpusher topicIds must be 1-5 positive integers")
    const uid = String(c.uid ?? "").trim()
    if (!uid && !ids.length) throw new Error("wxpusher needs a uid or 1-5 positive numeric topicIds")
    return post("https://wxpusher.zjiecode.com/api/send/message", {
      appToken: c.appToken, content: text(m), summary: capChars(m.title, 100), contentType: 1,
      uids: uid ? [uid] : [],
      topicIds: ids,
    }, {}, false, "POST", { key: "code", success: [1000] })
  },

  // PushDeer
  pushdeer: (c, m) => post(withPath(trimSlash(c.server ?? "https://api2.pushdeer.com"), "/message/push"), {
    pushkey: c.pushKey, text: m.title, desp: text(m), type: "text",
  }, {}, true, "POST", { key: "code", success: [0] }),

  // Qmsg (QQ)
  qmsg: (c, m) => post(`https://qmsg.zendee.cn/send/${enc(c.key)}`, {
    msg: text(m), ...(c.qq ? { qq: c.qq } : {}),
  }, {}, true, "POST", { key: "code", success: [0] }),

  // MeoW (自部署/公共推送)
  meow: (c, m) => post(withPath(trimSlash(c.server ?? "https://api.chuckfang.com"), `/${enc(c.nickname)}`), {
    title: m.title, msg: text(m),
  }),

  // KOOK bot message
  kook: (c, m) => post("https://www.kookapp.cn/api/v3/message/create", {
    target_id: c.targetId, content: text(m),
  }, { authorization: `Bot ${c.token}` }, false, "POST", { key: "code", success: [0] }),

  // OneBot (11) send_msg; auto_escape keeps model text from becoming CQ codes.
  // group_id / user_id are decimal QQ/group numbers: send safe integers as JSON
  // numbers (the spec's `number`), and keep longer decimal digit strings as
  // strings rather than passing them through Number, which would silently lose
  // precision. Decimal only — no floats, exponent notation or other junk.
  onebot: (c, m) => {
    const type = c.messageType === "group" ? "group" : "private"
    const key = type === "group" ? "group_id" : "user_id"
    const target = onebotId(c.target)
    return post(withPath(trimSlash(c.server), "/send_msg"), {
      message_type: type, message: text(m), auto_escape: true, [key]: target,
    }, {}, false, "POST", { key: "retcode", success: [0] })
  },

  // Matrix client API: PUT with a transaction id; success is a JSON object
  // carrying a non-empty event id ($opaque), not just any 2xx JSON
  matrix: (c, m) => {
    const txn = `magpie${Date.now()}${Math.floor(Math.random() * 1_000_000)}`
    return post(withPath(trimSlash(c.server), `/_matrix/client/v3/rooms/${enc(c.roomId)}/send/m.room.message/${txn}`), {
      msgtype: "m.text", body: text(m),
    }, { authorization: `Bearer ${c.token}` }, false, "PUT", {
      check: (d) => d != null && typeof d === "object" && typeof d.event_id === "string" && /^\$\S+$/.test(d.event_id),
    })
  },

  // Pushover: title <= 250 and message <= 1024 characters; text(m) already
  // puts the title on the first line, so don't prepend m.title again
  pushover: (c, m) => post("https://api.pushover.net/1/messages.json", {
    token: c.token, user: c.user, title: capChars(m.title, 250), message: capChars(m.body != null ? m.body : text(m), 1024),
  }, {}, true, "POST", { key: "status", success: [1] }),

  // anything else: the event as JSON
  webhook: (c, m) => post(c.url, { title: m.title, body: m.body, event: m.event }, c.headers ?? {}),

  // SMTP is delivered over a socket, not an HTTP POST
  smtp: (c, m) => sendSmtp(buildSmtp(c, m), c),
}

// what each kind needs before it can send
const needs = {
  ntfy: ["topic"], bark: ["key"], gotify: ["server", "token"], serverchan: ["key"], feishu: ["webhook"], dingtalk: ["webhook"],
  wecom: ["webhook"], telegram: ["token", "chatId"], webhook: ["url"],
  pushplus: ["token"], slack: ["url"], discord: ["url"], wxpusher: ["appToken"], pushdeer: ["pushKey"],
  qmsg: ["key"], meow: ["nickname"], kook: ["token", "targetId"], onebot: ["server", "target"],
  matrix: ["server", "roomId", "token"], pushover: ["token", "user"],
  smtp: ["host", "port", "from", "to"],
}

export function usable(c) {
  if (!c || typeof c !== "object" || c.off) return false
  const n = needs[c.type]
  if (!n || !n.every((k) => c[k] != null && String(c[k]).trim() !== "")) return false
  if (c.type === "wxpusher") {
    // the app must not look configured (or actually send) with no recipient,
    // and entered topicIds must all be valid — same rule as send() and the page
    const raw = String(c.topicIds ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    if (raw.length > 5 || topicIds(c).length !== raw.length) return false
    return String(c.uid ?? "").trim() !== "" || raw.length > 0
  }
  return true
}

// SMTP: a plain RFC822 message over ssl/starttls/none; AUTH LOGIN only over TLS.
//
// A mailbox is an RFC 5322 name-addr ("display <addr-spec>") or a bare
// addr-spec. The two halves are parsed, validated and serialized apart, so a
// display name can never bend what the address half means: an unquoted comma
// is a list separator and is refused inside one mailbox ("Doe, John
// <a@example.com>"), while the quoted form ("\"Doe, John\" <a@example.com>")
// is a legal phrase. Angle brackets must pair and close the mailbox, a quoted
// string must terminate with legal quoted-pairs, and the addr-spec is a plain
// dot-atom — no spaces, no quotes, no second "@". Non-ASCII in the addr-spec
// requires the SMTPUTF8 option; the server's EHLO is still checked in sendSmtp.
// RFC 5322 atext (the specials a bare atom may hold); the backtick is kept out
// of the template-literal escaping problem by joining it in.
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+"
// one phrase word: an atom of atext, a run of non-ASCII (RFC 2047 encoded), or
// a quoted string. qtext is every printable ASCII except the closing " and the
// backslash, plus non-ASCII; the only escape is RFC 5322's quoted-pair
// ("\" + a printable ASCII character), so a backslash before a control or a
// dangling backslash that would eat the closing quote is refused.
const QUOTED = '"(?:["\\x20-\\x21\\x23-\\x5b\\x5d-\\x7e\\u00a0-\\u{10ffff}]|\\\\[\\x20-\\x7e])*"'
const WORD = `(?:${ATOM}|[\\u00a0-\\u{10ffff}]+|${QUOTED})`
// the observed display-name of RFC 5322 carries dots between words ("Dr. Who");
// a dot is harmless. The separator class deliberately excludes the comma: an
// unquoted comma ("Doe, John") reads as a list separator and must not pass as
// one display name — that is the ambiguity the strict split refuses.
const PHRASE = new RegExp(`^${WORD}(?:[ .]+${WORD})*$`, "u")
// A bare addr-spec is ASCII dot-atom (RFC 5322); with SMTPUTF8's non-ASCII
// allowance, non-ASCII chars are legal in both the local part and the domain.
const LOCAL_CHAR = /[A-Za-z0-9!#$%&'*+/=?^_`{|}~]/

// dot-atom-text: one or more atoms joined by single dots — never a leading,
// trailing or doubled dot, which is what keeps "a..b@c.com" and "a@.com" out.
function dotAtom(text, label) {
  if (!text || text.startsWith(".") || text.endsWith(".") || text.includes("..")) return false
  return text.split(".").every(label)
}

// A bare addr-spec is dot-atom (RFC 5322 atext, or non-ASCII for SMTPUTF8
// addresses; sendSmtp checks the server's EHLO before sending any non-ASCII).
// It must never carry whitespace, quotes or angle/route syntax, so MAIL FROM
// and RCPT TO get exactly the address parsed here, with no injection surface.
const NONASCII = /[\u00a0-\u{10ffff}]/u
const SAFE_ASCII = /[\x21-\x7e]/

function safeAddrSpec(value) {
  const at = value.lastIndexOf("@")
  if (at < 1 || at === value.length - 1) throw new Error("bad address")
  const labelOk = (p) => [...p].every((ch) => LOCAL_CHAR.test(ch) || NONASCII.test(ch))
  if (!dotAtom(value.slice(0, at), labelOk)) throw new Error("bad address")
  // the domain uses RFC 1035 labels (ASCII alnum and hyphen, plus non-ASCII
  // letters under SMTPUTF8), and needs at least one dot for MAIL FROM
  const domain = value.slice(at + 1)
  const domOk = (p) => [...p].length > 0 && !p.startsWith("-") && !p.endsWith("-")
    && [...p].every((ch) => SAFE_ASCII.test(ch) || NONASCII.test(ch))
    && /^[A-Za-z0-9\u00a0-\u{10ffff}-]+$/u.test(p)
  if (!domain.includes(".") || !dotAtom(domain, domOk)) throw new Error("bad address")
  return value
}

function safeMailbox(value, what) {
  const v = String(value).trim()
  if (!v || /[\r\n\0-\x1f\x7f]/.test(v)) throw new Error(`bad ${what}`)
  const open = v.indexOf("<"), close = v.lastIndexOf(">")
  if (open >= 0 || close >= 0) {
    // exactly one angle pair, the first < before the last >, nothing after it:
    // a stray bracket, a second angle address ("a@b.com>, <x@y.com") or text
    // past the closing > is a malformed mailbox, not something to guess at
    if (open < 0 || close < open || close !== v.length - 1 || v.indexOf(">", open + 1) !== close
      || v.lastIndexOf("<", close) !== open) throw new Error(`bad ${what}`)
    const display = v.slice(0, open).trim()
    // an angle-addr may be bare; a display half must be one RFC 5322 phrase
    if (display && !PHRASE.test(display)) throw new Error(`bad ${what}`)
    return { display, envelope: safeAddrSpec(v.slice(open + 1, close)) }
  }
  // bare addr-spec: it must be an address on its own, never a phrase
  return { display: "", envelope: safeAddrSpec(v) }
}

// Split a recipient list on commas and semicolons that sit outside quoted
// display names and outside <angle-addr> — `"Foo, Bar" <a@b.com>, c@d.com` is
// two mailboxes, not three. The walk is escape-aware (a quoted `\"` does not
// open and close the string) and an unterminated quote or angle is refused.
// Every segment goes through safeMailbox: an illegal mailbox fails the whole
// list instead of being dropped on its way to RCPT TO.
function safeRecipients(value) {
  const parts = []
  let cur = "", quote = false, escaped = false, angle = 0
  for (const ch of String(value)) {
    if (escaped) { escaped = false; cur += ch; continue }
    if (quote && ch === "\\") { escaped = true; cur += ch; continue }
    if (ch === '"' && angle === 0) quote = !quote
    else if (ch === "<" && !quote) angle++
    else if (ch === ">" && !quote) angle--
    if (angle < 0) throw new Error("bad to address list")
    if (!quote && angle === 0 && (ch === "," || ch === ";")) { parts.push(cur); cur = "" }
    else cur += ch
  }
  if (quote || angle !== 0) throw new Error("bad to address list")
  parts.push(cur)
  const out = parts.map((s) => s.trim())
  if (!out.length || out.some((s) => s === "")) throw new Error("bad to address list")
  return out.map((s) => safeMailbox(s, "to address"))
}

function wrapBase64(s) {
  const b = Buffer.from(s, "utf8").toString("base64")
  return b.match(/.{1,76}/g)?.join("\r\n") ?? ""
}

const needsEncoding = (s) => /[\x00-\x1f\x7f-\uffff]/.test(s)

// RFC 2047 encoded-words for a phrase: each word is at most 75 characters and
// continuation lines start with whitespace (folding). Never wraps an addr-spec.
function encodedWords(s) {
  const words = []
  let cur = ""
  for (const ch of Array.from(s)) {
    const next = cur + ch
    const word = `=?UTF-8?B?${Buffer.from(next, "utf8").toString("base64")}?=`
    if (cur && word.length > 75) {
      words.push(`=?UTF-8?B?${Buffer.from(cur, "utf8").toString("base64")}?=`)
      cur = ch
    } else cur = next
  }
  if (cur) words.push(`=?UTF-8?B?${Buffer.from(cur, "utf8").toString("base64")}?=`)
  return words.join("\r\n ")
}

// Fold a long header at whitespace so every line stays under 998 octets
// (RFC 5322); never split inside a token or an encoded word.
function foldHeader(line) {
  if (Buffer.byteLength(line, "utf8") <= 998) return line
  const parts = line.split(/(\s+)/)
  const out = [parts[0]]
  for (let i = 1; i < parts.length; i += 2) {
    const sep = parts[i], token = parts[i + 1] ?? ""
    if (!token) { out[out.length - 1] += sep; continue }
    const last = out[out.length - 1]
    if (Buffer.byteLength(last + sep + token, "utf8") <= 998) out[out.length - 1] = last + sep + token
    else out.push(" " + token)
  }
  return out.join("\r\n")
}

// A display name is a phrase: only its non-ASCII part is RFC 2047 encoded; the
// addr-spec stays a literal, parseable address (raw UTF-8 only with SMTPUTF8).
function mailboxHeader(mb) {
  if (!mb.display) return mb.envelope
  if (!needsEncoding(mb.display)) return `${mb.display} <${mb.envelope}>`
  const name = /^".*"$/.test(mb.display) ? mb.display.slice(1, -1).replace(/\\(.)/g, "$1") : mb.display
  return `${encodedWords(name)} <${mb.envelope}>`
}

function addressHeader(name, mailboxes) {
  return foldHeader(`${name}: ${mailboxes.map(mailboxHeader).join(", ")}`)
}

// Unstructured header (Subject): RFC 2047 encoded-words for the whole value.
function encodeHeader(s, name, always = false) {
  if (!always && !needsEncoding(s)) return foldHeader(`${name}: ${s}`)
  return `${name}: ${encodedWords(s)}`
}

export function buildSmtp(c, m) {
  const port = Number(c.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("bad smtp port")
  const sec = c.secure == null || String(c.secure).trim() === "" ? "ssl" : String(c.secure).trim()
  if (!["ssl", "starttls", "none"].includes(sec)) throw new Error("bad smtp secure: use ssl, starttls or none")
  // RFC 6531 SMTPUTF8 is decided by the server's EHLO in sendSmtp, which
  // refuses non-ASCII envelope addresses if SMTPUTF8 was not advertised; a
  // non-ASCII display name is always RFC 2047-encoded in the header, with the
  // addr-spec left literal.
  const utf8 = c.utf8 === true || c.utf8 === "true" || c.smtputf8 === true || c.smtputf8 === "true"
  const from = safeMailbox(c.from, "from address")
  const to = safeRecipients(c.to)
  const user = c.user == null ? "" : String(c.user)
  const pass = c.pass == null ? "" : String(c.pass)
  // half an AUTH LOGIN pair would either send an empty secret or silently
  // skip auth the user meant to have; refuse instead of guessing
  if ((user === "") !== (pass === "")) throw new Error("smtp needs both user and pass, or neither")
  // Base64 is encoding, not encryption: AUTH LOGIN over a plain TCP socket
  // exposes a trivially decodable username and password. Reject before any
  // connection or SMTP command is sent; TLS (ssl / starttls) is required.
  if (sec === "none" && (user !== "" || pass !== "")) throw new Error("smtp: secure none does not support authentication; use ssl or starttls")
  const headers = [
    addressHeader("From", [from]),
    addressHeader("To", to),
    encodeHeader(String(m.title), "Subject", true),
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ]
  return {
    host: String(c.host), port, secure: sec, utf8, from: from.envelope, to: to.map((e) => e.envelope),
    user, pass,
    data: headers.join("\r\n") + "\r\n\r\n" + wrapBase64(text(m)) + "\r\n",
  }
}

async function sendSmtp(plan, c) {
  // the socket commands write to: the TLS one after a STARTTLS upgrade
  let active = plan.secure === "ssl"
    ? tlsConnect({ host: plan.host, port: plan.port })
    : netConnect({ host: plan.host, port: plan.port })
  let buffer = "", failure = null, waiter = null, closed = false, sent = false
  const abortTimer = setTimeout(() => {
    fail(new Error("smtp: timed out"))
    if (active) active.destroy()
  }, TIMEOUT)
  const fail = (e) => {
    if (!failure) failure = e
    if (waiter) { const w = waiter; waiter = null; w.reject(e) }
  }
  const queue = []
  const push = (line) => {
    if (waiter) { const w = waiter; waiter = null; w.resolve(line) }
    else queue.push(line)
  }
  const onData = (chunk) => {
    buffer += chunk.toString("utf8")
    let i
    while ((i = buffer.indexOf("\n")) >= 0) {
      const raw = buffer.slice(0, i + 1)
      buffer = buffer.slice(i + 1)
      push(raw.replace(/\r?\n$/, ""))
    }
  }
  const onError = (e) => fail(e)
  const onClose = () => { closed = true; fail(new Error("connection closed by server")) }
  const attach = (s) => { s.on("data", onData); s.on("error", onError); s.on("close", onClose) }
  const detach = (s) => { s.removeListener("data", onData); s.removeListener("error", onError); s.removeListener("close", onClose) }
  const readLine = () => {
    if (failure) return Promise.reject(failure)
    if (queue.length) return Promise.resolve(queue.shift())
    return new Promise((resolve, reject) => { waiter = { resolve, reject } })
  }
  // One SMTP reply (RFC 5321): `250-...` continuation lines followed by a
  // final `250 ...` (or a bare `250`). A command reads its whole reply here,
  // so no line is left over for the next command, however slow the server is.
  const readReply = async () => {
    const lines = []
    let code = null
    for (;;) {
      const line = await readLine()
      const m = /^(\d{3})([- ]|$)/.exec(line)
      if (!m) throw new Error("smtp: malformed reply " + line.slice(0, 80))
      if (code == null) code = m[1]
      else if (m[1] !== code) throw new Error("smtp: mismatched reply code in multiline reply")
      lines.push(line)
      if (m[2] !== "-") return { code, lines }
    }
  }
  const command = async (line, expect) => {
    active.write(line + "\r\n")
    const reply = await readReply()
    const expected = Array.isArray(expect) ? expect : [expect]
    if (!expected.includes(reply.code)) throw new Error("smtp: expected " + expected.join("/") + ", got " + reply.lines[0])
    return reply.lines
  }
  attach(active)
  try {
    await new Promise((resolve, reject) => {
      const event = plan.secure === "ssl" ? "secureConnect" : "connect"
      const cleanup = () => {
        clearTimeout(connectTimer)
        active.removeListener(event, onConnect)
        active.removeListener("error", onErrorConnect)
      }
      const onConnect = () => { cleanup(); resolve() }
      const onErrorConnect = (e) => { cleanup(); reject(e) }
      const connectTimer = setTimeout(() => {
        cleanup()
        active.destroy()
        reject(new Error("smtp: timed out"))
      }, TIMEOUT)
      active.once(event, onConnect)
      active.once("error", onErrorConnect)
    })
    const greeting = await readReply()
    if (greeting.code !== "220") throw new Error("smtp: bad greeting " + greeting.lines[0])
    let ehlo = await command("EHLO magpie-notify", "250")
    let smtputf8 = ehlo.some((l) => /^250[- ]SMTPUTF8(?:\s|$)/i.test(l))
    if (plan.secure === "starttls") {
      await command("STARTTLS", "220")
      detach(active)
      const plain = active
      const secure = tlsConnect({ socket: plain, host: plan.host, servername: isIP(plan.host) ? undefined : plan.host })
      try {
        await new Promise((resolve, reject) => {
          secure.once("secureConnect", resolve)
          secure.once("error", reject)
          secure.once("close", () => reject(new Error("smtp: TLS handshake aborted")))
        })
      } catch (e) { secure.destroy(); plain.destroy(); throw e }
      attach(secure)
      active = secure // every later command, and the timeout, ride the TLS socket
      ehlo = await command("EHLO magpie-notify", "250")
      smtputf8 = ehlo.some((l) => /^250[- ]SMTPUTF8(?:\s|$)/i.test(l))
    }
    // Non-ASCII addresses need SMTPUTF8 on the server; without it the
    // envelope would be rejected or mis-decoded by the remote MTA.
    const nonAscii = (s) => /[^\x00-\x7f]/.test(s)
    if (!smtputf8 && (nonAscii(plan.from) || plan.to.some(nonAscii))) {
      throw new Error("smtp: non-ASCII address requires SMTPUTF8 support")
    }
    const utf8Opt = smtputf8 ? " SMTPUTF8" : ""
    // Belt and braces: never send AUTH over a plaintext connection, even if a
    // caller builds a plan with secure:"none" and credentials by other means.
    if (plan.user && plan.secure === "none") throw new Error("smtp: secure none does not support authentication; use ssl or starttls")
    if (plan.user) {
      await command("AUTH LOGIN", "334")
      await command(Buffer.from(plan.user, "utf8").toString("base64"), "334")
      await command(Buffer.from(plan.pass, "utf8").toString("base64"), "235")
    }
    await command(`MAIL FROM:<${plan.from}>${utf8Opt}`, "250")
    for (const to of plan.to) {
      // RFC 5321: RCPT TO succeeds with 250 or 251 only; 252 belongs to
      // VRFY/EXPN, not to a recipient acceptance.
      await command(`RCPT TO:<${to}>`, ["250", "251"])
    }
    await command("DATA", "354")
    active.write(plan.data.replace(/\r\n\./g, "\r\n..") + ".\r\n")
    const reply = await readReply()
    if (reply.code !== "250") throw new Error("smtp: DATA refused " + reply.lines[0])
    // say goodbye on the line the protocol asks for, then let the write flush
    active.write("QUIT\r\n")
    sent = true
    return { ok: true }
  } finally {
    clearTimeout(abortTimer)
    if (!closed) {
      // end() flushes QUIT and sends FIN; a failed session is torn down hard
      try { if (sent) active.end(); else active.destroy() } catch {}
    }
  }
}

export async function send(c, m) {
  try {
    if (!usable(c)) return { ok: false, error: "channel not configured" }
    const r = await kinds[c.type](c, m)
    if (r && r.ok === false && r.error != null) return { ...r, error: redact(String(r.error), c).slice(0, 200) }
    return r
  } catch (e) {
    return { ok: false, error: redact(String(e?.message ?? e), c).slice(0, 200) }
  }
}
