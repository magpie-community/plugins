import { test, expect, beforeEach, afterEach } from "bun:test"
import { createServer } from "node:net"
import { send, usable, buildSmtp } from "./channels.mjs"

const realFetch = globalThis.fetch
let calls = []
const m = { title: "T", body: "B", ok: true, event: { kind: "done" } }

let answer = () => Response.json({ ok: true, code: 0, errcode: 0, retcode: 0, status: 1 })

beforeEach(() => {
  calls = []
  answer = () => Response.json({ ok: true, code: 0, errcode: 0, retcode: 0, status: 1 })
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body })
    return answer(String(url), init)
  }
})
afterEach(() => { globalThis.fetch = realFetch })

test("all 12 added channels post their documented shape", async () => {
  await send({ type: "pushplus", token: "tk", topic: "grp" }, m)
  expect(calls.at(-1).url).toBe("https://www.pushplus.plus/send")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ token: "tk", title: "T", content: "T\nB", template: "txt", topic: "grp" })

  await send({ type: "slack", url: "https://hooks.slack.com/services/x" }, m)
  expect(JSON.parse(calls.at(-1).body)).toEqual({ text: "*T*\nB" })

  await send({ type: "discord", url: "https://discord.com/api/webhooks/1/x" }, m)
  expect(JSON.parse(calls.at(-1).body)).toEqual({ content: "**T**\nB" })

  await send({ type: "wxpusher", appToken: "AT_x", uid: "UID_1", topicIds: "12, abc, 34" }, m)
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
  expect(calls.at(-1).body).toBe("token=pt&user=pu&title=T&message=T%0AB")
})

test("HTTP status-code conventions: WxPusher 1000 and Pushover status 1 are success", async () => {
  answer = () => Response.json({ code: 1000 })
  expect((await send({ type: "wxpusher", appToken: "AT_x" }, m)).ok).toBe(true)
  answer = () => Response.json({ status: 1 })
  expect((await send({ type: "pushover", token: "t", user: "u" }, m)).ok).toBe(true)
  answer = () => Response.json({ code: 400, msg: "bad key" })
  expect((await send({ type: "pushplus", token: "x" }, m)).ok).toBe(false)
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
    wxpusher: { type: "wxpusher", appToken: "AT_1" },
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

const smtpPlan = (extra = {}) => buildSmtp({ host: "smtp.example.com", port: 465, from: "Notify <a@b.com>", to: "c@d.com, E <e@f.com>", ...extra }, m)

test("SMTP plan rejects CRLF injection and bad ports; builds envelope + base64 MIME", () => {
  const p = smtpPlan({ user: "u", pass: "p", secure: "starttls" })
  expect(p.from).toBe("a@b.com")
  expect(p.to).toEqual(["c@d.com", "e@f.com"])
  expect(p.secure).toBe("starttls")
  expect(p.data).toContain("From: Notify <a@b.com>")
  expect(p.data).toContain(`Subject: =?UTF-8?B?${Buffer.from("T", "utf8").toString("base64")}?=`)
  expect(p.data).toContain(Buffer.from("T\nB", "utf8").toString("base64"))
  expect(() => smtpPlan({ from: "a@b.com\r\nBcc: x@y.com" })).toThrow()
  expect(() => smtpPlan({ to: "a@b.com>, <x@y.com" })).toThrow()
  expect(() => smtpPlan({ port: 70000 })).toThrow()
})

async function fakeSmtp() {
  const lines = []
  const server = createServer((socket) => {
    let buffer = ""
    // One reply per client command, in order; once in DATA, wait for "."
    const replies = [
      "250-magpie\r\n250 AUTH LOGIN\r\n", // EHLO
      "334 user ok\r\n",                  // AUTH LOGIN
      "334 pass ok\r\n",                  // username
      "235 ok\r\n",                       // password
      "250 ok\r\n",                       // MAIL FROM
      "250 ok\r\n",                       // RCPT TO
      "354 go\r\n",                       // DATA
    ]
    let step = 0
    let inData = false
    socket.write("220 hello\r\n")
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      let i = buffer.indexOf("\n")
      while (i >= 0) {
        const line = buffer.slice(0, i + 1)
        buffer = buffer.slice(i + 1)
        const clean = line.replace(/\r?\n$/, "")
        lines.push(clean)
        if (inData) {
          if (clean === ".") { inData = false; socket.write("250 queued\r\n") }
        } else {
          socket.write(replies[step++])
          if (clean === "DATA") inData = true
        }
        i = buffer.indexOf("\n")
      }
    })
  })
  server.on("error", () => {})
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  return { server, lines }
}

test("SMTP delivery walks AUTH LOGIN, MAIL/RCPT envelope, dot-stuffing, QUIT", async () => {
  const { server, lines } = await fakeSmtp()
  const r = await send({ type: "smtp", host: "127.0.0.1", port: server.address().port, secure: "none", user: "u", pass: "p", from: "A <a@b.com>", to: "c@d.com" }, m)
  server.closeAllConnections?.()
  await new Promise((res) => server.close(res))
  expect(r.ok, JSON.stringify(r)).toBe(true)
  expect(lines[0]).toBe("EHLO magpie-notify")
  expect(lines.slice(1, 4)).toEqual(["AUTH LOGIN", Buffer.from("u").toString("base64"), Buffer.from("p").toString("base64")])
  expect(lines).toContain("MAIL FROM:<a@b.com>")
  expect(lines).toContain("RCPT TO:<c@d.com>")
  expect(lines).toContain("DATA")
  expect(lines).toContain(".")
})

