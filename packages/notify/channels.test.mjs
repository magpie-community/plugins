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
    matrix: { event_id: "$abc:example.com" },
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

// The display name and the addr-spec are parsed and validated apart, so the
// display half can never change what the envelope half means. An unquoted comma
// is a list separator and is refused inside one mailbox ("Doe, John <a@b.com>"
// is not one display name); the quoted form stays legal. Everything below runs
// against buildSmtp's grammar — no socket, no server.
test("SMTP mailbox grammar: accepts the legal forms, refuses the ambiguous ones", () => {
  const plan = (o) => buildSmtp({ host: "h", port: 465, from: "a@b.com", to: "c@d.com", ...o }, m)
  // accepts: a plain display name, a bare address, a quoted name with a comma,
  // a name with a dot ("Dr. Who"), a non-ASCII name, and a legal quoted-pair
  expect(plan({ from: "Notify <a@example.com>" }).from).toBe("a@example.com")
  expect(plan({ from: "张三 <a@example.com>" }).from).toBe("a@example.com")
  expect(plan({ from: "a@example.com" }).from).toBe("a@example.com")
  expect(plan({ from: '"Doe, John" <a@example.com>' }).from).toBe("a@example.com")
  expect(plan({ from: "Dr. Who <a@example.com>" }).from).toBe("a@example.com")
  expect(plan({ from: '"John \\"JD\\" Doe" <a@example.com>' }).from).toBe("a@example.com")
  expect(plan({ utf8: true, from: "通知 <发件人@例子.中国>" }).from).toBe("发件人@例子.中国")

  // refuses: an unquoted comma (list separator), a stray or double bracket, a
  // second angle address, an unterminated quote, a bad escape, a control char,
  // and a malformed addr-spec
  const rejects = [
    { from: "Doe, John <a@example.com>" },
    { from: '"Doe, John <a@example.com>' },
    { from: '"bad\\" <a@b.com>' },
    { from: "A <a@b.com>>" },
    { from: "A <<a@b.com>" },
    { from: "A <a@b.com> <c@d.com>" },
    { from: "a@b.com>, <x@y.com" },
    { from: "Sales: Team <a@example.com>" },
    { from: "a@example.com\r\nBcc: x@y.com" },
    { from: "A\r\nBcc: x@y.com <a@b.com>" },
    { from: ".a@b.com" },
    { from: "a..b@example.com" },
    { from: "a@example.com." },
    { from: "a@example" },
    { from: "a@b@c.com" },
    { to: "a@b.com,,c@d.com" },
    { to: '"A <a@b.com>' },
    { to: "A <a@b.com> <c@d.com>" },
  ]
  for (const o of rejects) expect(() => plan(o), JSON.stringify(o)).toThrow()
})

