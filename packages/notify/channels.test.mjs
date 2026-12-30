import { test, expect, beforeEach, afterEach, afterAll } from "bun:test"
import { createServer } from "node:net"
import { createServer as createTlsServer, TLSSocket } from "node:tls"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { send, usable, buildSmtp } from "./channels.mjs"

const realFetch = globalThis.fetch
let calls = []
const m = { title: "T", body: "B", ok: true, event: { kind: "done" } }

let answer = () => Response.json({ ok: true, code: 0, errcode: 0, retcode: 0, status: 1, id: "msg" })

beforeEach(() => {
  calls = []
  answer = () => Response.json({ ok: true, code: 0, errcode: 0, retcode: 0, status: 1, id: "msg" })
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body })
    return answer(String(url), init)
  }
})
afterEach(() => { globalThis.fetch = realFetch })

const b64 = (s) => Buffer.from(s, "utf8").toString("base64")

// A throwaway self-signed certificate for the local TLS servers; made with
// openssl at test start (like mail-watch), so a machine without openssl
// skips the TLS tests instead of failing.
const certDir = mkdtempSync(join(tmpdir(), "notify-smtp-test-"))
let cert = null
try {
  const keyPath = join(certDir, "key.pem"), certPath = join(certDir, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", keyPath, "-out", certPath, "-days", "2", "-nodes", "-subj", "/CN=localhost"], { stdio: "ignore" })
  cert = { key: readFileSync(keyPath), cert: readFileSync(certPath) }
} catch {}
afterAll(() => rmSync(certDir, { recursive: true, force: true }))

// The client verifies certificates by default; these local servers present a
// self-signed one, so the check is turned off for the duration of a test and
// restored after (bun test runs every package in one process).
async function withSelfSigned(fn) {
  const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
  try { return await fn() } finally {
    if (prev === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev
  }
}

async function until(fn, ms = 2000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting for the verb")
    await new Promise((r) => setTimeout(r, 10))
  }
}

test("all 12 added channels post their documented shape", async () => {
  await send({ type: "pushplus", token: "tk", topic: "grp" }, m)
  expect(calls.at(-1).url).toBe("https://www.pushplus.plus/send")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ token: "tk", title: "T", content: "T\nB", template: "txt", topic: "grp" })

  await send({ type: "slack", url: "https://hooks.slack.com/services/x" }, m)
  expect(JSON.parse(calls.at(-1).body)).toEqual({ text: "*T*\nB" })

  await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)
  expect(calls.at(-1).url).toBe("https://discord.com/api/webhooks/1/x?wait=true")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ content: "**T**\nB", allowed_mentions: { parse: [] } })

  await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1", topicIds: "12, 34" }, m)
  expect(calls.at(-1).url).toBe("https://wxpusher.zjiecode.com/api/send/message")
  expect(JSON.parse(calls.at(-1).body)).toMatchObject({ appToken: "AT_x", uids: ["UID_1"], topicIds: [12, 34], contentType: 1, summary: "T", content: "T\nB" })

  await send({ type: "pushdeer", pushKey: "pd", server: "https://pd.example.com/?k=v" }, m)
  expect(calls.at(-1).url).toBe("https://pd.example.com/message/push?k=v")
  expect(calls.at(-1).body).toBe("pushkey=pd&text=T&desp=T%0AB&type=text")

  await send({ type: "qmsg", key: "qk", qq: "123" }, m)
  expect(calls.at(-1).url).toBe("https://qmsg.zendee.cn/send/qk")
  expect(calls.at(-1).body).toBe("msg=T%0AB&qq=123")

  await send({ type: "meow", nickname: "nick", server: "https://meow.example.com/" }, m)
  expect(calls.at(-1).url).toBe("https://meow.example.com/nick")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ title: "T", msg: "T\nB" })

  await send({ type: "kook", token: "kt", targetId: "chan" }, m)
  expect(calls.at(-1).url).toBe("https://www.kookapp.cn/api/v3/message/create")
  expect(calls.at(-1).init.headers.authorization).toBe("Bot kt")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ target_id: "chan", content: "T\nB" })

  await send({ type: "onebot", server: "http://127.0.0.1:5700?access_token=x", target: "12345", messageType: "group" }, m)
  expect(calls.at(-1).url).toBe("http://127.0.0.1:5700/send_msg?access_token=x")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ message_type: "group", message: "T\nB", auto_escape: true, group_id: 12345 })

  await send({ type: "matrix", server: "https://matrix.example.com", roomId: "!a:example.com", token: "mt" }, m)
  expect(calls.at(-1).init.method).toBe("PUT")
  expect(calls.at(-1).url).toMatch(/^https:\/\/matrix\.example\.com\/_matrix\/client\/v3\/rooms\/!a%3Aexample\.com\/send\/m\.room\.message\/magpie\d+/)
  expect(calls.at(-1).init.headers.authorization).toBe("Bearer mt")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ msgtype: "m.text", body: "T\nB" })

  await send({ type: "pushover", token: "pt", user: "pu" }, m)
  expect(calls.at(-1).url).toBe("https://api.pushover.net/1/messages.json")
  expect(calls.at(-1).body).toBe("token=pt&user=pu&title=T&message=B")
})

