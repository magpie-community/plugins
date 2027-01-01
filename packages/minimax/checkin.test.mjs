// The daily check-in (每日签到): the panel's day statuses and the claim's
// answers, as the minimax-cloud endpoints answer them (quota-hub's
// minimax2api worked them out). Everything runs against the local fake.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin } from "./index.mjs"
import { _internal } from "./index.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

const STATUS = "/minimax-cloud/api/v1/signin/status"
const CLAIM = "/minimax-cloud/api/v1/signin/claim"
const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, accountId: "a@example.com", realUserID: "u-42" }

const day = (over = {}) => ({ day_no: 1, points: 10, status: 2, is_today: true, ...over })

const week = (todayNo, over = {}) => Array.from({ length: 7 }, (_, i) => {
  const dayNo = i + 1
  const status = dayNo < todayNo ? 3 : dayNo === todayNo ? 2 : 1
  return day({ day_no: dayNo, status, is_today: dayNo === todayNo, ...over })
})

async function checkin(more = {}) {
  const plugin = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => {} } }, ...more })
  return plugin.auth.checkin(async () => auth)
}

// panel answers the status, today claimed once a claim was asked for (and
// answered), as MiniMax's does when the claim is paid.
const panel = (todayNo, over = {}) => () => {
  const paid = f.seen.some((r) => r.path === CLAIM)
  const days = week(todayNo, over)
  if (paid) days[todayNo - 1].status = 3
  return json({ base_resp: { status_code: 0 }, data: { days } })
}

test("a claimable day is claimed, its points and the streak reported", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, panel(7))
  f.route("POST " + CLAIM, (r) => {
    expect(r.headers.get("authorization")).toBe("Bearer tok")
    return json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 20, day_no: 7 } })
  })
  expect(await checkin()).toEqual({ outcome: "claimed", credit: 20, streak: 7 })
})

test("a claimed day is done, the streak counting it", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1, { status: 3 }) } }))
  expect(await checkin()).toEqual({ outcome: "done", credit: 10, streak: 1 })
})

test("the claim saying already-today is done", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, panel(1))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 2, points: 10 } }))
  expect(await checkin()).toEqual({ outcome: "done", credit: 10, streak: 1 })
})

test("a claimable mid-week day is claimed with the streak before it", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, panel(3))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 20 } }))
  expect(await checkin()).toEqual({ outcome: "claimed", credit: 20, streak: 3 })
})

// MyHubleft, plugins#3195: since 2027-01-01 the China site answers a claim
// asked as the desktop client claim_result 1 with a claim_id, and grants
// nothing: the panel keeps the day claimable and no credits come. Asked as
// the web page asks, it was paid at once. The fake answers both so.
// wowbbs, plugins#3195: 0.2.30 asked with the web query and token, but
// still with mcode's User-Agent and no Origin or Referer, and was paid
// nothing again; the web page's own headers are what pays.
const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
const asksAsTheWebPage = (r) => r.query.get("client") === "web" && r.headers.get("token") === "tok" && r.headers.get("user-agent") === CHROME_UA && r.headers.get("origin") === f.origin && r.headers.get("referer") === f.origin + "/"
const paysTheWebPage = () => {
  let paid = false
  f.route("GET " + STATUS, () => {
    const days = week(1)
    if (paid) days[0].status = 3
    return json({ base_resp: { status_code: 0 }, data: { days } })
  })
  f.route("POST " + CLAIM, (r) => {
    if (asksAsTheWebPage(r)) paid = true
    return json({ base_resp: { status_code: 0 }, data: { claim_result: 1, claim_id: "c", points: 1000 } })
  })
  return () => paid
}

test("a China check-in is asked as the web page asks it, which is paid", async () => {
  f = fakeMiniMax()
  const paid = paysTheWebPage()
  expect(await checkin()).toEqual({ outcome: "claimed", credit: 1000, streak: 1 })
  expect(paid()).toBe(true)
})