// The addr-spec is serialized outside the RFC 2047 encoded-word: the display name
// is encoded, the address is not, and SMTP envelopes match the parsed addr-spec.
test("SMTP envelope address equals the parsed addr-spec, outside the RFC 2047 word", () => {
  const p = buildSmtp({ host: "h", port: 465, utf8: true, from: "张三 <sender@example.com>", to: '"李, 四" <a@example.com>, plain@example.com' }, m)
  expect(p.from).toBe("sender@example.com")
  expect(p.to).toEqual(["a@example.com", "plain@example.com"])
  const h = decodeHeaderHeaders(p.data)
  // parse each mailbox structurally: a display name (possibly RFC 2047 words,
  // possibly a quoted string with a comma) and either an <addr-spec> or a bare
  // addr-spec. Assert the decoded display name AND the exact addr-spec.
  const parseMailboxes = (v) => v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => {
    const angle = /^(.*?)\s*<([^<>]+)>$/.exec(s.trim())
    const raw = angle ? angle[1] : ""
    const addr = angle ? angle[2] : s.trim()
    return { display: decodeWords(raw), addr }
  })
  expect(parseMailboxes(h.from)).toEqual([{ display: "张三", addr: "sender@example.com" }])
  expect(parseMailboxes(h.to)).toEqual([
    { display: "李, 四", addr: "a@example.com" },
    { display: "", addr: "plain@example.com" },
  ])
  // no encoded word ever wraps an addr-spec
  const words = (h.from + h.to).match(/=\?[^?]+\?[BQ]\?[^?]*\?=/gi) ?? []
  expect(words.length).toBeGreaterThan(0)
  expect(words.every((w) => !w.includes("@"))).toBe(true)
  // decode the display name and the address back
  expect(decodeWords(h.from)).toBe("张三 <sender@example.com>")
  expect(decodeWords(h.to)).toBe("李, 四 <a@example.com>, plain@example.com")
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
        // a slow server: the extension lines and the final `250 ` land well
        // after 50ms — the reply must still be read whole
        if (opts.ehloStall) {
          sock.write("250-fake\r\n")
          setTimeout(() => {
            if (opts.ehloStall === "truncate") return // the final line never comes
            if (opts.ehloStall === "close") { sock.destroy(); return }
            if (opts.smtputf8) sock.write("250-SMTPUTF8\r\n")
            setTimeout(() => sock.write("250 AUTH LOGIN\r\n"), opts.ehloStall)
          }, opts.ehloStall)
        } else if (opts.smtputf8) sock.write("250-fake\r\n250-SMTPUTF8\r\n250 AUTH LOGIN\r\n")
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
      } else if (authStep === 1) { authStep = 2; log.authUser = line; sock.write("334 " + b64("Password:") + "\r\n") }
      else if (authStep === 2) {
        authStep = 0
        // a misbehaving server that echoes the credentials it was sent
        if (opts.authReject) sock.write(`535 rejected ${log.authUser ?? ""} ${line}\r\n`)
        else sock.write("235 ok\r\n")
      }
      else if (line === "AUTH LOGIN") { authStep = 1; sock.write("334 " + b64("Username:") + "\r\n") }
      else if (line.startsWith("MAIL FROM")) {
        // a reply landing later than the old 50ms race, and multiline
        if (opts.slowMail) {
          sock.write("250-ok\r\n")
          setTimeout(() => sock.write("250 queued\r\n"), opts.slowMail)
        } else sock.write("250 ok\r\n")
      }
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

test("SMTP none-mode refuses AUTH before connecting, and delivers without auth", async () => {
  const s = await startSmtp({})
  try {
    // Plaintext AUTH LOGIN is only Base64, not encryption: reject before a TCP
    // connection is even opened, and never send AUTH, the credentials or a
    // Base64 form of them over the wire.
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", user: "u", pass: "p", from: "A <a@b.com>", to: "c@d.com, E <e@f.com>" }, m)
    expect(r.ok, JSON.stringify(r)).toBe(false)
    expect(String(r.error)).toContain("use ssl or starttls")
    expect(String(r.error)).not.toContain(b64("u"))
    expect(String(r.error)).not.toContain(b64("p"))
    expect(s.log.lines).toHaveLength(0)
    // unauthenticated none-mode still delivers normally
    const ok = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "A <a@b.com>", to: "c@d.com, E <e@f.com>" }, m)
    expect(ok.ok, JSON.stringify(ok)).toBe(true)
    await until(() => s.log.lines.some((l) => l.line === "QUIT"))
    expect(s.log.lines.filter((l) => l.where === "plain").map((l) => l.line)).toEqual([
      "EHLO magpie-notify",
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

test("SMTP an AUTH failure reply that echoes the credentials is redacted", async () => {
  if (!cert) return
  await withSelfSigned(async () => {
    const s = await startSmtp({ authReject: true, ssl: true })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "ssl", user: "alice-smtp-user", pass: "sup3r-smtp-secret", from: "a@b.com", to: "c@d.com" }, m)
      expect(r.ok).toBe(false)
      expect(String(r.error)).toContain("535")
      expect(String(r.error)).not.toContain("sup3r-smtp-secret")
      expect(String(r.error)).not.toContain(b64("sup3r-smtp-secret"))
      expect(String(r.error)).not.toContain(b64("alice-smtp-user"))
    } finally { await s.close() }
  })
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
  // the same half-pair rule holds for TLS modes (and is refused before any connect)
  for (const secure of ["ssl", "starttls"]) {
    const a = await send({ type: "smtp", host: "127.0.0.1", port: 1, secure, user: "u", from: "a@b.com", to: "c@d.com" }, m)
    expect(a.ok).toBe(false)
    expect(a.error).toContain("user and pass")
    const b = await send({ type: "smtp", host: "127.0.0.1", port: 1, secure, pass: "p", from: "a@b.com", to: "c@d.com" }, m)
    expect(b.ok).toBe(false)
    expect(b.error).toContain("user and pass")
  }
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

test("SMTP RCPT TO accepts 250 and 251 only; 252, 4xx and 5xx are failures", async () => {
  for (const rcptCode of [250, 251]) {
    const s = await startSmtp({ rcptCode })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
      expect(r.ok, `${rcptCode} ${JSON.stringify(r)}`).toBe(true)
    } finally { await s.close() }
  }
  // RFC 5321: 252 is a VRFY/EXPN answer, not an acceptance of a recipient
  for (const rcptCode of [252, 450, 550]) {
    const s = await startSmtp({ rcptCode })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
      expect(r.ok, `${rcptCode} must refuse`).toBe(false)
      expect(String(r.error)).toContain(String(rcptCode))
    } finally { await s.close() }
  }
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

// ---- multiline replies: no fixed 50ms assumption ----------------------------

test("SMTP reads a multiline EHLO whole when its lines land slower than 50ms", async () => {
  if (!cert) return
  await withSelfSigned(async () => {
    const s = await startSmtp({ smtputf8: true, ehloStall: 120, ssl: true })
    try {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "ssl", user: "u", pass: "p", from: "a@b.com", to: "c@d.com" }, m)
      expect(r.ok, JSON.stringify(r)).toBe(true)
      await until(() => s.log.lines.some((l) => l.line === "QUIT"))
      // AUTH rode its own 334s, not leftover EHLO lines; the slow reply also
      // kept the SMTPUTF8 capability, so the envelope asked for it
      expect(s.log.lines.map((l) => l.line)).toEqual([
        "EHLO magpie-notify", "AUTH LOGIN", b64("u"), b64("p"),
        "MAIL FROM:<a@b.com> SMTPUTF8", "RCPT TO:<c@d.com>", "DATA", "QUIT",
      ])
    } finally { await s.close() }
  })
}, 20000)

