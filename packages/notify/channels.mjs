// Where a notification goes. Each channel is one HTTPS POST to a service
// the user chose, with their own topic, key or webhook; nothing is sent
// anywhere else. send() never throws: it answers { ok, status?, error? }.
import { createHmac } from "node:crypto"
import { connect as netConnect, isIP } from "node:net"
import { connect as tlsConnect } from "node:tls"

const TIMEOUT = 10_000

// A failed fetch or a refusal body can echo the endpoint back; webhook URLs
// and query credentials are secrets, so they never ride an error string.
function redact(s) {
  return String(s)
    .replace(/(https?:\/\/)[^/\s@]*@/gi, "$1[redacted]@")
    .replace(/([?&](?:access[_-]?|app|api[_-]?|bot)?(?:token|key|secret|password|pushkey)=)[^&\s"']*/gi, "$1[redacted]")
}

async function post(url, body, headers = {}, form = false, method = "POST", codes) {
  const res = await fetch(url, {
    method,
    headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", ...headers },
    body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  // the IM robots answer 200 with an error code in the body; `codes` states
  // the one key and the values that mean success for a single service, so no
  // service's convention (WxPusher's 1000, Pushover's status 1) is read as
  // success for all the others
  let data
  try { data = await res.json() } catch {}
  const code = codes ? data?.[codes.key] : data?.code ?? data?.errcode ?? data?.StatusCode
  const okBody = data?.ok !== false && (code == null || (codes ? codes.success.includes(code) : code === 0 || code === 200))
  const errors = data?.errors && typeof data.errors === "object" ? JSON.stringify(data.errors) : null
  return res.ok && okBody ? { ok: true, status: res.status } : { ok: false, status: res.status, error: redact(String(data?.msg ?? data?.errmsg ?? data?.description ?? data?.errorDescription ?? data?.message ?? errors ?? res.statusText ?? "")).slice(0, 200) }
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

  // Discord webhook
  discord: (c, m) => post(c.url, { content: `**${m.title}**\n${m.body}` }),

  // WxPusher: app token, optional uid or topic broadcast
  wxpusher: (c, m) => post("https://wxpusher.zjiecode.com/api/send/message", {
    appToken: c.appToken, content: text(m), summary: String(m.title).slice(0, 100), contentType: 1,
    uids: c.uid ? [c.uid] : [],
    topicIds: String(c.topicIds ?? "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0),
  }, {}, false, "POST", { key: "code", success: [1000] }),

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

  // OneBot (11) send_msg; auto_escape keeps model text from becoming CQ codes
  onebot: (c, m) => {
    const type = c.messageType === "group" ? "group" : "private"
    const numeric = Number(c.target)
    return post(withPath(trimSlash(c.server), "/send_msg"), {
      message_type: type, message: text(m), auto_escape: true,
      [type === "group" ? "group_id" : "user_id"]: Number.isFinite(numeric) ? numeric : c.target,
    }, {}, false, "POST", { key: "retcode", success: [0] })
  },

  // Matrix client API: PUT with a transaction id
  matrix: (c, m) => {
    const txn = `magpie${Date.now()}${Math.floor(Math.random() * 1_000_000)}`
    return post(withPath(trimSlash(c.server), `/_matrix/client/v3/rooms/${enc(c.roomId)}/send/m.room.message/${txn}`), {
      msgtype: "m.text", body: text(m),
    }, { authorization: `Bearer ${c.token}` }, false, "PUT")
  },

  // Pushover
  pushover: (c, m) => post("https://api.pushover.net/1/messages.json", {
    token: c.token, user: c.user, title: m.title, message: text(m),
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
  return !!n && n.every((k) => c[k] != null && String(c[k]).trim() !== "")
}

// SMTP: a plain RFC822 message over ssl/starttls/none, with AUTH LOGIN.
function safeMailbox(value, what) {
  const v = String(value).trim()
  if (!v || /[\r\n\0-\x1f\x7f]/.test(v)) throw new Error(`bad ${what}`)
  const m = /^(?:(.+?)\s*)?<([^<>\r\n]+@[^<>\r\n]+)>$/.exec(v) || /^([^<>\r\n]+@[^<>\r\n]+)$/.exec(v)
  if (!m) throw new Error(`bad ${what}`)
  const envelope = m[2] ?? m[1]
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(envelope)) throw new Error(`bad ${what}`)
  return { header: m[1] ? `${m[1]} <${envelope}>` : envelope, envelope }
}

// Split a recipient list on commas and semicolons that sit outside quoted
// display names and outside <angle-addr> — `"Foo, Bar" <a@b.com>, c@d.com` is
// two mailboxes, not three. An empty segment is a malformed list, refused.
function safeRecipients(value) {
  const parts = []
  let cur = "", quote = false, angle = 0
  for (const ch of String(value)) {
    if (ch === '"' && angle === 0) quote = !quote
    else if (ch === "<" && !quote) angle++
    else if (ch === ">" && !quote) angle--
    if (!quote && angle === 0 && (ch === "," || ch === ";")) { parts.push(cur); cur = "" }
    else cur += ch
  }
  parts.push(cur)
  const out = parts.map((s) => s.trim())
  if (!out.length || out.some((s) => s === "")) throw new Error("bad to address list")
  return out.map((s) => safeMailbox(s, "to address"))
}

function wrapBase64(s) {
  const b = Buffer.from(s, "utf8").toString("base64")
  return b.match(/.{1,76}/g)?.join("\r\n") ?? ""
}

export function buildSmtp(c, m) {
  const port = Number(c.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("bad smtp port")
  const sec = c.secure == null || String(c.secure).trim() === "" ? "ssl" : String(c.secure).trim()
  if (!["ssl", "starttls", "none"].includes(sec)) throw new Error("bad smtp secure: use ssl, starttls or none")
  const from = safeMailbox(c.from, "from address")
  const to = safeRecipients(c.to)
  const user = c.user == null ? "" : String(c.user)
  const pass = c.pass == null ? "" : String(c.pass)
  // half an AUTH LOGIN pair would either send an empty secret or silently
  // skip auth the user meant to have; refuse instead of guessing
  if ((user === "") !== (pass === "")) throw new Error("smtp needs both user and pass, or neither")
  const headers = [
    `From: ${from.header}`,
    `To: ${to.map((e) => e.header).join(", ")}`,
    `Subject: =?UTF-8?B?${Buffer.from(String(m.title), "utf8").toString("base64")}?=`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ]
  return {
    host: String(c.host), port, secure: sec, from: from.envelope, to: to.map((e) => e.envelope),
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
  const fail = (e) => {
    if (!failure) failure = e
    if (waiter) { const w = waiter; waiter = null; w.reject(e) }
  }
  const push = (line) => {
    if (waiter) { const w = waiter; waiter = null; w.resolve(line) }
    else queue.push(line)
  }
  const queue = []
  const onData = (chunk) => {
    buffer += chunk.toString("utf8")
    let i = buffer.indexOf("\n")
    while (i >= 0) {
      const line = buffer.slice(0, i + 1)
      buffer = buffer.slice(i + 1)
      if (/^\d{3} /.test(line) || /^\d{3}\r?\n$/.test(line)) push(line.replace(/\r?\n$/, ""))
      i = buffer.indexOf("\n")
    }
  }
  const onError = (e) => fail(e)
  const onClose = () => { closed = true; fail(new Error("connection closed by server")) }
  const attach = (s) => { s.on("data", onData); s.on("error", onError); s.on("close", onClose) }
  const detach = (s) => { s.removeListener("data", onData); s.removeListener("error", onError); s.removeListener("close", onClose) }
  const read = () => {
    if (failure) return Promise.reject(failure)
    if (queue.length) return Promise.resolve(queue.shift())
    return new Promise((resolve, reject) => { waiter = { resolve, reject } })
  }
  const command = async (line, expect) => {
    active.write(line + "\r\n")
    const reply = await read()
    if (!reply.startsWith(expect)) throw new Error("smtp: expected " + expect + ", got " + reply)
  }
  const timer = setTimeout(() => { fail(new Error("smtp: timed out")); active.destroy() }, TIMEOUT)
  attach(active)
  try {
    await new Promise((resolve, reject) => {
      active.once(plan.secure === "ssl" ? "secureConnect" : "connect", resolve)
      active.once("error", reject)
    })
    const greeting = await read()
    if (!greeting.startsWith("220")) throw new Error("smtp: bad greeting " + greeting)
    await command("EHLO magpie-notify", "250")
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
      await command("EHLO magpie-notify", "250")
    }
    if (plan.user) {
      await command("AUTH LOGIN", "334")
      await command(Buffer.from(plan.user, "utf8").toString("base64"), "334")
      await command(Buffer.from(plan.pass, "utf8").toString("base64"), "235")
    }
    await command(`MAIL FROM:<${plan.from}>`, "250")
    for (const to of plan.to) await command(`RCPT TO:<${to}>`, "250")
    await command("DATA", "354")
    active.write(plan.data.replace(/\r\n\./g, "\r\n..") + ".\r\n")
    const reply = await read()
    if (!reply.startsWith("250")) throw new Error("smtp: DATA refused " + reply)
    // say goodbye on the line the protocol asks for, then let the write flush
    active.write("QUIT\r\n")
    sent = true
    return { ok: true }
  } finally {
    clearTimeout(timer)
    if (!closed) {
      // end() flushes QUIT and sends FIN; a failed session is torn down hard
      try { if (sent) active.end(); else active.destroy() } catch {}
    }
  }
}

export async function send(c, m) {
  try {
    if (!usable(c)) return { ok: false, error: "channel not configured" }
    return await kinds[c.type](c, m)
  } catch (e) {
    return { ok: false, error: redact(String(e?.message ?? e)).slice(0, 200) }
  }
}