test("each channel reads its own success code: WxPusher 1000, Pushover status 1, OneBot retcode 0, the rest code 0/200", async () => {
  // WxPusher: 1000 is success, any other number is a business error
  answer = () => Response.json({ code: 1000 })
  expect((await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1" }, m)).ok).toBe(true)
  answer = () => Response.json({ code: 0 })
  expect((await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1" }, m)).ok).toBe(false)
  answer = () => Response.json({ code: 1001, msg: "bad appToken" })
  const wx = await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1" }, m)
  expect(wx.ok).toBe(false)
  expect(wx.error).toContain("bad appToken")

  // Pushover: status 1 is success, status 0 is refusal
  answer = () => Response.json({ status: 1 })
  expect((await send({ type: "pushover", token: "t", user: "u" }, m)).ok).toBe(true)
  answer = () => Response.json({ status: 0, errors: { token: "invalid application token" } })
  const po = await send({ type: "pushover", token: "t", user: "u" }, m)
  expect(po.ok).toBe(false)
  expect(po.error).toContain("invalid application token")

  // OneBot 11: retcode 0 is success; a non-zero retcode is an error even when it is 1000
  answer = () => Response.json({ status: "ok", retcode: 0, data: {} })
  expect((await send({ type: "onebot", server: "http://127.0.0.1:5700", target: "1" }, m)).ok).toBe(true)
  answer = () => Response.json({ status: "failed", retcode: 1400 })
  expect((await send({ type: "onebot", server: "http://127.0.0.1:5700", target: "1" }, m)).ok).toBe(false)
  answer = () => Response.json({ status: "failed", retcode: 1000, message: "bad" })
  expect((await send({ type: "onebot", server: "http://127.0.0.1:5700", target: "1" }, m)).ok).toBe(false)

  // PushPlus: code 200 is success; code 1 is "token is invalid", not a success
  answer = () => Response.json({ code: 200, msg: "执行成功" })
  expect((await send({ type: "pushplus", token: "tk" }, m)).ok).toBe(true)
  answer = () => Response.json({ code: 1, msg: "token不存在" })
  expect((await send({ type: "pushplus", token: "tk" }, m)).ok).toBe(false)

  // PushDeer / Qmsg / KOOK: code 0 is success, code 1 is an error (1 used to pass for every channel)
  for (const cfg of [
    { type: "pushdeer", pushKey: "pk" },
    { type: "qmsg", key: "qk" },
    { type: "kook", token: "kt", targetId: "id" },
  ]) {
    answer = () => Response.json({ code: 0 })
    expect((await send(cfg, m)).ok, cfg.type + " ok").toBe(true)
    answer = () => Response.json({ code: 1, msg: "nope" })
    expect((await send(cfg, m)).ok, cfg.type + " code 1").toBe(false)
  }

  // a channel with the ordinary rule still rejects errcode 1 (the global relaxation is gone)
  answer = () => Response.json({ errcode: 1, errmsg: "nope" })
  expect((await send({ type: "dingtalk", webhook: "https://d" }, m)).ok).toBe(false)
})

test("Slack's plain ok, Discord's message object and Matrix's event_id are success; HTTP errors are not", async () => {
  answer = () => new Response("ok", { status: 200 })
  expect((await send({ type: "slack", url: "https://hooks.slack.com/services/x" }, m)).ok).toBe(true)
  answer = () => new Response("invalid_payload", { status: 400 })
  expect((await send({ type: "slack", url: "https://hooks.slack.com/services/x" }, m)).ok).toBe(false)

  answer = () => new Response(null, { status: 204 })
  expect((await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)).ok).toBe(false)
  answer = () => Response.json({ id: "123" })
  expect((await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)).ok).toBe(true)
  answer = () => Response.json({ code: 50035, message: "Invalid Form Body" }, { status: 400 })
  expect((await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)).ok).toBe(false)

  answer = () => Response.json({ event_id: "$e" })
  expect((await send({ type: "matrix", server: "https://m", roomId: "!a:b", token: "t" }, m)).ok).toBe(true)
  answer = () => Response.json({ errcode: "M_FORBIDDEN", error: "nope" }, { status: 403 })
  expect((await send({ type: "matrix", server: "https://m", roomId: "!a:b", token: "t" }, m)).ok).toBe(false)

  answer = () => new Response("not found", { status: 404 })
  expect((await send({ type: "meow", nickname: "n" }, m)).ok).toBe(false)
})

test("a failed request never echoes credentials from the endpoint URL in its error", async () => {
  answer = () => { throw new Error("cannot reach https://user:secret@hooks.example/x?token=SECRET123&key=kk") }
  const r = await send({ type: "webhook", url: "https://hooks.example/x" }, m)
  expect(r.ok).toBe(false)
  expect(r.error).not.toContain("secret")
  expect(r.error).not.toContain("SECRET123")
  expect(r.error).not.toContain("user:pass")
  expect(r.error).toContain("[redacted]")

  // a service error body that echoes a token-bearing URL is redacted too
  answer = () => Response.json({ code: 400, msg: "failed: https://h.example/x?token=SECRET123" })
  const r2 = await send({ type: "pushplus", token: "tk" }, m)
  expect(r2.ok).toBe(false)
  expect(r2.error).not.toContain("SECRET123")
})

test("all 21 channels from PR#2 are usable when configured", () => {
  const valid = {
    ntfy: { type: "ntfy", topic: "x" },
    bark: { type: "bark", key: "k" },
    gotify: { type: "gotify", server: "https://g", token: "t" },
    serverchan: { type: "serverchan", key: "SCT1" },
    feishu: { type: "feishu", webhook: "https://f" },
    dingtalk: { type: "dingtalk", webhook: "https://d" },
    wecom: { type: "wecom", webhook: "https://w" },
    telegram: { type: "telegram", token: "1:a", chatId: 1 },
    webhook: { type: "webhook", url: "https://h" },
    pushplus: { type: "pushplus", token: "t" },
    slack: { type: "slack", url: "https://s" },
    discord: { type: "discord", url: "https://d" },
    wxpusher: { type: "wxpusher", appToken: "AT_1", uid: "U1" },
    pushdeer: { type: "pushdeer", pushKey: "p" },
    qmsg: { type: "qmsg", key: "k" },
    meow: { type: "meow", nickname: "n" },
    kook: { type: "kook", token: "t", targetId: "id" },
    onebot: { type: "onebot", server: "http://127.0.0.1:5700", target: "1" },
    matrix: { type: "matrix", server: "https://m", roomId: "!a:b", token: "t" },
    pushover: { type: "pushover", token: "t", user: "u" },
    smtp: { type: "smtp", host: "smtp.example.com", port: 465, from: "a@b.com", to: "c@d.com" },
  }
  expect(Object.keys(valid)).toHaveLength(21)
  for (const [type, c] of Object.entries(valid)) expect(usable(c), type).toBe(true)
  expect(usable({ type: "slack" })).toBe(false)
  expect(usable({ type: "smtp", host: "h", port: 465, from: "a@b.com" })).toBe(false)
})

test("usable(): a WxPusher channel without a uid or valid topicIds is dropped, like the page shows", () => {
  expect(usable({ type: "wxpusher", appToken: "AT_x" })).toBe(false)
  expect(usable({ type: "wxpusher", appToken: "AT_x", topicIds: "abc" })).toBe(false)
  expect(usable({ type: "wxpusher", appToken: "AT_x", topicIds: "0, -3" })).toBe(false)
  expect(usable({ type: "wxpusher", appToken: "AT_x", topicIds: "1,2,3,4,5,6" })).toBe(false)
  expect(usable({ type: "wxpusher", appToken: "AT_x", uid: "U1" })).toBe(true)
  expect(usable({ type: "wxpusher", appToken: "AT_x", topicIds: "1, 2" })).toBe(true)
  expect(usable({ type: "wxpusher", appToken: "AT_x", uid: "U1", topicIds: "abc" })).toBe(false)
})

test("every one of the 20 HTTP channels reports success on its own success body and failure on an error status", async () => {
  const success = {
    pushplus: { code: 200 }, wxpusher: { code: 1000 }, pushdeer: { code: 0 }, qmsg: { code: 0 },
    kook: { code: 0 }, onebot: { retcode: 0 }, pushover: { status: 1 }, discord: { id: "123" },
  }
  const cfgs = [
    { type: "ntfy", topic: "x" }, { type: "bark", key: "k" }, { type: "gotify", server: "https://g", token: "t" },
    { type: "serverchan", key: "SCT1" }, { type: "feishu", webhook: "https://f" }, { type: "dingtalk", webhook: "https://d" },
    { type: "wecom", webhook: "https://w" }, { type: "telegram", token: "1:a", chatId: 1 }, { type: "webhook", url: "https://h" },
    { type: "pushplus", token: "t" }, { type: "slack", url: "https://s" }, { type: "discord", url: "https://d" },
    { type: "wxpusher", appToken: "AT_1", uid: "U1" }, { type: "pushdeer", pushKey: "p" }, { type: "qmsg", key: "k" },
    { type: "meow", nickname: "n" }, { type: "kook", token: "t", targetId: "id" },
    { type: "onebot", server: "http://127.0.0.1:5700", target: "1" },
    { type: "matrix", server: "https://m", roomId: "!a:b", token: "t" },
    { type: "pushover", token: "t", user: "u" },
  ]
  for (const cfg of cfgs) {
    answer = () => Response.json(success[cfg.type] ?? {})
    expect((await send(cfg, m)).ok, cfg.type + " success body").toBe(true)
    answer = () => new Response("denied", { status: 401 })
    expect((await send(cfg, m)).ok, cfg.type + " HTTP 401").toBe(false)
  }
})

const smtpPlan = (extra = {}) => buildSmtp({ host: "smtp.example.com", port: 465, from: "Notify <a@b.com>", to: "c@d.com, E <e@f.com>", ...extra }, m)

test("SMTP plan rejects CRLF injection and bad ports; builds envelope + base64 MIME", () => {
  const p = smtpPlan({ user: "u", pass: "p", secure: "starttls" })
  expect(p.from).toBe("a@b.com")
  expect(p.to).toEqual(["c@d.com", "e@f.com"])
  expect(p.secure).toBe("starttls")
  expect(p.data).toContain("From: Notify <a@b.com>")
  expect(p.data).toContain(`Subject: =?UTF-8?B?${b64("T")}?=`)
  expect(p.data).toContain(b64("T\nB"))
  expect(() => smtpPlan({ from: "a@b.com\r\nBcc: x@y.com" })).toThrow()
  expect(() => smtpPlan({ to: "a@b.com>, <x@y.com" })).toThrow()
  expect(() => smtpPlan({ port: 70000 })).toThrow()
})

test("SMTP recipients accept quoted display names with commas, and refuse an empty entry", () => {
  const p = smtpPlan({ to: '"Foo, Bar" <a@b.com>; second@c.com' })
  expect(p.to).toEqual(["a@b.com", "second@c.com"])
  expect(p.data).toContain('To: "Foo, Bar" <a@b.com>, second@c.com')
  // a comma inside the quoted name does not split the recipient
  expect(smtpPlan({ to: '"Doe, John" <j@d.com>, k@e.com' }).to).toEqual(["j@d.com", "k@e.com"])
  expect(() => smtpPlan({ to: "a@b.com,,c@d.com" })).toThrow()
  expect(() => smtpPlan({ to: "a@b.com," })).toThrow()
})

test("SMTP plan refuses half an AUTH pair, an unknown secure mode and a bad port", () => {
  expect(() => smtpPlan({ user: "u" })).toThrow(/user and pass/)
  expect(() => smtpPlan({ pass: "p" })).toThrow(/user and pass/)
  expect(smtpPlan({ user: "u", pass: "p" }).secure).toBe("ssl")
  expect(smtpPlan({}).secure).toBe("ssl")
  expect(smtpPlan({ secure: "starttls" }).secure).toBe("starttls")
  expect(() => smtpPlan({ secure: "tls" })).toThrow(/secure/)
  expect(() => smtpPlan({ port: 0 })).toThrow(/port/)
  expect(() => smtpPlan({ port: "abc" })).toThrow(/port/)
})

// ---- fake SMTP servers -----------------------------------------------------

function smtpDialog(sock, log, opts = {}) {
  let buf = "", inData = false, authStep = 0
  const where = opts.where ?? "plain"
  const onData = (chunk) => {
    buf += chunk.toString("utf8")
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      const raw = buf.slice(0, i + 1)
      buf = buf.slice(i + 1)
      const line = raw.replace(/\r?\n$/, "")
      if (inData) {
        if (line === ".") { inData = false; sock.write("250 queued\r\n") }
        else log.data += line + "\n"
        continue
      }
      log.lines.push({ where, line })
      if (line.startsWith("EHLO") || line.startsWith("HELO")) {
        if (opts.smtputf8) sock.write("250-fake\r\n250-SMTPUTF8\r\n250 AUTH LOGIN\r\n")
        else sock.write("250-fake\r\n250 AUTH LOGIN\r\n")
      }
      else if (line === "STARTTLS") {
        if (opts.failTls) { sock.write("220 ready\r\n"); setTimeout(() => sock.destroy(), 10); return }
        if (!opts.starttls) { sock.write("502 no tls\r\n"); return }
        sock.write("220 ready\r\n")
        sock.removeListener("data", onData)
        const secure = new TLSSocket(sock, { isServer: true, key: cert.key, cert: cert.cert })
        secure.on("error", () => {})
        smtpDialog(secure, log, { ...opts, where: "tls", starttls: false })
        return
      } else if (authStep === 1) { authStep = 2; sock.write("334 " + b64("Password:") + "\r\n") }
      else if (authStep === 2) { authStep = 0; sock.write("235 ok\r\n") }
      else if (line === "AUTH LOGIN") { authStep = 1; sock.write("334 " + b64("Username:") + "\r\n") }
      else if (line.startsWith("MAIL FROM")) sock.write("250 ok\r\n")
      else if (line.startsWith("RCPT TO")) sock.write(`${opts.rcptCode ?? 250} ok\r\n`)
      else if (line === "DATA") { inData = true; log.dataWhere = where; sock.write("354 go\r\n") }
      else if (line === "QUIT") { sock.write("221 bye\r\n"); setTimeout(() => sock.end(), 10) }
      else sock.write("250 ok\r\n")
    }
  }
  sock.on("data", onData)
}