// quick reads the panel again without the waits a real one is given.
async function quick(run) {
  const was = [..._internal.panelMs]
  _internal.panelMs.splice(0, was.length, 0, 1, 1)
  try {
    return await run()
  } finally {
    _internal.panelMs.splice(0, 3, ...was)
  }
}

for (const result of [1, 2]) {
  test(`a claim answered ${result} that the panel never shows isn't reported as made`, async () => {
    f = fakeMiniMax()
    f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1) } }))
    f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: result, points: 1000 } }))
    const message = "MiniMax answered the check-in as made, but its own panel still shows today as not checked in, so no credits came: check in yourself in MiniMax Code"
    // the user has to do it: magpie waits for them instead of asking again every half hour
    expect(await quick(() => checkin({ magpie: { checkinActionRequired: true } }))).toEqual({ outcome: "action_required", message })
    expect(f.seen.filter((r) => r.path === CLAIM)).toHaveLength(1)
    // a magpie that doesn't know that answer is told it failed
    expect(await quick(() => checkin())).toEqual({ outcome: "failed", message })
  })
}

test("a panel that shows the claim a moment later is claimed", async () => {
  f = fakeMiniMax()
  let reads = 0
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1, ++reads > 3 ? { status: 3 } : {}) } }))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 1000 } }))
  expect(await quick(() => checkin())).toEqual({ outcome: "claimed", credit: 1000, streak: 1 })
  expect(reads).toBe(4)
})

test("a claim whose panel can't be read again is failed, not claimed", async () => {
  f = fakeMiniMax()
  let reads = 0
  f.route("GET " + STATUS, () => (++reads > 1 ? json({ error: "busy" }, 503) : json({ base_resp: { status_code: 0 }, data: { days: week(1) } })))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 1000 } }))
  const out = await checkin({ magpie: { checkinActionRequired: true } })
  expect(out.outcome).toBe("failed")
  expect(out.message).toStartWith("check-in status after the claim: HTTP 503")
})

test("a claim made as the day turns is failed, for the next check-in to read", async () => {
  f = fakeMiniMax()
  let reads = 0
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(++reads > 1 ? 2 : 1) } }))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 1000 } }))
  expect(await checkin({ magpie: { checkinActionRequired: true } })).toEqual({ outcome: "failed", message: "check-in status after the claim: the day turned" })
})

test("the international check-in isn't asked as the web page, nor read again", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1) } }))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 20 } }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => {} } } })
  expect(await plugin.auth.checkin(async () => auth)).toEqual({ outcome: "claimed", credit: 20, streak: 1 })
  expect(f.seen.map((r) => r.path)).toEqual([STATUS, CLAIM])
  for (const r of f.seen) {
    expect(r.headers.get("user-agent")).toBe("MiniMaxCode")
    expect(r.headers.get("origin")).toBeNull()
    expect(r.headers.get("referer")).toBeNull()
    expect(r.headers.get("accept-language")).toBeNull()
    expect(r.headers.get("token")).toBeNull()
    expect(r.query.get("client")).toBe("mcode")
    expect(r.query.get("device_id")).toBe("0")
    expect(r.query.get("is_desktop")).toBe("1")
    expect(r.query.get("desktop_version")).toBeTruthy()
  }
})

test("a claimed mid-week day reports the points and streak", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({
    base_resp: { status_code: 0 },
    data: { days: week(4, { status: 3 }) },
  }))
  expect(await checkin()).toEqual({ outcome: "done", credit: 10, streak: 4 })
})