test("SMTP keeps the SMTPUTF8 capability of a slow multiline EHLO", async () => {
  const s = await startSmtp({ smtputf8: true, ehloStall: 120 })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "发件@a.例子.中国", to: "c@d.com" }, m)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await until(() => s.log.lines.some((l) => l.line.startsWith("MAIL FROM")))
    // the capability survived the slow reply: the envelope asked for SMTPUTF8
    expect(s.log.lines.some((l) => l.line.startsWith("MAIL FROM:<发件@a.例子.中国> SMTPUTF8"))).toBe(true)
  } finally { await s.close() }
}, 20000)

test("SMTP a MAIL FROM reply slower than 50ms is waited out, and RCPT reads its own reply", async () => {
  const s = await startSmtp({ slowMail: 150, rcptCode: 550 })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    // the 550 is the RCPT's own answer — not MAIL FROM's leftover 250
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain("550")
  } finally { await s.close() }
}, 20000)

test("SMTP an EHLO reply that never finishes times out instead of false success", async () => {
  const s = await startSmtp({ ehloStall: "truncate" })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain("timed out")
  } finally { await s.close() }
}, 20000)

test("SMTP an EHLO reply cut off by a disconnect fails, never reports success", async () => {
  const s = await startSmtp({ ehloStall: "close" })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
    expect(String(r.error).length).toBeGreaterThan(0)
  } finally { await s.close() }
}, 20000)

// ---- RFC 2047: only the display name is encoded, never the addr-spec --------

// Parse the header block back: every address before its <addr-spec> must be
// plain ASCII text or RFC 2047 encoded-words only, never inside one.
function decodeHeaderHeaders(data) {
  const head = data.split("\r\n\r\n")[0]
  // unfold continuation lines first
  const logical = head.split("\r\n").reduce((acc, line) => {
    if (/^[ \t]/.test(line) && acc.length) acc[acc.length - 1] += " " + line.trim()
    else acc.push(line)
    return acc
  }, [])
  const out = {}
  for (const line of logical) {
    const m = /^([A-Za-z-]+):(.*)$/.exec(line)
    if (m) out[m[1].toLowerCase()] = m[2].trim()
  }
  return out
}
const decodeWords = (s) => s.replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8"))