function startSmtp(opts = {}) {
  const log = { lines: [], data: "", dataWhere: null }
  const sockets = new Set()
  const onConn = (sock) => {
    sockets.add(sock)
    sock.on("close", () => sockets.delete(sock))
    sock.on("error", () => {})
    if (opts.silent) return // accept the connection and never speak
    sock.write("220 fake ready\r\n")
    if (opts.closeAfterGreeting) { setTimeout(() => sock.destroy(), 10); return }
    smtpDialog(sock, log, { ...opts, where: opts.ssl ? "tls" : "plain" })
  }
  const server = opts.ssl && cert ? createTlsServer({ key: cert.key, cert: cert.cert }, onConn) : createServer(onConn)
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      port: server.address().port,
      log,
      close() {
        for (const s of sockets) s.destroy()
        return new Promise((r) => server.close(() => r()))
      },
    }))
  })
}

test("SMTP none-mode delivery walks AUTH LOGIN, MAIL/RCPT envelopes and QUIT", async () => {
  const s = await startSmtp({})
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", user: "u", pass: "p", from: "A <a@b.com>", to: "c@d.com, E <e@f.com>" }, m)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await until(() => s.log.lines.some((l) => l.line === "QUIT"))
    expect(s.log.lines.filter((l) => l.where === "plain").map((l) => l.line)).toEqual([
      "EHLO magpie-notify", "AUTH LOGIN", b64("u"), b64("p"),
      "MAIL FROM:<a@b.com>", "RCPT TO:<c@d.com>", "RCPT TO:<e@f.com>", "DATA", "QUIT",
    ])
    expect(s.log.data).toContain(b64("T\nB"))
    expect(s.log.dataWhere).toBe("plain")
  } finally { await s.close() }
})