test("the check-in requests are signed like the account API", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, panel(1))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 20 } }))
  await checkin()
  await checkin()
  const claim = f.seen.find((r) => r.path === CLAIM)
  expect(f.seen.map((r) => r.path)).toEqual([STATUS, CLAIM, STATUS, STATUS])
  // one number for this computer, not a new one each time
  expect(new Set(f.seen.map((r) => r.query.get("device_id"))).size).toBe(1)
  for (const r of f.seen) {
    expect(r.headers.get("user-agent")).toBe(CHROME_UA)
    expect(r.headers.get("origin")).toBe(f.origin)
    expect(r.headers.get("referer")).toBe(f.origin + "/")
    expect(r.headers.get("accept-language")).toBe("zh-CN,zh;q=0.9")
    expect(r.headers.get("yy")).toBeTruthy()
    expect(r.headers.get("x-timestamp")).toBeTruthy()
    expect(r.headers.get("x-signature")).toBeTruthy()
    expect(r.query.get("device_platform")).toBe("web")
    expect(r.headers.get("token")).toBe("tok")
    expect(r.query.get("is_desktop")).toBeNull()
    expect(r.query.get("client")).toBe("web")
    expect(r.query.get("browser_name")).toBe("Chrome")
    expect(r.query.get("os_name")).toBe("Windows")
    expect(r.query.get("lang")).toBe("zh-CN")
    expect(r.query.get("sys_language")).toBe("zh")
    expect(r.query.get("device_id")).toMatch(/^[1-9]\d{7}$/)
    expect(r.query.get("user_id")).toBe("u-42")
    expect(r.query.get("timezone_offset")).toBe(String(new Date().getTimezoneOffset() * -60))
  }
  expect(claim?.text).toBe("{}")
})

// Magic_zero on Discord: the international site's check-in was refused
// (HTTP 401) while the same account chatted. MiniMax Code asks it as the
// account (user_id its realUserID); the fake turns away anyone else, as
// a check-in asked as user 0 was.
const asTheAccount = (r) => (r.query.get("user_id") === "u-42" ? null : new Response("", { status: 401 }))

test("the international check-in is asked as the account, not as user 0", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, (r) => asTheAccount(r) ?? json({ base_resp: { status_code: 0 }, data: { days: week(2) } }))
  f.route("POST " + CLAIM, (r) => asTheAccount(r) ?? json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 20 } }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => {} } } })
  expect(await plugin.auth.checkin(async () => auth)).toEqual({ outcome: "claimed", credit: 20, streak: 2 })
  expect(f.seen.filter((r) => r.path === STATUS || r.path === CLAIM).map((r) => r.query.get("user_id"))).toEqual(["u-42", "u-42"])
})

test("an account saved without its user id has it looked up before the check-in", async () => {
  f = fakeMiniMax()
  f.route("GET /v1/api/user/info", () => json({ statusInfo: { code: 0 }, data: { userInfo: { realUserID: "u-42", userEmail: "a@example.com" } } }))
  f.route("GET " + STATUS, (r) => asTheAccount(r) ?? json({ base_resp: { status_code: 0 }, data: { days: week(1, { status: 3 }) } }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => {} } } })
  const { realUserID, ...noID } = auth
  expect(await plugin.auth.checkin(async () => noID)).toEqual({ outcome: "done", credit: 10, streak: 1 })
  expect(f.seen.map((r) => r.path)).toEqual(["/v1/api/user/info", STATUS])
})

test("an account whose user id can't be read is failed without a check-in", async () => {
  f = fakeMiniMax()
  f.route("GET /v1/api/user/info", () => new Response("", { status: 401 }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => {} } } })
  const { realUserID, ...noID } = auth
  const out = await plugin.auth.checkin(async () => noID)
  expect(out.outcome).toBe("failed")
  expect(f.seen.filter((r) => r.path === STATUS)).toHaveLength(0)
})