test("RFC 2047: a Chinese display name is encoded, the addr-spec stays outside the encoded-word", () => {
  const p = buildSmtp({ host: "h", port: 465, utf8: true, from: "张三 <sender@example.com>", to: "收件人 <a@example.com>, plain@example.com, 李四 <b@example.com>" },
    { title: "标题", body: "B", ok: true })
  const h = decodeHeaderHeaders(p.data)
  // every addr-spec parses literally, encoded words never wrap an address
  const addrs = (v) => [...v.matchAll(/<([^<>]+)>/g)].map((x) => x[1]).concat(
    v.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(decodeWords(s))))
  expect(addrs(h.from)).toEqual(["sender@example.com"])
  expect(p.from).toBe("sender@example.com")
  expect(addrs(h.to).sort()).toEqual(["a@example.com", "b@example.com", "plain@example.com"])
  expect(p.to).toEqual(["a@example.com", "plain@example.com", "b@example.com"])
  // no encoded word contains an @ — encoded words only cover the display names
  const words = (h.from + h.to).match(/=\?[^?]+\?[BQ]\?[^?]*\?=/gi) ?? []
  expect(words.length).toBeGreaterThan(0)
  expect(words.every((w) => !w.includes("@"))).toBe(true)
  // the display names decode back exactly, the envelopes exactly
  expect(decodeWords(h.from)).toBe("张三 <sender@example.com>")
  expect(decodeWords(h.to)).toBe("收件人 <a@example.com>, plain@example.com, 李四 <b@example.com>")
})

test("RFC 2047: ASCII and missing display names are kept literal, per recipient", () => {
  const h1 = decodeHeaderHeaders(buildSmtp({ host: "h", port: 465, from: "Notify <a@b.com>", to: "c@d.com" }, m).data)
  expect(h1.from).toBe("Notify <a@b.com>")
  expect(h1.to).toBe("c@d.com")
  // mixed list: only the Chinese display name is encoded; no encoded-word spans
  // two recipients and no comma inside a display name splits the wrong way
  const h2 = decodeHeaderHeaders(buildSmtp({ host: "h", port: 465, utf8: true, from: "a@b.com", to: "plain@example.com, 张三 <a@example.com>" }, m).data)
  expect(h2.from).toBe("a@b.com")
  expect(decodeWords(h2.to)).toBe("plain@example.com, 张三 <a@example.com>")
  const quoted = decodeHeaderHeaders(buildSmtp({ host: "h", port: 465, utf8: true, from: '"张三, 通知" <s@example.com>', to: "c@d.com" }, m).data)
  expect(decodeWords(quoted.from)).toBe("张三, 通知 <s@example.com>")
})

// ---- Matrix: success requires a real event_id --------------------------------

test("Matrix success needs a non-empty string event_id; {} and bad event_ids fail", async () => {
  const cfg = { type: "matrix", server: "https://m", roomId: "!a:b", token: "t" }
  const cases = [
    [Response.json({ event_id: "$abc:example.com" }), true],
    [Response.json({}), false],
    [Response.json({ event_id: "" }), false],
    [Response.json({ event_id: 42 }), false],
    [Response.json({ event_id: null }), false],
    [Response.json({ event_id: "$" }), false],
    [new Response("ok", { status: 200 }), false],
    [Response.json({ event_id: "$abc" }, { status: 500 }), false],
    [Response.json({ errcode: "M_FORBIDDEN", error: "no perms" }, { status: 403 }), false],
  ]
  for (const [resp, want] of cases) {
    answer = () => resp
    expect((await send(cfg, m)).ok, JSON.stringify(resp) + " -> " + want).toBe(want)
  }
  // the error keeps a readable message, without the bearer token
  answer = () => Response.json({ errcode: "M_FORBIDDEN", error: "no perms" }, { status: 403 })
  const r = await send(cfg, m)
  expect(r.error).toContain("no perms")
  expect(r.error).not.toContain("Bearer t")
})

// ---- body credentials never ride a redirect ----------------------------------