test("SMTP SSL delivery runs the whole session over TLS, with AUTH and the mail", async () => {
  if (!cert) return
  await withSelfSigned(async () => {
    const s = await startSmtp({ ssl: true })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "ssl", user: "u", pass: "p", from: "A <a@b.com>", to: "c@d.com" }, m)
      expect(r.ok, JSON.stringify(r)).toBe(true)
      await until(() => s.log.lines.some((l) => l.line === "QUIT"))
      expect(s.log.lines.filter((l) => l.where === "tls").map((l) => l.line)).toEqual([
        "EHLO magpie-notify", "AUTH LOGIN", b64("u"), b64("p"),
        "MAIL FROM:<a@b.com>", "RCPT TO:<c@d.com>", "DATA", "QUIT",
      ])
      expect(s.log.data).toContain(b64("T\nB"))
      expect(s.log.dataWhere).toBe("tls")
    } finally { await s.close() }
  })
})

test("SMTP STARTTLS upgrades before EHLO/AUTH/MAIL and every later verb rides the TLS socket", async () => {
  if (!cert) return
  await withSelfSigned(async () => {
    const s = await startSmtp({ starttls: true })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "starttls", user: "u", pass: "p", from: "A <a@b.com>", to: "c@d.com, E <e@f.com>" }, m)
      expect(r.ok, JSON.stringify(r)).toBe(true)
      await until(() => s.log.lines.some((l) => l.line === "QUIT"))
      const plain = s.log.lines.filter((l) => l.where === "plain").map((l) => l.line)
      const tlsLines = s.log.lines.filter((l) => l.where === "tls").map((l) => l.line)
      // the plaintext side hears only the greeting handshake; nothing after STARTTLS
      expect(plain).toEqual(["EHLO magpie-notify", "STARTTLS"])
      expect(tlsLines).toEqual([
        "EHLO magpie-notify", "AUTH LOGIN", b64("u"), b64("p"),
        "MAIL FROM:<a@b.com>", "RCPT TO:<c@d.com>", "RCPT TO:<e@f.com>", "DATA", "QUIT",
      ])
      expect(s.log.dataWhere).toBe("tls")
      expect(s.log.data).toContain(b64("T\nB"))
    } finally { await s.close() }
  })
})