// MiniMax Code 0.6.12's minimax-cloud origins (chunk-5ADYFF2U, HA):
// agent.minimaxi.com for cn, agent.minimax.io for en, the account API's
// hosts. The China site's chat host (agent.minimax.cn) is not one of them.
test("the China panel is asked on MiniMax Code's minimax-cloud host, not the chat host", async () => {
  f = fakeMiniMax()
  const was = { ..._internal.SITES["minimax-code"] }
  Object.assign(_internal.SITES["minimax-code"], {
    agent: f.origin,
    llm: "https://chat.example",
  })
  try {
    f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1, { status: 3 }) } }))
    const plugin = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => {} } } })
    const out = await plugin.auth.checkin(async () => auth)
    expect(out).toEqual({ outcome: "done", credit: 10, streak: 1 })
    expect(f.seen.filter((r) => r.path === STATUS)).toHaveLength(1)
  } finally {
    Object.assign(_internal.SITES["minimax-code"], was)
  }
})

// Magic_zero on Discord, with 0.1.4: still "check-in: the sign-in was
// refused (HTTP 401)" while chats went through. minimax-cloud answers a
// token it doesn't take with 401 {"error":"invalid access token"} (asked
// of agent.minimax.io). MiniMax Code's /checkin (T9.request) meets a 401
// by renewing the sign-in (handleUnauthorized), reading the user id again
// for the new token, and asking once more; the plugin's chat fetch also
// renews on a 401, so only the check-in showed it.
const refused = () => json({ error: "invalid access token" }, 401)
const onlyNew = (r) => (r.headers.get("authorization") === "Bearer new" ? null : refused())

for (const [name, Plugin] of [["international", MiniMaxCodeGlobalAuthPlugin], ["China", MiniMaxCodeAuthPlugin]]) {
  test(`a ${name} check-in turned away with 401 is renewed and asked once more, as MiniMax Code does`, async () => {
    f = fakeMiniMax()
    const saved = []
    f.route("POST /oauth2/token", () => json({ access_token: "new", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 }))
    f.route("GET /v1/api/user/info", (r) => onlyNew(r) ?? json({ statusInfo: { code: 0 }, data: { userInfo: { realUserID: "u-42" } } }))
    f.route("GET " + STATUS, (r) => onlyNew(r) ?? asTheAccount(r) ?? panel(2)())
    f.route("POST " + CLAIM, (r) => onlyNew(r) ?? asTheAccount(r) ?? json({ base_resp: { status_code: 0 }, data: { claim_result: 1, points: 20 } }))
    const plugin = await Plugin({ client: { auth: { set: async (v) => (saved.push(v.body), true) } } })
    expect(await plugin.auth.checkin(async () => auth)).toEqual({ outcome: "claimed", credit: 20, streak: 2 })
    const asked = f.seen.map((r) => [r.path, r.headers.get("authorization")])
    expect(asked).toEqual([
      [STATUS, "Bearer tok"],
      ["/oauth2/token", null],
      ["/v1/api/user/info", "Bearer new"],
      [STATUS, "Bearer new"],
      [CLAIM, "Bearer new"],
      ...(name === "China" ? [[STATUS, "Bearer new"]] : []),
    ])
    expect(f.seen.find((r) => r.path === "/oauth2/token").form).toMatchObject({ grant_type: "refresh_token", refresh_token: "r" })
    expect(saved.map((a) => a.access)).toEqual(["new"])
  })
}

test("a check-in still turned away after the renewal is failed, asked only twice", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ access_token: "new", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 }))
  f.route("GET /v1/api/user/info", () => json({ statusInfo: { code: 0 }, data: { userInfo: { realUserID: "u-42" } } }))
  f.route("GET " + STATUS, refused)
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const out = await plugin.auth.checkin(async () => auth)
  expect(out.outcome).toBe("failed")
  expect(out.message).toBe("check-in status: the sign-in was refused (HTTP 401)")
  expect(out.signIn).toBeUndefined()
  expect(f.seen.filter((r) => r.path === STATUS)).toHaveLength(2)
  expect(f.seen.filter((r) => r.path === "/oauth2/token")).toHaveLength(1)
})