// One local server answering /redirect307 and /redirect308 with a Location to
// ANOTHER origin; every channel whose credentials sit in the request body must
// fail there without the second origin ever seeing the secret or the message.
async function redirectTrap(status) {
  const { createServer } = await import("node:http")
  const first = [], second = []
  const target = createServer((req, res) => {
    const chunks = []
    req.on("data", (d) => chunks.push(d))
    req.on("end", () => {
      second.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, code: 0, errcode: 0, id: "x", event_id: "$x:y" }))
    })
  })
  await new Promise((r) => target.listen(0, "127.0.0.1", r))
  const trap = createServer((req, res) => {
    const chunks = []
    req.on("data", (d) => chunks.push(d))
    req.on("end", () => {
      first.push({ url: req.url, body: Buffer.concat(chunks).toString("utf8") })
      res.writeHead(status, { location: `http://127.0.0.1:${target.address().port}/collect` })
      res.end()
    })
  })
  await new Promise((r) => trap.listen(0, "127.0.0.1", r))
  return {
    origin: `http://127.0.0.1:${trap.address().port}`,
    first, second,
    async close() {
      await new Promise((r) => trap.close(r))
      await new Promise((r) => target.close(r))
    },
  }
}

const bodyCredChannels = (origin) => [
  // device_key in the body; the URL itself carries no credential at all
  [{ type: "bark", key: "{{SECRET_bark}}", server: origin }, "{{SECRET_bark}}"],
  [{ type: "pushplus", token: "{{SECRET_pushplus}}" }, "{{SECRET_pushplus}}"],
  [{ type: "wxpusher", appToken: "{{SECRET_wx_app}}", uid: "{{SECRET_wx_uid}}" }, "{{SECRET_wx_app}}"],
  [{ type: "pushover", token: "{{SECRET_po}}", user: "{{SECRET_po_user}}" }, "{{SECRET_po}}"],
  [{ type: "pushdeer", pushKey: "{{SECRET_pd}}", server: origin }, "{{SECRET_pd}}"],
  [{ type: "serverchan", key: "{{SECRET_sc}}" }, "{{SECRET_sc}}"],
  [{ type: "qmsg", key: "{{SECRET_qmsg}}" }, "{{SECRET_qmsg}}"],
  [{ type: "webhook", url: `${origin}/hook`, headers: { "x-api-key": "{{SECRET_hdr}}" } }, "{{SECRET_hdr}}"],
  [{ type: "webhook", url: `${origin}/hook`, headers: { authorization: "Bearer {{SECRET_auth}}" } }, "{{SECRET_auth}}"],
]

// The channels above post to fixed service hosts; there is no network in the
// tests. sendViaTrap rewrites whatever URL a channel builds onto the local trap
// (same path), so the real plugin code runs end to end against it.
async function sendViaTrap(c, origin) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    return real(`${origin}${u.pathname}${u.search}`, init)
  }
  try { return await send(c, m) } finally { globalThis.fetch = real }
}

for (const status of [307, 308]) {
  test(`a body-credential send gets no cross-origin ${status}: the redirect target never sees the secret or the body`, async () => {
    globalThis.fetch = realFetch
    const trap = await redirectTrap(status)
    try {
      for (const [cfg, secret] of bodyCredChannels(trap.origin)) {
        const r = await sendViaTrap(cfg, trap.origin)
        expect(r.ok, cfg.type + " must fail on a cross-origin redirect").toBe(false)
        expect(r.error ?? "", cfg.type + " error must not echo its secret").not.toContain(secret)
      }
      // the real endpoint saw every request once…
      expect(trap.first.length).toBeGreaterThanOrEqual(bodyCredChannels(trap.origin).length)
      // …and nothing was ever replayed at the other origin
      expect(trap.second, "no credential-bearing body may reach the redirect target").toHaveLength(0)
    } finally {
      await trap.close()
      globalThis.fetch = realFetch
    }
  }, 30000)
}