test("SMTP STARTTLS handshake failure returns failure, never success", async () => {
  if (!cert) return
  await withSelfSigned(async () => {
    const s = await startSmtp({ starttls: true, failTls: true })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "starttls", from: "a@b.com", to: "c@d.com" }, m)
      expect(r.ok).toBe(false)
      expect(String(r.error).length).toBeGreaterThan(0)
      // after the failed handshake no plaintext AUTH/MAIL/QUIT was ever sent
      expect(s.log.lines.some((l) => /^(AUTH|MAIL FROM|RCPT TO|DATA|QUIT)/.test(l.line))).toBe(false)
    } finally { await s.close() }
  })
})

test("a server that drops the connection after the greeting fails the send cleanly", async () => {
  const s = await startSmtp({ closeAfterGreeting: true })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
  } finally { await s.close() }
})

test("an SMTP server that never answers times the send out", async () => {
  const s = await startSmtp({ silent: true })
  try {
    const t0 = Date.now()
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
    expect(r.error).toContain("timed out")
    expect(Date.now() - t0).toBeGreaterThan(9000)
  } finally { await s.close() }
}, 15000)

test("an SMTP channel with only one of user/pass is refused, not sent with an empty secret", async () => {
  const r = await send({ type: "smtp", host: "127.0.0.1", port: 1, secure: "none", user: "u", from: "a@b.com", to: "c@d.com" }, m)
  expect(r.ok).toBe(false)
  expect(r.error).toContain("user and pass")
  const r2 = await send({ type: "smtp", host: "127.0.0.1", port: 1, secure: "none", pass: "p", from: "a@b.com", to: "c@d.com" }, m)
  expect(r2.ok).toBe(false)
  expect(r2.error).toContain("user and pass")
})