test("a 401 whose renewal says the account is signed out says so", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ error: "invalid_grant" }, 400))
  f.route("GET " + STATUS, refused)
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const out = await plugin.auth.checkin(async () => auth)
  expect(out.outcome).toBe("failed")
  expect(out.signIn).toBe("expired")
  expect(f.seen.filter((r) => r.path === STATUS)).toHaveLength(1)
})

test("a 403 is not renewed", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => new Response("no", { status: 403 }))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(f.seen.filter((r) => r.path === "/oauth2/token")).toHaveLength(0)
})

test("a day that hasn't started is inactive", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(8).map((d) => ({ ...d, status: 1 })) } }))
  expect(await checkin()).toEqual({ outcome: "inactive" })
})

test("a day that isn't available is ineligible", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1, { status: 4 }) } }))
  expect(await checkin()).toEqual({ outcome: "ineligible" })
})

test("a panel without days is failed", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: [] } }))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("no panel")
})

test("a reply without a panel is failed", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({}))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("no panel")
})

test("a non-2xx panel is failed", async () => {
  for (const body of [
    json({ error: "invalid signature" }, 400),
    json({ message: "internal" }, 502),
  ]) {
    f?.close()
    f = fakeMiniMax()
    f.route("GET " + STATUS, () => body)
    const out = await checkin()
    expect(out.outcome).toBe("failed")
    expect(out.message).toMatch(/HTTP (400|502)/)
  }
})

test("a panel without today is inactive and no claim is made", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(8).map((d) => ({ ...d, is_today: false })) } }))
  expect(await checkin()).toEqual({ outcome: "inactive" })
  expect(f.seen.filter((r) => r.path === CLAIM)).toHaveLength(0)
})

test("the panel's error is failed with its words", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 1004, status_msg: "login fail" } }))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("login fail")
})

test("a turned-away token is failed without signing the account out", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => new Response("no", { status: 401 }))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.signIn).toBeUndefined()
})

test("a forbidden check-in is failed without signing the account out", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => new Response("no", { status: 403 }))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("403")
  expect(out.signIn).toBeUndefined()
})

test("an unknown claim_result is failed", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(1) } }))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 0 }, data: { claim_result: 9 } }))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("claim_result")
})

test("a not-signed-in account is failed without a request", async () => {
  f = fakeMiniMax()
  const plugin = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => {} } } })
  const out = await plugin.auth.checkin(async () => ({ type: "api", key: "k" }))
  expect(out.outcome).toBe("failed")
  expect(out.message).toBe("not signed in")
  expect(f.seen.length).toBe(0)
})

// leminhnhutphpwp (plugins#2326): 18 of 19 international accounts got
// "check-in: HTTP 500" while one checked in with the same request. The
// 500's body was dropped, so neither the Usage card nor magpie's log said
// what MiniMax answered, nor which of the two calls it answered so.
test("a 500 to the status call says what MiniMax answered, naming the status call", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ error: "internal error", code: 50001 }, 500))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toBe("check-in status: HTTP 500: error internal error; code 50001")
  expect(f.seen.filter((r) => r.path === CLAIM)).toHaveLength(0)
})

test("a 500 to the claim says what MiniMax answered, naming the claim", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 0 }, data: { days: week(2) } }))
  f.route("POST " + CLAIM, () => json({ base_resp: { status_code: 1000, status_msg: "系统繁忙，请稍后再试" } }, 500))
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toBe("check-in claim: HTTP 500: 系统繁忙，请稍后再试; code 1000")
})

test("a non-JSON 500 says the start of its text, whitespace and a page's tags gone", async () => {
  f = fakeMiniMax()
  const page = "<html>\n<head><title>500 Internal Server Error</title><style>body{x:1}</style></head>\n<body>\n<center><h1>500   Internal Server Error</h1></center>\n<hr><center>nginx</center>\n</body></html>"
  f.route("GET " + STATUS, () => new Response(page, { status: 500, headers: { "content-type": "text/html" } }))
  const out = await checkin()
  expect(out.message).toBe("check-in status: HTTP 500: 500 Internal Server Error 500 Internal Server Error nginx")
})