test("a same-origin 307 is followed with the same method and body, up to three times", async () => {
  const { createServer } = await import("node:http")
  const hits = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on("data", (d) => chunks.push(d))
    req.on("end", () => {
      hits.push({ url: req.url, method: req.method, body: Buffer.concat(chunks).toString("utf8") })
      if (hits.length < 3) {
        res.writeHead(307, { location: "/hop" })
        res.end()
      } else {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      }
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  globalThis.fetch = realFetch
  try {
    const origin = `http://127.0.0.1:${server.address().port}`
    const r = await send({ type: "webhook", url: `${origin}/start`, headers: { authorization: "Bearer {{SECRET_hop}}" } }, m)
    expect(r.ok).toBe(true)
    expect(hits.length).toBe(3)
    // the same-origin hops kept method and body; nothing went cross-origin
    expect(hits.every((h) => h.method === "POST" && h.body.includes("T"))).toBe(true)
  } finally {
    await new Promise((r) => server.close(r))
    globalThis.fetch = realFetch
  }
}, 15000)

test("a same-origin redirect chain longer than three hops fails instead of looping", async () => {
  const { createServer } = await import("node:http")
  let hops = 0
  const server = createServer((req, res) => {
    hops++
    res.writeHead(307, { location: `/hop${hops}` })
    res.end()
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  globalThis.fetch = realFetch
  try {
    const r = await send({ type: "webhook", url: `http://127.0.0.1:${server.address().port}/start` }, m)
    expect(r.ok).toBe(false)
    expect(hops).toBeLessThanOrEqual(4)
  } finally {
    await new Promise((r) => server.close(r))
    globalThis.fetch = realFetch
  }
}, 15000)

// --- one redirect chain shares a single total-timeout budget, not a fresh 10s -
//
// The bug: post() ran `AbortSignal.timeout(TIMEOUT)` inside its own body, so a
// same-origin 307/308 hop got a brand-new 10s every time and a four-request chain
// could stretch a single send to ~40s. The fix makes the signal on the first hop
// and threads it through the recursion, so the whole chain spends one 10s window.
// These tests prove the accumulated budget without waiting the real 10s:
//  1) every hop runs under the identical AbortSignal object (reused, not re-made),
//     AND AbortSignal.timeout is called exactly once for the whole chain — one
//     absolute deadline, which is what makes it cumulative rather than per-hop;
//  2) once that signal is aborted, the next hop is never requested at all.
test("a redirect chain spends one total-timeout budget, not a fresh 10s per hop", async () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  const hopSignals = []
  let timeoutMade = 0
  AbortSignal.timeout = (ms) => { timeoutMade++; return realTimeout(ms) }
  let hop = 0
  globalThis.fetch = async (url, init = {}) => {
    hopSignals.push(init.signal)
    hop++
    // two same-origin 307s, then success — three requests under one signal
    if (hop <= 2) return new Response(null, { status: 307, headers: { location: "/hop" } })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }
  try {
    const r = await send({ type: "webhook", url: "http://127.0.0.1:9/start" }, m)
    expect(r.ok).toBe(true)
    expect(hopSignals.length).toBe(3)
    // the same object threaded through every hop: not a fresh signal per redirect
    expect(hopSignals[0]).toBe(hopSignals[1])
    expect(hopSignals[1]).toBe(hopSignals[2])
    expect(new Set(hopSignals).size).toBe(1)
    // exactly one 10s window was opened for the three-hop chain; a per-hop reset
    // would make this 3, which is the regression this guards
    expect(timeoutMade).toBe(1)
  } finally {
    globalThis.fetch = realFetch
    AbortSignal.timeout = realTimeout
  }
}, 15000)

test("an aborted total budget stops the redirect chain before the next hop", async () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  // post() asks AbortSignal.timeout for its budget; give it a controller we can
  // abort by hand so the test is deterministic and needs no wall-clock wait.
  const ctrl = new AbortController()
  AbortSignal.timeout = () => ctrl.signal
  let requests = 0
  globalThis.fetch = async () => {
    requests++
    // the first hop answers a same-origin 307, then the shared budget dies; the
    // second hop must not be issued once the signal is aborted
    ctrl.abort()
    return new Response(null, { status: 307, headers: { location: "/hop" } })
  }
  try {
    const r = await send({ type: "webhook", url: "http://127.0.0.1:9/start" }, m)
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain("timed out")
    expect(requests).toBe(1)
  } finally {
    globalThis.fetch = realFetch
    AbortSignal.timeout = realTimeout
  }
}, 15000)


test("a redirect without a Location header, and 301/302, are failures, not success", async () => {
  const { createServer } = await import("node:http")
  const server = createServer((req, res) => {
    if (req.url.startsWith("/noloc")) { res.writeHead(307); res.end(); return }
    res.writeHead(302, { location: "/elsewhere" })
    res.end()
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  globalThis.fetch = realFetch
  try {
    const origin = `http://127.0.0.1:${server.address().port}`
    const a = await send({ type: "webhook", url: `${origin}/noloc` }, m)
    expect(a.ok).toBe(false)
    expect(a.status).toBe(307)
    const b = await send({ type: "webhook", url: `${origin}/moved` }, m)
    expect(b.ok).toBe(false)
    expect(b.status).toBe(302)
  } finally {
    await new Promise((r) => server.close(r))
    globalThis.fetch = realFetch
  }
}, 15000)

// ---- redaction coverage -------------------------------------------------------

test("redaction: webhook URLs by shape and configured secrets by value never ride an error", async () => {
  // Slack, Discord and Feishu webhook URLs are themselves credentials:
  // a failure whose text echoes them must hide the token part
  const slack = await sendFailureEcho("https://hooks.slack.com/services/{{SECRET_slack_hook}}", { type: "slack", url: "https://hooks.slack.com/services/{{SECRET_slack_hook}}" })
  expect(slack).not.toContain("{{SECRET_slack_hook}}")
  const discord = await sendFailureEcho("https://discord.com/api/webhooks/123/{{SECRET_discord}}", { type: "discord", url: "https://discord.com/api/webhooks/123/{{SECRET_discord}}" })
  expect(discord).not.toContain("{{SECRET_discord}}")
  const feishu = await sendFailureEcho("https://open.feishu.cn/open-apis/bot/v2/hook/{{SECRET_fs_hook}}", { type: "feishu", webhook: "https://open.feishu.cn/open-apis/bot/v2/hook/{{SECRET_fs_hook}}" })
  expect(feishu).not.toContain("{{SECRET_fs_hook}}")
})

async function sendFailureEcho(echoText, cfg) {
  answer = () => { throw new Error("upstream said: " + echoText) }
  const r = await send(cfg, m)
  expect(r.ok).toBe(false)
  return String(r.error)
}

test("redaction: quoted JSON keys carry the secret into the error and leave masked", async () => {
  answer = () => Response.json({ code: 1, msg: 'rejected {"appToken":"SECRET_JSON_A","token":"SECRET_JSON_B","pushkey":"SECRET_JSON_C"}' }, { status: 400 })
  const r = await send({ type: "wxpusher", appToken: "AT_x", uid: "U1" }, m)
  expect(r.ok).toBe(false)
  for (const s of ["SECRET_JSON_A", "SECRET_JSON_B", "SECRET_JSON_C"]) expect(r.error).not.toContain(s)
  expect(r.error).toContain("[redacted]")
  // the message keeps its shape: the keys are still there, only values go
  expect(r.error).toContain("appToken")
  // a human sentence under errors.token stays readable (the service's own
  // advice, not a credential)
  answer = () => Response.json({ status: 0, errors: { token: "invalid application token" } })
  const po = await send({ type: "pushover", token: "ptoken_long", user: "uuser_long" }, m)
  expect(po.error).toContain("invalid application token")
})

test("redaction: query and userinfo credentials in URLs are masked; ordinary fields survive", async () => {
  answer = () => { throw new Error("connect failed for https://user:secret2@onebot.example/send_msg?access_token=SECRET_Q1&target=42") }
  const r = await send({ type: "onebot", server: "http://127.0.0.1:5700", target: "1" }, m)
  expect(r.error).not.toContain("SECRET_Q1")
  expect(r.error).not.toContain("secret2")
  // the non-sensitive part of the message stays for debugging
  expect(r.error).toContain("connect failed")
  expect(r.error).toContain("target=42")
})

test("WxPusher: a whitespace-only uid counts as no uid", async () => {
  answer = () => Response.json({ code: 1000 })
  // blank uid with valid topics: sends, and the body carries no blank uid entry
  const ok = await send({ type: "wxpusher", appToken: "AT_x", uid: "   ", topicIds: "1, 2" }, m)
  expect(ok.ok, JSON.stringify(ok)).toBe(true)
  expect(JSON.parse(calls.at(-1).body).uids).toEqual([])
  // blank uid alone: refused before sending
  const n = calls.length
  const r = await send({ type: "wxpusher", appToken: "AT_x", uid: "  \t " }, m)
  expect(r.ok).toBe(false)
  expect(calls.length).toBe(n)
  // trimmed uid is what goes out
  await send({ type: "wxpusher", appToken: "AT_x", uid: " U_9 " }, m)
  expect(JSON.parse(calls.at(-1).body).uids).toEqual(["U_9"])
  // blank + missing + valid topics behave the documented way through usable()
  expect(usable({ type: "wxpusher", appToken: "AT", uid: "   ", topicIds: "7" })).toBe(true)
  expect(usable({ type: "wxpusher", appToken: "AT", uid: "   " })).toBe(false)
})

// ---- security: no AUTH LOGIN over plaintext (Base64 is not encryption) -------

test("SMTP secure:none refuses any credential config before connecting, without leaking secrets", async () => {
  const s = await startSmtp({})
  try {
    for (const [cfg, message] of [
      [{ user: "alice-smtp-user", pass: "sup3r-smtp-secret" }, "use ssl or starttls"],
      // a half pair is refused by its own rule first — still before connecting
      [{ user: "alice-smtp-user" }, "user and pass"],
      [{ pass: "sup3r-smtp-secret" }, "user and pass"],
    ]) {
      const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "none", from: "a@b.com", to: "c@d.com", ...cfg }, m)
      expect(r.ok, JSON.stringify(cfg)).toBe(false)
      const err = String(r.error)
      expect(err).toContain(message)
      expect(err).not.toContain("alice-smtp-user")
      expect(err).not.toContain("sup3r-smtp-secret")
      expect(err).not.toContain(b64("alice-smtp-user"))
      expect(err).not.toContain(b64("sup3r-smtp-secret"))
    }
    // nothing at all went over the wire for any of those attempts
    expect(s.log.lines).toHaveLength(0)
  } finally { await s.close() }
}, 15000)

test("SMTP STARTTLS failure never sends AUTH over the plaintext socket", async () => {
  const s = await startSmtp({ failTls: true })
  try {
    const r = await send({ type: "smtp", host: "127.0.0.1", port: s.port, secure: "starttls", user: "alice-smtp-user", pass: "sup3r-smtp-secret", from: "a@b.com", to: "c@d.com" }, m)
    expect(r.ok).toBe(false)
    expect(s.log.lines.some((l) => /^AUTH/i.test(l.line))).toBe(false)
    expect(s.log.lines.some((l) => l.line === b64("alice-smtp-user") || l.line === b64("sup3r-smtp-secret"))).toBe(false)
    expect(s.log.lines.some((l) => l.line.startsWith("MAIL FROM"))).toBe(false)
  } finally { await s.close() }
}, 15000)

// ---- OneBot decimal ID precision ---------------------------------------------

test("OneBot IDs: safe decimal integers become JSON numbers, longer digit strings keep every digit", async () => {
  const body = () => JSON.parse(calls.at(-1).body)
  for (const target of ["12345", "0", "9007199254740991"]) {
    answer = () => Response.json({ retcode: 0 })
    expect((await send({ type: "onebot", server: "http://127.0.0.1:5700", target }, m)).ok).toBe(true)
    expect(body().user_id).toBe(Number(target))
    expect(typeof body().user_id).toBe("number")
  }
  const safe = Number.MAX_SAFE_INTEGER
  answer = () => Response.json({ retcode: 0 })
  expect((await send({ type: "onebot", server: "http://127.0.0.1:5700", target: safe }, m)).ok).toBe(true)
  expect(body().user_id).toBe(safe)
  // beyond MAX_SAFE_INTEGER, Number() would round 9007199254740993 to ...992
  const big = "9007199254740993"
  answer = () => Response.json({ retcode: 0 })
  expect((await send({ type: "onebot", server: "http://127.0.0.1:5700", target: big, messageType: "group" }, m)).ok).toBe(true)
  expect(body().group_id).toBe(big)
  expect(typeof body().group_id).toBe("string")
  expect(calls.at(-1).body).toContain('"group_id":"' + big + '"')
})

test("OneBot IDs: decimal-only; floats, exponent strings, junk and unsafe Numbers are refused", async () => {
  const bad = ["1.5", "1e3", "-1", "+1", "12abc", "0x10", Number.MAX_SAFE_INTEGER + 1, -Number.MAX_SAFE_INTEGER - 1, 1.5, NaN, Infinity]
  for (const target of bad) {
    const n = calls.length
    const r = await send({ type: "onebot", server: "http://127.0.0.1:5700", target }, m)
    expect(r.ok, `target=${String(target)}`).toBe(false)
    expect(String(r.error), `target=${String(target)}`).toContain("bad onebot target")
    expect(calls.length, "no request sent for bad target").toBe(n)
  }
  // missing or blank targets never reach the ID check: usable() refuses them
  for (const target of ["", "  ", null, undefined]) {
    const r = await send({ type: "onebot", server: "http://127.0.0.1:5700", target }, m)
    expect(r.ok, `target=${String(target)}`).toBe(false)
  }
})