// ---- regression tests for the confirmed PR#20 issues ------------------------

test("SMTP TCP connect phase times out and rejects instead of hanging", async () => {
  // 192.0.2.1 is TEST-NET-1 (unroutable); on this host a SYN to an unused
  // port stays pending forever, so only the send timeout can end it.
  const t0 = Date.now()
  const r = await Promise.race([
    send({ type: "smtp", host: "192.0.2.1", port: 13579, secure: "none", from: "a@b.com", to: "c@d.com" }, m),
    new Promise((_, reject) => setTimeout(() => reject(new Error("connect phase hung past the timeout")), 12_000)),
  ])
  expect(r.ok).toBe(false)
  expect(String(r.error)).toContain("timed out")
  expect(Date.now() - t0).toBeGreaterThan(9000)
}, 15000)

test("SMTP RCPT TO accepts 250, 251 and 252, rejects 550", async () => {
  const s = await startSmtp({ rcptCode: 251 })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok, JSON.stringify(r)).toBe(true)
  } finally { await s.close() }
  const s2 = await startSmtp({ rcptCode: 252 })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s2.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok, JSON.stringify(r)).toBe(true)
  } finally { await s2.close() }
  const s3 = await startSmtp({ rcptCode: 550 })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s3.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain("550")
  } finally { await s3.close() }
})

test("SMTP negotiates SMTPUTF8 from a multiline EHLO and allows non-ASCII addresses and headers", async () => {
  const s = await startSmtp({ smtputf8: true })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "通知 <发件人@例子.中国>", to: "收件人@例子.中国" },
      { title: "任务完成 🎉", body: "详情见附件", ok: true })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await until(() => s.log.lines.some((l) => l.line === "QUIT"))
    expect(s.log.lines.map((l) => l.line)).toContain("MAIL FROM:<发件人@例子.中国> SMTPUTF8")
    expect(s.log.lines.map((l) => l.line)).toContain("RCPT TO:<收件人@例子.中国>")
    // non-ASCII display name and long Subject are RFC 2047 encoded and folded
    expect(s.log.data).toContain("=?UTF-8?B?")
    expect(s.log.data.split("\r\n").every((l) => l.length <= 998)).toBe(true)
  } finally { await s.close() }
})

test("SMTP refuses non-ASCII addresses when the server does not advertise SMTPUTF8", async () => {
  const s = await startSmtp({})
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "收件人@例子.中国" }, m)
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain("SMTPUTF8")
    expect(s.log.lines.some((l) => l.line.startsWith("MAIL FROM"))).toBe(false)
  } finally { await s.close() }
})

test("SMTP encodes and folds Subject, From and To headers for long and non-ASCII values", () => {
  const long = "任务完成 ".repeat(60)
  const p = buildSmtp({ host: "smtp.example.com", port: 465, from: '"张三, 通知" <sender@example.com>', to: '"李四, 同事" <a@example.com>, 长显示名称'.replace("长显示名称", '"王五" <b@example.com>') },
    { title: long, body: "B", ok: true })
  const head = p.data.split("\r\n\r\n")[0]
  const lines = head.split("\r\n")
  expect(lines.every((l) => l.length <= 998)).toBe(true)
  // no raw non-ASCII in the header block; encoded words only
  expect(/[^\x20-\x7e\r\n]/.test(head)).toBe(false)
  const si = lines.findIndex((l) => l.startsWith("Subject:"))
  const subject = lines.slice(si).filter((l, i) => i === 0 || /^[ 	]/.test(l)).join("").replace(/^Subject:/, "").trim()
  expect(subject).toContain("=?UTF-8?B?")
  expect(subject.split("=?UTF-8?B?").slice(1).every((chunk) => chunk.split("?=")[0].length <= 76)).toBe(true)
  const decoded = subject.replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8")).replace(/\s+/g, "")
  expect(decoded).toBe(long.replace(/\s+/g, ""))
  expect(p.from).toBe("sender@example.com")
  expect(p.to).toEqual(["a@example.com", "b@example.com"])
})