test("a long reply is cut to about 200 characters", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => new Response("upstream   failed\n\t" + "x".repeat(5000), { status: 502 }))
  const out = await checkin()
  const said = out.message.slice("check-in status: HTTP 502: ".length)
  expect(out.message.startsWith("check-in status: HTTP 502: upstream failed xxx")).toBe(true)
  expect(said.length).toBeLessThanOrEqual(201)
  expect(said.endsWith("…")).toBe(true)
})

test("an empty 500 says the reply was empty", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => new Response("", { status: 500 }))
  expect((await checkin()).message).toBe("check-in status: HTTP 500: an empty reply")
})

test("a 500 whose body can't be read says so, not that it was empty", async () => {
  f = fakeMiniMax()
  // the head and part of the body, then the connection closed: the
  // status is had, the body isn't
  const raw = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(s) {
        s.write("HTTP/1.1 500 Internal Server Error\r\nContent-Type: text/plain\r\nContent-Length: 4096\r\n\r\npartial")
        s.end()
      },
    },
  })
  const site = _internal.SITES["minimax-code"]
  site.agent = `http://127.0.0.1:${raw.port}`
  try {
    const out = await checkin()
    expect(out.outcome).toBe("failed")
    expect(out.message).toStartWith("check-in status: HTTP 500: the reply couldn't be read (")
    expect(out.message).not.toContain("empty")
    expect(out.message).not.toContain("partial")
  } finally {
    raw.stop(true)
  }
})

test("nothing of the request's token, cookies or headers goes into the error", async () => {
  f = fakeMiniMax()
  const secret = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1LTQyIn0.c2lnbmF0dXJlLWJ5dGVz"
  let sig
  f.route("GET " + STATUS, (r) => {
    sig = r.headers.get("x-signature")
    return json({ error: `bad token ${secret}`, message: `Bearer ${secret} rejected`, cookie: "sid=abc" }, 500)
  })
  const plugin = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => {} } } })
  const out = await plugin.auth.checkin(async () => ({ ...auth, access: secret }))
  expect(out.outcome).toBe("failed")
  expect(out.message).toStartWith("check-in status: HTTP 500: error bad token …")
  expect(out.message).not.toContain(secret)
  expect(out.message).not.toContain("eyJ")
  expect(out.message).not.toContain(sig)
  expect(out.message).not.toContain("sid=abc")
  expect(out.message).not.toMatch(/x-signature|authorization|user-agent/i)
})

test("saidIn reads a reply it couldn't read as unknown", () => {
  expect(_internal.saidIn({ why: "ECONNRESET: socket hang up" })).toBe("the reply couldn't be read (ECONNRESET: socket hang up)")
  expect(_internal.saidIn({ text: "  \n " })).toBe("an empty reply")
  expect(_internal.saidIn({ text: JSON.stringify({ error: { message: "quota", code: "E1" } }) })).toBe("error quota; code E1")
  expect(_internal.saidIn({ text: JSON.stringify({ data: { a: 1 } }) })).toBe('{"data":{"a":1}}')
})

// plugins#2450 (Maple-COS, Tray2499, gpboyer2): MiniMax Code (Global) made
// daily check-in subscribers-only, answering HTTP 500 with code 1406011050
// for free accounts (coding_plan/remains answers 2062).
test("Global free account 500/1406011050 is ineligible with a clear reason", async () => {
  for (const body of [
    { message: "Something went wrong. Please try again later.", code: 1406011050 },
    { base_resp: { status_code: 1406011050, status_msg: "Something went wrong. Please try again later." } },
    { statusInfo: { code: 1406011050, message: "Something went wrong. Please try again later." } },
  ]) {
    f?.close()
    f = fakeMiniMax()
    f.route("GET " + STATUS, () => json(body, 500))
    f.route("GET /v1/api/openplatform/coding_plan/remains", () => json({ base_resp: { status_code: 2062, status_msg: "no active token plan subscription" } }))
    const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
    const out = await plugin.auth.checkin(async () => auth)
    expect(out).toEqual({
      outcome: "ineligible",
      message: "MiniMax Code (Global) daily check-in requires an active paid plan (code 1406011050)",
    })
    expect(f.seen.filter((r) => r.path === CLAIM)).toHaveLength(0)
  }
})

