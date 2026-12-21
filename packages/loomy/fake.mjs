// the fake Loomy upstream: the account domain (HMAC-signed SMS login), the
// integration gateway (models, chat, points, first-login) and the website
// (the daily check-in, behind loomy_web_session) on local ports.

import { createHash, createHmac } from "node:crypto"

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const OK = "000000"
// the start of an mp4: its ftyp box
export const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31])

// the client's TASK_POINTS registry, key by key (the server knows these and
// refuses anything else)
const TASK_POINTS = {
  first_message: 500,
  pick_skill: 1000,
  generate_ppt: 1500,
  set_schedule: 1000,
  install_skill: 1500,
  configure_remote: 1000,
  create_soul: 1500,
  share_soul: 2000,
}

export function fakeLoomy() {
  const state = {
    session: "sess-1",
    phone: "13800138000",
    smsSent: null, // {phone, msgid}
    logins: 0,
    chatCalls: [],
    chatRefusal: null, // set to an upstream message to answer 400 instead
    chatCode: null, // set to {code, desc} to answer the chat 200 with it
    imageCalls: [],
    imageStatus: null, // set to a status to answer it instead of drawing
    // videos: every call as it came, the tasks by id, and what the next
    // status read and content read answer
    videoCalls: [],
    videoTasks: {},
    videoStatus: null, // set to a status to answer a start with it
    videoNext: null, // set to a task's fields for the next status read
    videoContent: "mp4", // "mp4", "redirect", "redirect-private", or {code, desc} in a 200
    // set to {status, type, body} to answer every gateway path with it before
    // the session is looked at, as a proxy or firewall on the way does
    denied: null,
    firstLoginCalls: 0,
    dailyBalance: 3000, // the day's first first-login refreshes it to 5000
    recordsReads: 0,
    modelsReads: 0,
    modelsCode: null, // set to a business code to answer the models read 200 with it
    // onboarding: done[key]=true once its complete call lands (idempotent)
    onboardingDone: {},
    onboardingQueries: 0,
    onboardingCompletes: 0,
    // the website's daily check-in (plugins#2489): the cookie it takes, every
    // call as it came, and the days credited
    webSession: "web-sess-1",
    checkInCalls: [],
    checkedIn: {},
    checkInReply: null, // set to {status, type, body} to answer with it instead
    // WeChat QR sign-in: the uuid the authorization page yields, the queued
    // long-poll answers (shifted one per poll; empty = 408 waiting), the wx
    // code the confirmed poll hands back, whether the WeChat account has a
    // phone bound (1 = bind/skip straight to a session, 0 = bind by SMS),
    // and the nickname bind/auth reports
    wechatUuid: "qr-uuid-1",
    wechatPollQueue: [],
    wechatWxCode: "wx-code-1",
    wechatBind: 1,
    wechatNickname: "微信测试用户",
    wechatRcode: "rcode-1",
    wechatBindMsg: null, // {phone, msgid}
    wechatAuthCalls: 0,
    wechatQrCalls: 0,
    wechatPollCalls: 0,
    wechatBindCalls: [],
    reset() {
      state.smsSent = null
      state.logins = 0
      state.chatCalls = []
      state.chatRefusal = null
      state.chatCode = null
      state.imageCalls = []
      state.imageStatus = null
      state.videoCalls = []
      state.videoTasks = {}
      state.videoStatus = null
      state.videoNext = null
      state.videoContent = "mp4"
      state.denied = null
      state.firstLoginCalls = 0
      state.dailyBalance = 3000
      state.recordsReads = 0
      state.modelsReads = 0
      state.modelsCode = null
      state.onboardingDone = {}
      state.onboardingQueries = 0
      state.onboardingCompletes = 0
      state.webSession = "web-sess-1"
      state.checkInCalls = []
      state.checkedIn = {}
      state.checkInReply = null
      state.wechatUuid = "qr-uuid-1"
      state.wechatPollQueue = []
      state.wechatWxCode = "wx-code-1"
      state.wechatBind = 1
      state.wechatNickname = "微信测试用户"
      state.wechatRcode = "rcode-1"
      state.wechatBindMsg = null
      state.wechatAuthCalls = 0
      state.wechatQrCalls = 0
      state.wechatPollCalls = 0
      state.wechatBindCalls = []
    },
  }
  const AK = "2thryby66wxi53sk"
  const SK = "zsak6eadrbawz683wf5r3m2snrwj868r"

  // the account domain: every request must carry the client's HMAC-SHA1
  // signature over the 9-part string, as the real one checks
  const account = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      const bodyString = await req.text()
      const auth = req.headers.get("authorization") ?? ""
      if (!auth.startsWith(`account ${AK}:`)) return json(401, { code: "020002", desc: "no signature" })
      // re-sign what arrived and compare: path, date, nonce, md5 all take part
      const path = url.pathname
      let clean = path.startsWith("/") ? path : `/${path}`
      if (clean.length > 1 && clean.endsWith("/")) clean = clean.slice(0, -1)
      const escaped = clean.split("/").map((s) => encodeURIComponent(s)).join("/")
      const md5 = bodyString ? createHash("md5").update(bodyString).digest("base64") : ""
      const date = req.headers.get("date") ?? ""
      const nonce = req.headers.get("nonce") ?? ""
      const stringToSign = ["POST", escaped, "", md5, "application/json", date, nonce, "", ""].join("\n")
      const expect = createHmac("sha1", SK).update(stringToSign).digest("base64")
      if (auth !== `account ${AK}:${expect}`) return json(401, { code: "020002", desc: "bad signature" })
      if (md5 && req.headers.get("content-md5") !== md5) return json(400, { code: "020003", desc: "md5 mismatch" })

      const body = JSON.parse(bodyString || "{}")
      if (url.pathname === "/login/phone/sendMsgCode") {
        if (body?.param?.ccode !== "86") return json(400, { code: "020004", desc: "ccode" })
        if (body?.param?.phone !== state.phone) return json(400, { code: "020005", desc: "phone" })
        const msgid = `msg-${Date.now()}`
        state.smsSent = { phone: body.param.phone, msgid }
        return json(200, { code: OK, desc: "sent", data: { msgid } })
      }
      if (url.pathname === "/login/phone/checkCode") {
        if (!state.smsSent || body?.param?.msgid !== state.smsSent.msgid) return json(400, { code: "020006", desc: "msgid" })
        if (body?.param?.mcode !== "123456") return json(400, { code: "020007", desc: "wrong code" })
        state.logins++
        state.session = `sess-${state.logins}`
        return json(200, { code: OK, desc: "ok", data: { session: state.session, userid: "261014155255771375" } })
      }
      if (url.pathname === "/login/thirdAccount/bind/auth") {
        state.wechatBindCalls.push({ path: url.pathname, param: body?.param })
        if (body?.param?.type !== "wx" || body?.param?.tcode?.code !== state.wechatWxCode)
          return json(200, { code: "020010", desc: "bad wx code" })
        return json(200, {
          code: OK,
          desc: "ok",
          data: { rcode: state.wechatRcode, bind: state.wechatBind, nickname: state.wechatNickname },
        })
      }
      if (url.pathname === "/login/thirdAccount/bind/skip") {
        state.wechatBindCalls.push({ path: url.pathname, param: body?.param })
        if (body?.param?.rcode !== state.wechatRcode) return json(200, { code: "020011", desc: "bad rcode" })
        state.logins++
        state.session = `sess-${state.logins}`
        return json(200, { code: OK, desc: "ok", data: { session: state.session, userid: "261014155255771375" } })
      }
      if (url.pathname === "/login/thirdAccount/bind/sendMsg") {
        state.wechatBindCalls.push({ path: url.pathname, param: body?.param })
        if (body?.param?.rcode !== state.wechatRcode) return json(200, { code: "020011", desc: "bad rcode" })
        if (body?.param?.ccode !== "86") return json(200, { code: "020004", desc: "ccode" })
        if (body?.param?.phone !== state.phone) return json(200, { code: "020005", desc: "phone" })
        const msgid = `bind-msg-${Date.now()}`
        state.wechatBindMsg = { phone: body.param.phone, msgid }
        return json(200, { code: OK, desc: "sent", data: { msgid } })
      }
      if (url.pathname === "/login/thirdAccount/bind/checkCode") {
        state.wechatBindCalls.push({ path: url.pathname, param: body?.param })
        if (body?.param?.rcode !== state.wechatRcode) return json(200, { code: "020011", desc: "bad rcode" })
        if (!state.wechatBindMsg || body?.param?.msgid !== state.wechatBindMsg.msgid) return json(200, { code: "020006", desc: "msgid" })
        if (body?.param?.mcode !== "123456") return json(200, { code: "020007", desc: "wrong code" })
        state.logins++
        state.session = `sess-${state.logins}`
        return json(200, {
          code: OK,
          desc: "ok",
          data: { session: state.session, userid: "261014155255771375", phone: state.wechatBindMsg.phone },
        })
      }
      return json(404, { code: "020008", desc: "no route" })
    },
  })

  // the integration gateway: double auth headers on everything
  const gateway = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (state.denied) {
        const d = state.denied
        return new Response(d.body, { status: d.status, headers: { "content-type": d.type ?? "text/html" } })
      }
      if (url.pathname.startsWith("/cdn/")) {
        state.videoCalls.push({ method: req.method, path: url.pathname, headers: Object.fromEntries(req.headers) })
        return new Response(MP4, { headers: { "content-type": "video/mp4" } })
      }
      const token = req.headers.get("token") ?? ""
      const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
      // a refused session answers HTTP 200 with the business code, as the
      // real gateway does on every path, chat included (measured 2026-11-16:
      // a made-up token on /api/v1/chat/completions, /api/v1/models and
      // /api/v2/points/records got 200 {"code":"100002","desc":"登录已失效，
      // 请重新登录"}, and no token at all 200 {"code":"100002","desc":"缺少
      // token"}), never a 401
      if (!token && !bearer) return json(200, { code: "100002", desc: "缺少 token", trace_id: "t", data: {} })
      if (token !== state.session || bearer !== state.session)
        return json(200, { code: "100002", desc: "登录已失效，请重新登录", trace_id: "t", data: {} })

      if (url.pathname === "/api/v1/models") {
        state.modelsReads++
        if (state.modelsCode) return json(200, { code: state.modelsCode, desc: "系统繁忙" })
        return json(200, {
          data: [
            { id: "spark-x", name: "Spark X2.5 (x0.1)", capabilities: { reasoning: true, function_calling: true, vision: false }, context_window: 128000, max_tokens: 8192 },
            { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash 0731 (x3.0)", capabilities: { reasoning: true, function_calling: false, vision: true } },
            { id: "glm-5.3-flash", name: "GLM 5.3 Flash(x0.8)", capabilities: { reasoning: false, function_calling: false, vision: true } },
            { id: "plain", name: "No Suffix At All", capabilities: {} },
            // the image and video models, with the kinds they take and make
            // as the gateway lists them (#609's reporter: input_modalities
            // text, image; output_modalities image) and as Loomy 2.0's
            // client reads them (capabilities.output_modalities first); the
            // last two in the flat shape /models has answered since 2026-11
            // ({id, type, name, input_modalities, context_length,
            // max_output_tokens}, as another client reads the real catalog)
            { id: "doubao-seedream-5-lite", name: "Seedream 5.0 Lite", capabilities: { input_modalities: ["text", "image"], output_modalities: ["image"] } },
            { id: "seedance-2-0", name: "Seedance 2.0", capabilities: { input_modalities: ["text", "image"], output_modalities: ["video"] } },
            { id: "seedance-2-0-fast", type: "video", name: "Seedance 2.0 Fast", input_modalities: ["text", "image"] },
            { id: "seedance-2-5", type: "video", name: "Seedance 2.5", input_modalities: ["text", "image"] },
          ],
        })
      }

      if (url.pathname === "/api/v1/chat/completions") {
        // charset=utf-8 is load-bearing: without it the real upstream reads
        // the body as GBK; the fake checks it is sent
        const ct = req.headers.get("content-type") ?? ""
        if (!/charset\s*=\s*"?utf-8/i.test(ct)) return json(400, { code: "100009", desc: "content-type must name utf-8" })
        const body = await req.json().catch(() => ({}))
        state.chatCalls.push({ body, headers: Object.fromEntries(req.headers) })
        if (state.chatRefusal) return json(400, { error: { message: state.chatRefusal, type: "invalid_request_error" } })
        if (state.chatCode) return json(200, { ...state.chatCode, trace_id: "t", data: {} })
        const reply = body.stream
          ? new Response(
              [
                `data: ${JSON.stringify({ id: "c1", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "你" } }] })}\n\n`,
                `data: ${JSON.stringify({ id: "c1", model: body.model, choices: [{ index: 0, delta: { content: "好" } }] })}\n\n`,
                `data: ${JSON.stringify({ id: "c1", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
                "data: [DONE]\n\n",
              ].join(""),
              { headers: { "content-type": "text/event-stream" } },
            )
          : json(200, { id: "c1", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "你好" }, finish_reason: "stop" }] })
        return reply
      }

      if (url.pathname === "/api/v1/images/generations") {
        const ct = req.headers.get("content-type") ?? ""
        if (!/charset\s*=\s*"?utf-8/i.test(ct)) return json(400, { code: "100009", desc: "content-type must name utf-8" })
        state.imageCalls.push({ accept: req.headers.get("accept"), token, bearer, headers: Object.fromEntries(req.headers), body: await req.json().catch(() => null) })
        if (state.imageStatus) return json(state.imageStatus, { error: { message: `refused ${state.imageStatus}` } })
        // the reporter's measured answer, byte for byte (#609)
        return new Response('{"created":1793554989,"data":[{"url":"https://aigc-output-image-...png"}],"points_consumed":110}', { headers: { "content-type": "application/json" } })
      }

      // a public file the content read redirects to: asked without the
      // session (the check above is skipped for it)
      if (url.pathname === "/api/v1/videos") {
        state.videoCalls.push({ method: req.method, path: url.pathname, headers: Object.fromEntries(req.headers), body: await req.json().catch(() => null) })
        if (state.videoStatus) return json(state.videoStatus, { error: { message: `refused ${state.videoStatus}`, type: "invalid_request_error" } })
        const id = `video-${Object.keys(state.videoTasks).length + 1}abc_DEF`
        const task = { id, object: "video", model: state.videoCalls.at(-1).body?.model, status: "queued", created_at: 1796000000 }
        state.videoTasks[id] = task
        return json(200, task)
      }
      const vid = /^\/api\/v1\/videos\/([^/]+)(\/content)?$/.exec(url.pathname)
      if (vid) {
        state.videoCalls.push({ method: req.method, path: url.pathname, headers: Object.fromEntries(req.headers) })
        const task = state.videoTasks[vid[1]]
        if (!task) return json(404, { error: { message: "no such task", type: "not_found" } })
        if (!vid[2]) {
          if (state.videoNext) Object.assign(task, state.videoNext)
          return json(200, task)
        }
        const c = state.videoContent
        if (c === "redirect") return new Response(null, { status: 302, headers: { location: `/cdn/${task.id}.mp4` } })
        if (c === "redirect-private") return new Response(null, { status: 302, headers: { location: "https://127.0.0.1:3425/v1/models" } })
        if (c && typeof c === "object") return json(200, { ...c, trace_id: "t", data: {} })
        return new Response(MP4, { headers: { "content-type": "video/mp4" } })
      }

      if (url.pathname === "/api/v1/points/first-login") {
        state.firstLoginCalls++
        // the vendor's own semantics: the day's first call refreshes the
        // daily wallet (up), a repeat answers success with no change (flat)
        if (state.firstLoginCalls === 1) state.dailyBalance = 5000
        return json(200, { code: OK, desc: "ok", data: { dailyBalance: state.dailyBalance } })
      }

      // the earned records as #2489's reporter read them on 2026-12-14 after
      // the plugin had said 「已签到」: every credit on 12-13 (sign-up and
      // starter tasks), none on 12-14, and the day's debits all from the
      // permanent wallet
      if (url.pathname === "/api/v1/points/records") {
        const list =
          url.searchParams.get("recordType") === "earned"
            ? [
                { recordType: "earned", amount: 5000, dailyCycleDate: "2026-12-13" },
                { recordType: "earned", amount: 1000, dailyCycleDate: "2026-12-13" },
              ]
            : [{ recordType: "consumed", amount: 40, consumeSource: "permanent", dailyCycleDate: "" }]
        return json(200, { code: OK, desc: "ok", data: { list, total: list.length } })
      }

      if (url.pathname === "/api/v2/points/records") {
        state.recordsReads++
        return json(200, { code: OK, desc: "ok", data: { balance: 5000, dailyBalance: state.dailyBalance, dailyLimitPoints: 5000, dailyRemainingPoints: state.dailyBalance, list: [], total: 0 } })
      }

      // onboarding: the task status table and the per-key completion report
      // (the report carries no proof; the real vendor credits real points and
      // answers alreadyCompleted=true idempotently)
      if (url.pathname === "/api/v1/onboarding/tasks") {
        state.onboardingQueries++
        return json(200, { code: OK, desc: "ok", data: { tasks: { ...state.onboardingDone } } })
      }
      if (url.pathname === "/api/v1/onboarding/tasks/complete") {
        state.onboardingCompletes++
        const reqBody = await req.json().catch(() => ({}))
        const key = String(reqBody?.key ?? "")
        if (!key || !(key in TASK_POINTS)) return json(200, { code: "100001", desc: `未知的 task key：${key}` })
        const already = !!state.onboardingDone[key]
        state.onboardingDone[key] = true
        return json(200, { code: OK, desc: "ok", data: { alreadyCompleted: already } })
      }

      return json(404, { code: "100003", desc: "no route" })
    },
  })

  // the website: POST /api/workspace/points/daily-check-in as #2489's
  // reporter measured it (they gave the 400's code, INVALID_REQUEST, not
  // its whole body; the envelope around it here is a guess). Only the loomy_web_session cookie is looked at (a
  // risk header changes nothing); a body without businessDate, or with one
  // not YYYY-MM-DD ("2026-12-14T00:00"), is 400 INVALID_REQUEST; a good one
  // is 200 with the day's state, the same on every repeat
  const web = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      const bodyText = await req.text()
      state.checkInCalls.push({ method: req.method, path: url.pathname, headers: Object.fromEntries(req.headers), body: bodyText })
      if (url.pathname !== "/api/workspace/points/daily-check-in" || req.method !== "POST")
        return json(404, { success: false, error: { code: "NOT_FOUND" } })
      if (state.checkInReply) {
        const r = state.checkInReply
        return new Response(r.body, { status: r.status, headers: { "content-type": r.type ?? "application/json" } })
      }
      const cookie = /(?:^|;\s*)loomy_web_session=([^;]*)/.exec(req.headers.get("cookie") ?? "")?.[1]
      if (!cookie || cookie !== state.webSession) return json(401, { success: false, error: { code: "UNAUTHORIZED" } })
      let body = null
      try {
        body = JSON.parse(bodyText)
      } catch {}
      const date = body?.businessDate
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(400, { success: false, error: { code: "INVALID_REQUEST" } })
      state.checkedIn[date] = true
      // the next Beijing midnight after the day, as the reporter's
      // resetsAt: 2026-12-14 → 2026-12-14T16:00:00.000Z
      const resetsAt = new Date(Date.parse(`${date}T00:00:00Z`) + 16 * 3600e3).toISOString()
      return json(200, { success: true, data: { dailyCheckIn: { status: "claimed", amount: 5000, businessDate: date, resetsAt } } })
    },
  })

  // the WeChat Open Platform: the authorization page carries the QR image
  // reference (the uuid), the image itself is a tiny JPEG, and the long poll
  // answers with wx_errcode / wx_code in the vendor's JS assignment shape.
  const WECHAT_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9])
  const wechat = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/connect/qrconnect") {
        state.wechatAuthCalls++
        if (url.searchParams.get("appid") !== "wx18d60be432287cf8") return new Response("bad appid", { status: 400 })
        return new Response(
          `<html><body><img class="qrcode" src="/connect/qrcode/${state.wechatUuid}"></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        )
      }
      if (url.pathname.startsWith("/connect/qrcode/")) {
        state.wechatQrCalls++
        if (decodeURIComponent(url.pathname.slice("/connect/qrcode/".length)) !== state.wechatUuid)
          return new Response("no such uuid", { status: 404 })
        return new Response(WECHAT_JPEG, { headers: { "content-type": "image/jpeg" } })
      }
      if (url.pathname === "/connect/l/qrconnect") {
        state.wechatPollCalls++
        if (url.searchParams.get("uuid") !== state.wechatUuid) return new Response("", { status: 404 })
        const next = state.wechatPollQueue.length > 0 ? state.wechatPollQueue.shift() : { errcode: "408", code: "" }
        const body = `window.wx_errcode=${next.errcode};window.wx_code='${next.code ?? ""}';`
        return new Response(body, { headers: { "content-type": "text/javascript; charset=utf-8" } })
      }
      return new Response("not found", { status: 404 })
    },
  })

  return {
    account,
    gateway,
    web,
    wechat,
    state,
    accountUrl: `http://127.0.0.1:${account.port}`,
    gatewayUrl: `http://127.0.0.1:${gateway.port}`,
    webUrl: `http://127.0.0.1:${web.port}`,
    wechatUrl: `http://127.0.0.1:${wechat.port}`,
  }
}