test("HTTP channels with explicit codes require a strict match and reject empty, non-JSON or missing code", async () => {
  const cfg = { type: "pushplus", token: "tk" }
  for (const body of [
    new Response(null, { status: 200 }),
    new Response("", { status: 200 }),
    new Response("ok", { status: 200 }),
    Response.json({}),
    Response.json({ code: "200" }),
    Response.json({ code: 201 }),
    Response.json({ code: 0 }),
    Response.json({ code: 1, msg: "token不存在" }),
  ]) {
    answer = () => body
    expect((await send(cfg, m)).ok, "pushplus should reject " + JSON.stringify(body)).toBe(false)
  }
  answer = () => Response.json({ code: 200 })
  expect((await send(cfg, m)).ok).toBe(true)

  for (const [c, key, success] of [
    [{ type: "wxpusher", appToken: "AT_x", uid: "U1" }, "code", 1000],
    [{ type: "pushdeer", pushKey: "pk" }, "code", 0],
    [{ type: "qmsg", key: "qk" }, "code", 0],
    [{ type: "kook", token: "kt", targetId: "id" }, "code", 0],
    [{ type: "onebot", server: "http://127.0.0.1:5700", target: "1" }, "retcode", 0],
    [{ type: "pushover", token: "t", user: "u" }, "status", 1],
  ]) {
    answer = () => new Response("ok", { status: 200 })
    expect((await send(c, m)).ok, c.type + " non-JSON").toBe(false)
    answer = () => Response.json({})
    expect((await send(c, m)).ok, c.type + " missing " + key).toBe(false)
    answer = () => Response.json({ [key]: success })
    expect((await send(c, m)).ok, c.type + " exact " + success).toBe(true)
    answer = () => Response.json({ [key]: String(success) })
    expect((await send(c, m)).ok, c.type + " string code").toBe(false)
  }
})

test("Discord sets wait=true, disables mentions, confirms via message object and caps content at 2000", async () => {
  answer = () => Response.json({ id: "123", content: "..." })
  const r = await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)
  expect(r.ok).toBe(true)
  const url = calls.at(-1).url
  expect(url).toContain("wait=true")
  const body = JSON.parse(calls.at(-1).body)
  expect(body.allowed_mentions).toEqual({ parse: [] })
  expect(body.content).toBe("**T**\nB")

  // 204 / plain ok / empty object is not proof the message was delivered
  for (const resp of [new Response(null, { status: 204 }), new Response("ok", { status: 200 }), Response.json({})]) {
    answer = () => resp
    expect((await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)).ok).toBe(false)
  }
  answer = () => Response.json({ code: 50035, message: "Invalid Form Body" }, { status: 400 })
  expect((await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)).ok).toBe(false)

  answer = () => Response.json({ id: "1" })
  const long = "字".repeat(2500)
  await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, { title: "T", body: long, ok: true })
  const sent = JSON.parse(calls.at(-1).body).content
  expect(Array.from(sent).length).toBeLessThanOrEqual(2000)
  expect(sent.endsWith("…")).toBe(true)
})

test("Pushover caps title at 250 and message at 1024 UTF-8 characters and never duplicates the title", async () => {
  answer = () => Response.json({ status: 1 })
  await send({ type: "pushover", token: "pt", user: "pu" }, m)
  const body = new URLSearchParams(calls.at(-1).body)
  expect(body.get("title")).toBe("T")
  expect(body.get("message")).toBe("B")

  const long = "汉".repeat(1500)
  await send({ type: "pushover", token: "pt", user: "pu" }, { title: "标" .repeat(400), body: long, ok: true })
  const cut = new URLSearchParams(calls.at(-1).body)
  expect(Array.from(cut.get("title")).length).toBeLessThanOrEqual(250)
  expect(Array.from(cut.get("message")).length).toBeLessThanOrEqual(1024)
  expect(cut.get("message")).not.toContain(cut.get("title"))
  expect(cut.get("message").endsWith("…")).toBe(true)
})