test("Global 500/1406011050 when plan endpoint is unavailable is still ineligible", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ message: "Something went wrong. Please try again later.", code: 1406011050 }, 500))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const out = await plugin.auth.checkin(async () => auth)
  expect(out.outcome).toBe("ineligible")
  expect(out.message).toContain("active paid plan")
  expect(out.message).toContain("1406011050")
})

test("Global paid account 500/1406011050 stays failed so retries continue", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ message: "Something went wrong. Please try again later.", code: 1406011050 }, 500))
  f.route("GET /v1/api/openplatform/coding_plan/remains", () => json({
    base_resp: { status_code: 0 },
    model_remains: [{ model_name: "general", current_interval_status: 1, current_interval_remaining_percent: 80 }],
  }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const out = await plugin.auth.checkin(async () => auth)
  expect(out.outcome).toBe("failed")
  expect(out.message).toBe("check-in status: HTTP 500: Something went wrong. Please try again later.; code 1406011050")
})

test("Global other 500 and China 500/1406011050 stay failed without probing the plan", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ error: "internal error", code: 50001 }, 500))
  const globalPlugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const gOut = await globalPlugin.auth.checkin(async () => auth)
  expect(gOut.outcome).toBe("failed")
  expect(f.seen.filter((r) => r.path === "/v1/api/openplatform/coding_plan/remains")).toHaveLength(0)

  f.close()
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ message: "Something went wrong. Please try again later.", code: 1406011050 }, 500))
  const cnOut = await checkin()
  expect(cnOut.outcome).toBe("failed")
  expect(cnOut.message).toContain("1406011050")
  expect(f.seen.filter((r) => r.path === "/v1/api/openplatform/coding_plan/remains")).toHaveLength(0)
})

// plugins#2800 (AlanOpsLab): MiniMax Code (Global) answers HTTP 200 with
// base_resp.status_code 1406010471 ("Daily check-in Credits are currently
// unavailable for this account.") — must report ineligible instead of
// failing and retrying every 30 minutes all day.
test("Global 200 + base_resp 1406010471 is ineligible without probing plan or claiming", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({
    base_resp: { status_code: 1406010471, status_msg: "Daily check-in Credits are currently unavailable for this account." },
  }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const out = await plugin.auth.checkin(async () => auth)
  expect(out).toEqual({
    outcome: "ineligible",
    message: "Daily check-in Credits are currently unavailable for this account (code 1406010471)",
  })
  expect(f.seen.filter((r) => r.path === CLAIM)).toHaveLength(0)
  expect(f.seen.filter((r) => r.path === "/v1/api/openplatform/coding_plan/remains")).toHaveLength(0)
})

test("China 200 + base_resp 1406010471 and Global other base_resp errors stay failed", async () => {
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({
    base_resp: { status_code: 1406010471, status_msg: "Daily check-in Credits are currently unavailable for this account." },
  }))
  const cnOut = await checkin()
  expect(cnOut.outcome).toBe("failed")

  f.close()
  f = fakeMiniMax()
  f.route("GET " + STATUS, () => json({ base_resp: { status_code: 1009, status_msg: "temporary error" } }))
  const plugin = await MiniMaxCodeGlobalAuthPlugin({ client: { auth: { set: async () => true } } })
  const gOut = await plugin.auth.checkin(async () => auth)
  expect(gOut.outcome).toBe("failed")
  expect(gOut.message).toContain("temporary error")
})