test("WxPusher needs a UID or positive numeric Topic IDs (at most 5) before sending", async () => {
  answer = () => Response.json({ code: 1000 })
  for (const c of [
    { type: "wxpusher", appToken: "AT_x" },
    { type: "wxpusher", appToken: "AT_x", topicIds: "" },
    { type: "wxpusher", appToken: "AT_x", topicIds: "abc" },
    { type: "wxpusher", appToken: "AT_x", topicIds: "0, -1" },
    { type: "wxpusher", appToken: "AT_x", topicIds: "1,2,3,4,5,6" },
  ]) {
    const n = calls.length
    const r = await send(c, m)
    expect(r.ok, JSON.stringify(c)).toBe(false)
    expect(calls.length, JSON.stringify(c) + " must not send").toBe(n)
  }
  await send({ type: "wxpusher", appToken: "AT_x", topicIds: "1, 2, 3, 4, 5" }, m)
  expect(JSON.parse(calls.at(-1).body).topicIds).toEqual([1, 2, 3, 4, 5])
  await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1", topicIds: "12, 34" }, m)
  expect(JSON.parse(calls.at(-1).body)).toMatchObject({ uids: ["UID_1"], topicIds: [12, 34] })
  expect((await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1", topicIds: "12, abc" }, m)).ok).toBe(false)
})

test("a request with custom auth headers cannot leak them across a cross-origin 307/308 redirect", async () => {
  const { createServer } = await import("node:http")
  const seen = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    if (req.url.startsWith("/start")) {
      res.writeHead(307, { location: `http://127.0.0.1:${server.address().port}/collect` })
      res.end()
    } else {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    }
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const origin = `http://localhost:${server.address().port}`
  globalThis.fetch = realFetch
  try {
    const r = await send({ type: "webhook", url: `${origin}/start`, headers: { authorization: "Bearer {{SECRET_redirect_token}}" } }, m)
    expect(r.ok).toBe(false)
    expect(seen).toHaveLength(1)
    expect(String(r.error)).not.toContain("{{SECRET_redirect_token}}")
    expect(seen[0].url).toBe("/start")
    // 307 and a token-bearing URL cannot leak credentials across origins either
    seen.length = 0
    const r2 = await send({ type: "dingtalk", webhook: `${origin}/start?access_token={{SECRET_ding_token}}` }, m)
    expect(r2.ok).toBe(false)
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe("/start?access_token={{SECRET_ding_token}}")
  } finally {
    await new Promise((r) => server.close(r))
  }
}, 15000)

test("a custom-auth request does not follow a cross-origin 308 redirect", async () => {
  const { createServer } = await import("node:http")
  const hits = []
  const server = createServer((req, res) => {
    hits.push({ url: req.url, headers: req.headers })
    res.writeHead(308, { location: "http://127.0.0.1:1/collect" })
    res.end()
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  globalThis.fetch = realFetch
  try {
    expect((await send({ type: "gotify", server: `http://127.0.0.1:${server.address().port}`, token: "{{SECRET_gotify_token}}" }, m)).ok).toBe(false)
    expect(hits).toHaveLength(1)
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test("error text redacts credentials in URL paths, query strings, headers and bodies", async () => {
  answer = () => { throw new Error("failed at https://hooks.example/key/{{SECRET_path_token}}/send?token={{SECRET_query_token}} with Bearer {{SECRET_header_token}}") }
  const r = await send({ type: "webhook", url: "https://hooks.example/x" }, m)
  expect(r.ok).toBe(false)
  for (const s of ["{{SECRET_path_token}}", "{{SECRET_query_token}}", "{{SECRET_header_token}}"]) {
    expect(r.error).not.toContain(s)
  }
  expect(r.error).not.toContain("Bearer")
  expect(r.error).toContain("[redacted]")

  answer = () => Response.json({ msg: "bad pushkey {{SECRET_body_pushkey}} and appToken {{SECRET_body_token}}" }, { status: 400 })
  const r2 = await send({ type: "wxpusher", appToken: "AT_x", uid: "U1" }, m)
  expect(r2.error).not.toContain("{{SECRET_body_pushkey}}")
  expect(r2.error).not.toContain("{{SECRET_body_token}}")
})

test("boundary: HTTP timeout, broken JSON, missing success code, and error responses", async () => {
  answer = () => { throw new Error("The operation was aborted due to timeout") }
  const t = await send({ type: "pushplus", token: "tk" }, m)
  expect(t.ok).toBe(false)
  expect(String(t.error)).toContain("timeout")

  answer = () => new Response("{not json", { status: 200 })
  expect((await send({ type: "pushplus", token: "tk" }, m)).ok).toBe(false)
  expect((await send({ type: "pushover", token: "t", user: "u" }, m)).ok).toBe(false)

  answer = () => Response.json({ msg: "ok" }, { status: 200 })
  expect((await send({ type: "pushplus", token: "tk" }, m)).ok).toBe(false)
  expect((await send({ type: "wxpusher", appToken: "AT_x", uid: "U" }, m)).ok).toBe(false)
  expect((await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)).ok).toBe(false)

  answer = () => Response.json({ code: 200, msg: "invalid token" }, { status: 500 })
  expect((await send({ type: "pushplus", token: "tk" }, m)).ok).toBe(false)
})

test("boundary: multibyte and overlong messages are cut by code points on Discord and Pushover", async () => {
  answer = () => Response.json({ id: "1", status: 1 })
  const emoji = "🎉".repeat(2500)
  await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, { title: "T", body: emoji, ok: true })
  const d = JSON.parse(calls.at(-1).body).content
  expect(Array.from(d).length).toBeLessThanOrEqual(2000)
  expect(d.endsWith("…")).toBe(true)

  await send({ type: "pushover", token: "pt", user: "pu" }, { title: "标题".repeat(200), body: emoji, ok: true })
  const p = new URLSearchParams(calls.at(-1).body)
  expect(Array.from(p.get("title")).length).toBeLessThanOrEqual(250)
  expect(Array.from(p.get("message")).length).toBeLessThanOrEqual(1024)
})

test("boundary: SMTP disconnect mid-session and bad greeting are clean failures", async () => {
  const s = await startSmtp({ closeAfterGreeting: true })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
    expect(String(r.error).length).toBeGreaterThan(0)
  } finally { await s.close() }
})
