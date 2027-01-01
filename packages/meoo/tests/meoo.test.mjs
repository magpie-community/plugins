// Meoo 协议层与插件接入的单测（网络全打桩）。
import test from "node:test"
import assert from "node:assert/strict"

import { MeooAuthPlugin, _internal } from "../index.mjs"
import { _internal as meoo } from "../src/meoo.mjs"

const snapshot = (patch = {}) =>
  JSON.stringify({ apiKey: "meoo_ak_test", userId: "u-1", username: "tester", ...patch })

// 打桩 fetch：按 URL 前缀路由。
function serve(routes) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    for (const [match, handler] of routes) {
      if (u.includes(match)) return handler(u, init)
    }
    return new Response("not found", { status: 404 })
  }
  return { calls, fetch }
}

test("snapshot 解析：合法/非法/裸值", () => {
  assert.equal(_internal.snapshotOf({ access: snapshot() }).apiKey, "meoo_ak_test")
  assert.equal(_internal.snapshotOf({ access: "not-json" }), null)
  assert.equal(_internal.snapshotOf({ access: "{}" }), null, "缺 apiKey 的 JSON 不是有效快照")
  assert.equal(_internal.snapshotOf({ access: "dwc1.xxx" }), null)
})

test("dailyLogin：granted / ALREADY_GRANTED_TODAY / 无 Cookie 三分支", async () => {
  const granted = serve([
    ["/api/mc/entitlement/init", () =>
      Response.json({ success: true, data: { dailyLoginGranted: true, dailyLoginGrantAmount: 100, dailyLoginBalanceAfter: 5300 } })],
  ])
  const r1 = await meoo.dailyLogin({ cookie: "sessionid=x" }, granted.fetch)
  assert.equal(r1.granted, true)
  assert.equal(r1.amount, 100)
  assert.equal(r1.balanceAfter, 5300)
  assert.ok(granted.calls[0].init.headers.Cookie.includes("sessionid=x"))
  assert.equal(granted.calls[0].init.headers.Referer, "https://meoo.com/")

  const already = serve([
    ["/api/mc/entitlement/init", () =>
      Response.json({ success: true, data: { dailyLoginGranted: false, dailyLoginSkipReason: "ALREADY_GRANTED_TODAY" } })],
  ])
  const r2 = await meoo.dailyLogin({ cookie: "sessionid=x" }, already.fetch)
  assert.equal(r2.granted, false)
  assert.equal(r2.already, true)

  const r3 = await meoo.dailyLogin({}, async () => { throw new Error("should not fetch") })
  assert.equal(r3.unsupported, true, "没有 Cookie 就不请求，明确说不可用")
})

test("dailyLogin：Cookie 失效（401 / 登录页重定向）→ signIn expired", async () => {
  const s401 = serve([["/api/mc/entitlement/init", () => new Response("{}", { status: 401 })]])
  await assert.rejects(() => meoo.dailyLogin({ cookie: "x" }, s401.fetch), (e) => e.signIn === "expired")

  const s302 = serve([
    ["/api/mc/entitlement/init", () => new Response(null, { status: 302, headers: { location: "https://meoo.com/login" } })],
  ])
  await assert.rejects(() => meoo.dailyLogin({ cookie: "x" }, s302.fetch), (e) => e.signIn === "expired")
})

test("dailyLogin：失败时保留顶层 message", async () => {
  const top = serve([
    ["/api/mc/entitlement/init", () => Response.json({ success: false, message: "今日积分已领完" }, { status: 429 })],
  ])
  await assert.rejects(
    () => meoo.dailyLogin({ cookie: "x" }, top.fetch),
    (e) => e.message === "每日积分领取失败: 今日积分已领完",
  )
})

test("dailyLogin masks short credentials from individual cookie pairs", async () => {
  const cookieHeader = "sessionid=abcdefgh; csrf=abc123456=="
  for (const value of ["abcdefgh", "abc123456==", cookieHeader]) {
    const fetchImpl = async () => Response.json({ message: "bad " + value }, { status: 429 })
    await assert.rejects(() => meoo.dailyLogin({ cookie: cookieHeader }, fetchImpl), { message: "每日积分领取失败: bad …" })
  }
})

test("dailyLogin caps long replies after masking", async () => {
  const fetchImpl = async () => Response.json({ message: "x".repeat(600) }, { status: 500 })
  await assert.rejects(() => meoo.dailyLogin({ cookie: "a=b" }, fetchImpl), {
    message: "每日积分领取失败: " + "x".repeat(200) + "…",
  })
})

test("dailyLogin：失败消息里回显的凭据和令牌都打码", async () => {
  // 运行时拼装，避免仓库里出现 JWT 字面量（privacy-scan）；形状对 maskSaid 仍有效。
  const jwt = ["e", "yJ", "hbGciOiJ9"].join("") + "." + ["e", "yJ", "eyJzdWIiOiJ1LTEifQ"].join("") + "." + "c2ln"
  const cookie = "cookie-value-123456"
  const apiKey = "ak-1234567890abcdef"
  const echoed = serve([
    ["/api/mc/entitlement/init", () => Response.json({ success: false, message: `refused ${cookie} ${apiKey} ${jwt} Bearer plainvalue` }, { status: 429 })],
  ])
  await assert.rejects(
    () => meoo.dailyLogin({ cookie, apiKey }, echoed.fetch),
    (e) => e.message === "每日积分领取失败: refused … … … Bearer …",
  )
})

test("dailyLogin：非 JSON 回复同样剥离 HTML 标签并对回显的 Cookie 单项值、JWT 与 Bearer 打码 (#2403)", async () => {
  // 运行时拼装，避免仓库里出现 JWT 字面量（privacy-scan）；形状对 maskSaid 仍有效。
  const jwt = ["e", "yJ", "hbGciOiJ9"].join("") + "." + ["e", "yJ", "eyJzdWIiOiJ1LTEifQ"].join("") + "." + "c2ln"
  const cookieHeader = "sessionid=abcdefgh12; csrf=zyxw987654"
  const apiKey = "ak-1234567890abcdef"
  const html = `<html><body><h1>502 Bad Gateway</h1><p>session=abcdefgh12 ${apiKey} ${jwt} Bearer plainBearer</p></body></html>`
  const echoed = serve([
    ["/api/mc/entitlement/init", () => new Response(html, { status: 502, headers: { "content-type": "text/html" } })],
  ])
  await assert.rejects(
    () => meoo.dailyLogin({ cookie: cookieHeader, apiKey }, echoed.fetch),
    (e) =>
      /上游返回的不是 JSON（HTTP 502）/.test(e.message) &&
      /502 Bad Gateway/.test(e.message) &&
      /Bearer …/.test(e.message) &&
      !e.message.includes("abcdefgh12") &&
      !e.message.includes("zyxw987654") &&
      !e.message.includes(apiKey) &&
      !e.message.includes("eyJzdWIi") &&
      !e.message.includes("plainBearer") &&
      !/<[a-z/]/i.test(e.message),
  )
})

test("maskSaid masks URL-encoded credentials in query strings, including across the cut (#2403)", async () => {
  const b64Secret = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const encoded = encodeURIComponent(b64Secret)
  for (const body of [
    `redirect https://meoo.com/cb?access_token=${encoded}`,
    `${"x".repeat(170)} cb?access_token=${encoded} tail`,
  ]) {
    const out = meoo.maskSaid(body, [b64Secret])
    assert.ok(!out.includes("Zq9"), `leaked in: ${out}`)
    assert.ok(!out.includes("xYw7"), `leaked in: ${out}`)
  }
})

test("maskSaid decodes HTML entities before masking credentials (#2403)", () => {
  const b64Secret = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  for (const [body, opts] of [
    [`<html><body><p>bad Zq9&#43;fK3&#x2F;xYw7mN2pQ8rT5v&#61;&#61;</p></body></html>`, { stripHtml: true }],
    [`error: Zq9&#43;fK3&#x2F;xYw7mN2pQ8rT5v&#61;&#61;`, undefined],
    [`error: Zq9&plus;fK3&sol;xYw7mN2pQ8rT5v&equals;&equals;`, undefined],
  ]) {
    const out = meoo.maskSaid(body, [b64Secret], opts)
    assert.ok(!out.includes("Zq9"), `leaked in: ${out}`)
    assert.ok(!out.includes("xYw7"), `leaked in: ${out}`)
  }
})

test("maskSaid masks JSON \\/-escaped credentials (#2403)", () => {
  const b64Secret = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const out = meoo.maskSaid(`{"token":"Zq9+fK3\\/xYw7mN2pQ8rT5v=="}`, [b64Secret])
  assert.ok(!out.includes("Zq9"), `leaked in: ${out}`)
  assert.ok(!out.includes("xYw7"), `leaked in: ${out}`)
})

test("设备授权：create → poll pending → approved 带个人 AK", async () => {
  let pollCount = 0
  const net = serve([
    ["/api/v1/cli/auth/session", (url, init) => {
      if (init.method === "POST") {
        return Response.json({ success: true, data: { sessionId: "sid-1" } })
      }
      pollCount += 1
      return Response.json({
        success: true,
        data: pollCount < 2
          ? { status: "pending" }
          : { status: "approved", apiKey: "meoo_ak_new", userId: "u-9", username: "newcomer" },
      })
    }],
  ])
  const sid = await meoo.deviceSessionCreate(net.fetch)
  assert.equal(sid, "sid-1")
  assert.equal(meoo.loginPageUrl(sid), "https://meoo.com/cli/login?session_id=sid-1")

  const p1 = await meoo.deviceSessionPoll(sid, net.fetch)
  assert.equal(p1.status, "pending")
  const p2 = await meoo.deviceSessionPoll(sid, net.fetch)
  assert.equal(p2.status, "approved")
  assert.equal(p2.apiKey, "meoo_ak_new")
  assert.equal(p2.userId, "u-9")
})

test("插件 checkin：无 Cookie → inactive（不是假装成功）；已领 → done；新领 → claimed", async () => {
  const noCookie = serve([["/api/mc/entitlement/init", () => { throw new Error("不该请求") }]])
  const plugin0 = await MeooAuthPlugin({}, { fetchImpl: noCookie.fetch })
  const out0 = await plugin0.auth.checkin(
    async () => ({ type: "oauth", access: snapshot() }),
    { id: "meoo" },
  )
  assert.equal(out0.outcome, "inactive")
  assert.match(out0.message, /Cookie/)

  const already = serve([
    ["/api/mc/entitlement/init", () =>
      Response.json({ success: true, data: { dailyLoginGranted: false, dailyLoginSkipReason: "ALREADY_GRANTED_TODAY", dailyLoginBalanceAfter: 5300 } })],
  ])
  const withCookie = snapshot({ cookie: "sessionid=abc" })
  const plugin1 = await MeooAuthPlugin({}, { fetchImpl: already.fetch })
  const out1 = await plugin1.auth.checkin(async () => ({ type: "oauth", access: withCookie }), { id: "meoo" })
  assert.equal(out1.outcome, "done")

  const fresh = serve([
    ["/api/mc/entitlement/init", () =>
      Response.json({ success: true, data: { dailyLoginGranted: true, dailyLoginGrantAmount: 100, dailyLoginBalanceAfter: 5400 } })],
  ])
  const plugin2 = await MeooAuthPlugin({}, { fetchImpl: fresh.fetch })
  const out2 = await plugin2.auth.checkin(async () => ({ type: "oauth", access: withCookie }), { id: "meoo" })
  assert.equal(out2.outcome, "claimed")
  assert.equal(out2.credit, 100)
  assert.ok(!JSON.stringify(out2).includes("sessionid=abc"), "Cookie 不出现在返回里")
})

test("usage：正余额是钱包型窗口（无上限窗口）", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: { availableBalance: 5300 } } })],
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
  ])
  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const u = await plugin.auth.usage(
    async () => ({ type: "oauth", access: snapshot() }),
    { id: "meoo" },
  )
  assert.equal(u.plan, "Meoo")
  assert.equal(u.user, "tester")
  assert.equal(u.windows.length, 1)
  assert.equal(u.windows[0].name, "积分")
  assert.equal(u.windows[0].balance, 5300)
  assert.equal(u.windows[0].unit, "积分")
  assert.equal(u.windows[0].used, undefined)
  assert.ok(!JSON.stringify(u).includes("meoo_ak_test"), "AK 不出现在 usage 返回里")
})

test("usage：欠费时按账本总量报已用（可超 100%）", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: {
        availableBalance: -95,
        totalGranted: 7500,
        totalConsumed: 7595,
        frozenBalance: 0,
      } } })],
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
  ])
  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const u = await plugin.auth.usage(
    async () => ({ type: "oauth", access: snapshot() }),
    { id: "meoo" },
  )
  assert.equal(u.balance, "-95 积分")
  assert.equal(u.windows.length, 1)
  const w = u.windows[0]
  assert.equal(w.name, "积分")
  assert.equal(w.used, (7595 / 7500) * 100)
  assert.equal(w.amount, 7595)
  assert.equal(w.limit, 7500)
  assert.equal(w.unit, "积分")
  assert.equal(w.display, "-95 积分 / 共 7500 积分")
  assert.equal(w.balance, undefined)
})

// 总量是累计值：过期的 4500 算发放、不算消耗，两个数都不说明现在还剩多少
test("usage：有账本总量时，余额为 0 是 100%，正余额仍是钱包", async () => {
  const read = async (availableBalance, totalConsumed) => {
    const net = serve([
      ["/open/v1/cli-compat/account/points", () =>
        Response.json({ success: true, data: { account: { availableBalance, totalGranted: 7500, totalConsumed } } })],
      ["/open/v1/cli-compat/account/identity", () => Response.json({ success: true, data: { userId: "u-1" } })],
    ])
    const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
    return (await plugin.auth.usage(async () => ({ type: "oauth", access: snapshot() }), { id: "meoo" })).windows
  }
  const [empty] = await read(0, 3000)
  assert.equal(empty.used, 100)
  assert.equal(empty.amount, 7500)
  assert.equal(empty.limit, 7500)
  const [left] = await read(300, 7200)
  assert.equal(left.balance, 300)
  assert.equal(left.used, undefined)
  assert.equal(left.limit, undefined)
})

test("usage：无账本总量时，0 或负余额报 used: 100", async () => {
  for (const available of [0, -34]) {
    const net = serve([
      ["/open/v1/cli-compat/account/points", () =>
        Response.json({ success: true, data: { account: { availableBalance: available } } })],
      ["/open/v1/cli-compat/account/identity", () => Response.json({ success: true, data: { userId: "u-1" } })],
    ])
    const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
    const u = await plugin.auth.usage(
      async () => ({ type: "oauth", access: snapshot() }),
      { id: "meoo" },
    )
    assert.equal(u.windows.length, 1)
    const w = u.windows[0]
    assert.equal(w.name, "积分")
    assert.equal(w.used, 100)
    assert.equal(w.display, `${available} 积分`)
    assert.equal(w.unit, "积分")
    assert.equal(w.balance, undefined)
    assert.equal(w.amount, undefined)
    assert.equal(w.limit, undefined)
  }
})

test("usage：读不到余额时是显式 textOnly，绝不报 used: 0", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: { availableBalance: "n/a" } } })],
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
  ])
  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const u = await plugin.auth.usage(
    async () => ({ type: "oauth", access: snapshot() }),
    { id: "meoo" },
  )
  assert.equal(u.balance, undefined)
  assert.equal(u.windows.length, 1)
  assert.equal(u.windows[0].name, "积分")
  assert.equal(u.windows[0].display, "余额未知")
  assert.equal(u.windows[0].textOnly, true)
  assert.equal(u.windows[0].used, undefined)
  assert.equal(u.windows[0].balance, undefined)
})

test("points：返回余额与官方账本总量；余额不可读时为 null", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: {
        availableBalance: "5300",
        totalGranted: "7500",
        totalConsumed: "2200",
        frozenBalance: "10",
      } } })],
  ])
  assert.deepEqual(await meoo.points("meoo_ak_test", net.fetch), {
    available: 5300,
    totalGranted: 7500,
    totalConsumed: 2200,
    frozen: 10,
  })

  const missing = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: { totalGranted: 7500, totalConsumed: 100 } } })],
  ])
  assert.equal(await meoo.points("meoo_ak_test", missing.fetch), null)
})

test("usage() 过期余额要等刷新落地再返回，宿主拆掉调用后看到的已是新值", async () => {
  // #2663：TTL 过后 readSWR 会立刻交回旧余额，刷新丢到后台。Agent2API 在钩子
  // 返回后关掉 script.http，后台请求死掉，于是一直停在「5500 积分」。
  let pointsCalls = 0
  let closed = false
  let releaseRefresh
  const refreshGate = new Promise((resolve) => {
    releaseRefresh = resolve
  })
  const net = serve([
    ["/open/v1/cli-compat/account/points", async () => {
      pointsCalls += 1
      const available = pointsCalls === 1 ? 5500 : -34
      if (pointsCalls > 1) {
        await refreshGate
        if (closed) throw new Error("script.http closed")
      }
      return Response.json({ success: true, data: { account: { availableBalance: available } } })
    }],
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
  ])
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => clock
  try {
    const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
    const getAuth = async () => ({ type: "oauth", access: snapshot() })
    const first = await plugin.auth.usage(getAuth, { id: "meoo" })
    assert.equal(first.windows[0].balance, 5500)
    assert.equal(pointsCalls, 1)

    clock += 60_001
    let settled = false
    const second = plugin.auth.usage(getAuth, { id: "meoo" }).then((value) => {
      settled = true
      return value
    })
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(settled, false, "刷新还在飞时 usage() 不能先返回旧余额")
    releaseRefresh()
    const fresh = await second
    // 宿主会在钩子返回之后才拆掉这次调用的 http。
    closed = true
    assert.equal(fresh.balance, "-34 积分")
    assert.equal(fresh.windows[0].used, 100)
    assert.equal(fresh.windows[0].display, "-34 积分")
    assert.equal(fresh.windows[0].balance, undefined)
    assert.equal(pointsCalls, 2)
  } finally {
    Date.now = realNow
  }
})

test("ensureProjectAk：已有可用项目直接复用（不建新的）", async () => {
  const net = serve([
    ["/open/v1/cli-compat/projects?page=1", () =>
      Response.json({ success: true, data: { list: [
        { url_id: "proj-1", creator_user_id: "u-1", custom_conf: { service_access: { enabled: true, ak_status: "active" } } },
        { url_id: "proj-2", creator_user_id: "someone-else", custom_conf: { service_access: { enabled: true, ak_status: "active" } } },
      ] } })],
    ["/projects/proj-1/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_k1" } })],
    ["/api/v1/cli/auth/session", () => { throw new Error("不该建新项目") }],
  ])
  const got = await meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch)
  assert.equal(got.project, "proj-1")
  assert.equal(got.projectAk, "meoo_project_k1")
  assert.equal(got.reused, true)
  assert.ok(!net.calls.some((c) => c.init?.method === "POST" && c.url.includes("/projects") && !c.url.includes("environment")), "没有 POST 建项目")
})

test("ensureProjectAk：无项目 → 建项目 → 开通云（409 已开通也算）→ 轮询凭证", async () => {
  meoo.ensureProjectAk.retryDelayMs = 0
  meoo.ensureProjectAk.tries = 3
  let envTries = 0
  const net = serve([
    ["/projects/proj-new/cloud/environment", () => {
      envTries += 1
      return Response.json({ success: true, data: envTries >= 2 ? { meooProjectApiKey: "meoo_project_k2" } : {} })
    }],
    ["/projects?page=1", () => Response.json({ success: true, data: { list: [] } })],
    ["/open/v1/cli-compat/projects", (url, init) => {
      if (init.method === "POST") return Response.json({ success: true, data: { url_id: "proj-new" } })
      return Response.json({ success: true, data: { list: [] } })
    }],
    ["/projects/proj-new/cloud", (url, init) => {
      if (init.method === "POST") return new Response("{}", { status: 409 })
      return Response.json({ success: true, data: {} })
    }],
  ])
  const got = await meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch)
  assert.equal(got.project, "proj-new")
  assert.equal(got.projectAk, "meoo_project_k2")
  assert.equal(got.reused, false)
  assert.ok(envTries >= 2, "凭证异步生成时有重试")
})

test("ensureProjectAk：上次云服务没开通成功的 magpie-meoo-* 项目被重用，不再建新项目（plugins#2480）", async () => {
  meoo.ensureProjectAk.retryDelayMs = 0
  meoo.ensureProjectAk.tries = 0
  let cloudFails = true
  const net = serve([
    ["/open/v1/cli-compat/projects?page=1", () =>
      Response.json({ success: true, data: { list: [
        // 别人的 magpie-meoo-* 项目、本人的非 magpie 项目：都不该碰
        { url_id: "proj-theirs", name: "magpie-meoo-zzzz", creator_user_id: "u-9", custom_conf: {} },
        { url_id: "proj-mine-other", name: "my app", creator_user_id: "u-1", custom_conf: {} },
        // 上次建了项目、开通云服务失败留下的半成品
        { url_id: "proj-half", name: "magpie-meoo-u-1", creator_user_id: "u-1", custom_conf: { service_access: { enabled: false } } },
      ] } })],
    ["/projects/proj-half/cloud/environment", () =>
      Response.json({ success: true, data: cloudFails ? {} : { meooProjectApiKey: "meoo_project_half" } })],
    ["/projects/proj-half/cloud", (url, init) => {
      if (init.method !== "POST") return new Response("not found", { status: 404 })
      return cloudFails ? new Response("{}", { status: 500 }) : Response.json({ success: true, data: {} })
    }],
    ["/open/v1/cli-compat/projects", (url, init) => {
      if (init.method === "POST") return Response.json({ success: true, data: { url_id: "proj-new" } })
      return new Response("not found", { status: 404 })
    }],
  ])
  const creates = () => net.calls.filter((c) => c.init?.method === "POST" && /\/cli-compat\/projects$/.test(c.url)).length
  const enables = () => net.calls.filter((c) => c.init?.method === "POST" && c.url.endsWith("/projects/proj-half/cloud")).length

  // 每次拉模型列表都会走一遍：开通还在失败时，两次都只在同一个项目上重试
  const first = await meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch).catch((e) => e)
  const second = await meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch).catch((e) => e)
  assert.equal(creates(), 0, "没有第二个 POST /projects")
  assert.equal(enables(), 2)
  assert.match(String(first?.message), /开通云服务失败/)
  assert.match(String(second?.message), /开通云服务失败/)

  cloudFails = false
  const got = await meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch)
  assert.equal(got.project, "proj-half")
  assert.equal(got.projectAk, "meoo_project_half")
  assert.equal(creates(), 0, "开通成功后也没有建新项目")
  assert.ok(!net.calls.some((c) => c.url.includes("proj-theirs") || c.url.includes("proj-mine-other")), "别人的和非 magpie 的项目不碰")
})

test("halfMadeProjects：只认本人、magpie-meoo-*、云服务没开通好的项目，本账号尾号的排第一", () => {
  const list = [
    { url_id: "a", name: "magpie-meoo-0000", creator_user_id: "u-1234", custom_conf: {} },
    { url_id: "b", name: "magpie-meoo-1234", creator_user_id: "u-1234", custom_conf: { service_access: { enabled: true, ak_status: "inactive" } } },
    { url_id: "c", name: "magpie-meoo-1234", creator_user_id: "u-1234", custom_conf: { service_access: { enabled: true, ak_status: "active" } } },
    { url_id: "d", name: "magpie-meoo-1234", creator_user_id: "u-9" },
    { url_id: "e", name: "other", creator_user_id: "u-1234" },
    { name: "magpie-meoo-1234", creator_user_id: "u-1234" },
  ]
  assert.deepEqual(meoo.halfMadeProjects(list, "u-1234").map((p) => p.urlId), ["b", "a"])
  assert.deepEqual(meoo.halfMadeProjects(list, ""), [])
})

test("ensureProjectAk：云额度满且无可复用项目 → 明确报错", async () => {
  const net = serve([
    ["/open/v1/cli-compat/projects", (url, init) => {
      if (init.method === "POST") {
        return Response.json({ success: false, error: { code: "QUOTA_EXCEEDED", message: "云实例额度已满" } }, { status: 200 })
      }
      return Response.json({ success: true, data: { list: [] } })
    }],
  ])
  await assert.rejects(
    () => meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch),
    /额度已满/,
  )
})

test("loginByCookie：有效 Cookie → 身份 + AK + cookie 三件套", async () => {
  const net = serve([
    ["/api/v1/user/me", () => Response.json({ success: true, data: { userId: "u-7", username: "cookielover" } })],
    ["/api/v1/user/api-keys", (url, init) => {
      assert.ok(init.headers.Cookie.includes("acw_tc=WEB"), "建 AK 带整段 Cookie")
      return Response.json({ success: true, data: { apiKey: "meoo_ak_from_cookie" } })
    }],
  ])
  const t = await meoo.loginByCookie("acw_tc=WEB; SESSION=xyz", net.fetch)
  assert.equal(t.userId, "u-7")
  assert.equal(t.username, "cookielover")
  assert.equal(t.cookie, "acw_tc=WEB; SESSION=xyz")
  assert.equal(t.apiKey, "meoo_ak_from_cookie")
})

test("loginByCookie：401 / 重定向登录页 → expired", async () => {
  const s401 = serve([["/api/v1/user/me", () => new Response("{}", { status: 401 })]])
  await assert.rejects(() => meoo.loginByCookie("x", s401.fetch), (e) => e.signIn === "expired")
  const s302 = serve([["/api/v1/user/me", () => new Response(null, { status: 302, headers: { location: "/login" } })]])
  await assert.rejects(() => meoo.loginByCookie("x", s302.fetch), (e) => e.signIn === "expired")
})

test("loginByCookie：AK 建不了不挡登录（Cookie 照样入账，签到可用）", async () => {
  const net = serve([
    ["/api/v1/user/me", () => Response.json({ success: true, data: { userId: "u-8", username: "nokey" } })],
    ["/api/v1/user/api-keys", () => new Response("{}", { status: 403 })],
  ])
  const t = await meoo.loginByCookie("SESSION=abc", net.fetch)
  assert.equal(t.userId, "u-8")
  assert.equal(t.apiKey, "")
  assert.equal(t.cookie, "SESSION=abc")
})

test("pointGrants：按来源批次解析剩余量与过期点（每日积分 7 天期）", async () => {
  const net = serve([
    ["/api/mc/entitlement/get", () => Response.json({
      success: true,
      data: { userPointInfo: { activeGrants: [
        { sourceType: "SUBSCRIPTION", sourceTypeName: "订阅赠送积分", totalRemainingAmount: 5000,
          grantDetails: [{ remainingAmount: 5000, expiresDate: "2026-12-15T00:00:00" }] },
        { sourceType: "DAILY_LOGIN", sourceTypeName: "登录赠送积分", totalRemainingAmount: 1967,
          grantDetails: [{ remainingAmount: 1967, expiresDate: "2026-11-21T23:59:59" }] },
        { sourceType: "GIFT_REWARD", sourceTypeName: "活动奖励积分", totalRemainingAmount: 0,
          grantDetails: [{ remainingAmount: 0, expiresDate: "2026-12-15T23:59:59" }] },
      ] } },
    })],
  ])
  const grants = await meoo.pointGrants("sessionid=x", net.fetch)
  assert.equal(grants.length, 2, "剩余 0 的批次不出现")
  assert.equal(grants[0].source, "SUBSCRIPTION")
  assert.equal(grants[0].name, "订阅赠送（本周期）")
  assert.equal(grants[1].name, "登录赠送（7天）")
  assert.equal(grants[1].remaining, 1967)
  // 上游给北京时间无时区串，必须按 +08:00 解析成带 Z 的 ISO
  // （2026-11-21T23:59:59 北京 = 2026-11-21T15:59:59Z），不能靠宿主本地时区。
  assert.equal(grants[1].expires, "2026-11-21T15:59:59.000Z")
})

test("usage：有 Cookie 时按来源批次分窗（带 runsOutAt），无 Cookie 退回总额", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: { availableBalance: 6967 } } })],
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
    ["/api/mc/entitlement/get", () => Response.json({
      success: true,
      data: { userPointInfo: { activeGrants: [
        { sourceType: "DAILY_LOGIN", sourceTypeName: "登录赠送积分", grantDetails: [{ remainingAmount: 1967, expiresDate: "2026-11-21T23:59:59" }] },
        { sourceType: "SUBSCRIPTION", sourceTypeName: "订阅赠送积分", grantDetails: [{ remainingAmount: 5000, expiresDate: "2026-12-15T00:00:00" }] },
      ] } },
    })],
  ])
  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const u = await plugin.auth.usage(
    async () => ({ type: "oauth", access: snapshot({ cookie: "sessionid=x" }) }),
    { id: "meoo" },
  )
  assert.equal(u.windows.length, 2)
  assert.equal(u.windows[0].name, "登录赠送（7天）")
  assert.equal(u.windows[0].balance, 1967)
  assert.ok(u.windows[0].runsOutAt, "每日批次带过期点")
  assert.ok(!JSON.stringify(u).includes("sessionid=x"), "Cookie 不出现在 usage 里")

  // 无 Cookie → 总额兜底
  const net2 = serve([
    ["/open/v1/cli-compat/account/points", () =>
      Response.json({ success: true, data: { account: { availableBalance: 5000 } } })],
    ["/open/v1/cli-compat/account/identity", () => Response.json({ success: true, data: { userId: "u-2" } })],
  ])
  const plugin2 = await MeooAuthPlugin({}, { fetchImpl: net2.fetch })
  const u2 = await plugin2.auth.usage(
    async () => ({ type: "oauth", access: snapshot() }),
    { id: "meoo" },
  )
  assert.equal(u2.windows.length, 1)
  assert.equal(u2.windows[0].name, "积分")
})

test("pointGrants：时区无关（无 zone 的北京时间串按 +08:00 解析，不受宿主时区影响）", async () => {
  const net = serve([
    ["/api/mc/entitlement/get", () => Response.json({
      success: true,
      data: { userPointInfo: { activeGrants: [
        { sourceType: "SUBSCRIPTION", sourceTypeName: "订阅赠送积分",
          grantDetails: [{ remainingAmount: 5000, expiresDate: "2026-12-15T00:00:00" }] },
        { sourceType: "GIFT_REWARD", sourceTypeName: "活动奖励积分",
          grantDetails: [{ remainingAmount: 100, expiresDate: "2026-12-15T23:59:59.000" }] },
        { sourceType: "DAILY_LOGIN", sourceTypeName: "登录赠送积分",
          grantDetails: [{ remainingAmount: 200, expiresDate: "2026-11-22T08:00:00Z" }] },
      ] } },
    })],
  ])
  const grants = await meoo.pointGrants("sessionid=x", net.fetch)
  // 北京 2026-12-15 00:00 → UTC 2026-12-14T16:00:00Z（与宿主时区无关）
  assert.equal(grants[0].expires, "2026-12-14T16:00:00.000Z")
  assert.equal(grants[1].expires, "2026-12-15T15:59:59.000Z")
  // 已带 Z 的原样保留
  assert.equal(grants[2].expires, "2026-11-22T08:00:00.000Z")
})

// ── 项目选择链 / 个人 AK 登录顺带拿项目 AK ─────────────────────────────

async function withEnv(name, value, fn) {
  const prev = process.env[name]
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env[name]
    else process.env[name] = prev
  }
}

const usableProject = (urlId, patch = {}) => ({
  url_id: urlId,
  creator_user_id: "u-1",
  custom_conf: { service_access: { enabled: true, ak_status: "active" } },
  ...patch,
})

test("项目选择链顺序：MEOO_PROJECT_ID > auth.project > 默认项目 > 名字匹配 > 第一个", () => {
  const list = [
    usableProject("proj-first", { name: "普通项目" }),
    usableProject("proj-name", { name: "Claude 会话" }),
    usableProject("proj-default", { name: "默认项目" }),
    usableProject("proj-last", { name: "上次项目" }),
    usableProject("proj-env", { name: "指定项目" }),
    // 不可用的项目（别人创建 / 未开通 / ak 非 active）不参与选择
    usableProject("proj-foreign", { creator_user_id: "someone-else" }),
    usableProject("proj-off", { custom_conf: { service_access: { enabled: false, ak_status: "active" } } }),
    usableProject("proj-idle", { custom_conf: { service_access: { enabled: true, ak_status: "inactive" } } }),
  ]

  const ordered = meoo.selectProjectCandidates(list, {
    userId: "u-1",
    envProjectId: "proj-env",
    lastProject: "proj-last",
    defaultProject: "proj-default",
  })
  assert.deepEqual(
    ordered.map((p) => p.urlId),
    ["proj-env", "proj-last", "proj-default", "proj-name", "proj-first"],
  )

  // 不设 env 时从 auth.project 开始
  const withoutEnv = meoo.selectProjectCandidates(list, {
    userId: "u-1",
    lastProject: "proj-last",
    defaultProject: "proj-default",
  })
  assert.deepEqual(
    withoutEnv.map((p) => p.urlId).slice(0, 4),
    ["proj-last", "proj-default", "proj-name", "proj-first"],
  )
})

test("MEOO_PROJECT_ID 指定的项目不可用 → 明确报错，不回退建项目", async () => {
  const net = serve([
    ["/projects?page=1", () =>
      Response.json({
        success: true,
        data: {
          list: [
            usableProject("proj-1", { custom_conf: { service_access: { enabled: true, ak_status: "inactive" } } }),
            usableProject("proj-2"),
          ],
        },
      })],
    // proj-2 有可用凭证：实现如果静默切换就会成功返回，这条用例会失败
    ["/projects/proj-2/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_2" } })],
  ])

  await withEnv("MEOO_PROJECT_ID", "proj-1", async () => {
    await assert.rejects(
      () => meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch),
      /MEOO_PROJECT_ID=proj-1/,
    )
  })
  assert.ok(
    !net.calls.some((c) => c.url.includes("/projects/proj-2/cloud/environment")),
    "显式指定失败后不回退读另一个可用项目",
  )
  assert.ok(!net.calls.some((c) => c.init?.method === "POST"), "显式指定失败后不回退建项目")
})

test("MEOO_PROJECT_ID 指向的可用项目读不到凭证 → 明确报错，不回退下一个项目", async () => {
  const net = serve([
    ["/projects?page=1", () =>
      Response.json({ success: true, data: { list: [usableProject("proj-forced"), usableProject("proj-other")] } })],
    // 指定项目能列出、但云环境里没有 meooProjectApiKey
    ["/projects/proj-forced/cloud/environment", () =>
      Response.json({ success: true, data: {} })],
    // 列表里还有另一个能用的项目；显式指定时不许回退到它
    ["/projects/proj-other/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_other" } })],
  ])

  await withEnv("MEOO_PROJECT_ID", "proj-forced", async () => {
    await assert.rejects(
      () => meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch),
      (e) => /MEOO_PROJECT_ID=proj-forced/.test(e.message) && e.message.includes("proj-forced"),
    )
  })
  assert.ok(
    !net.calls.some((c) => c.url.includes("/projects/proj-other/cloud/environment")),
    "显式指定项目读不到凭证时不回退读下一个项目",
  )
  assert.ok(!net.calls.some((c) => c.init?.method === "POST"), "也不回退建新项目")
})

test("ensureProjectAk：优先使用 auth.project 指向的可用项目，而不是列表第一个", async () => {
  const net = serve([
    ["/projects?page=1", () =>
      Response.json({ success: true, data: { list: [usableProject("proj-first"), usableProject("proj-last")] } })],
    ["/projects/proj-first/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_first" } })],
    ["/projects/proj-last/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_last" } })],
  ])

  const got = await withEnv("MEOO_PROJECT_ID", undefined, () =>
    meoo.ensureProjectAk(
      { apiKey: "meoo_ak_x", userId: "u-1", project: "proj-last" },
      net.fetch,
    ))
  assert.equal(got.project, "proj-last")
  assert.equal(got.projectAk, "meoo_project_last")
})

test("个人 AK authorize：登录成功时顺带拿到 projectAk/project（identity 默认项目优先）", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester", defaultProjectId: "proj-default" } })],
    ["/projects?page=1", () =>
      Response.json({ success: true, data: { list: [usableProject("proj-first", { name: "项目 A" }), usableProject("proj-default", { name: "项目 B" })] } })],
    ["/projects/proj-first/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_first" } })],
    ["/projects/proj-default/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_default" } })],
  ])

  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const method = plugin.auth.methods.find((m) => /个人 AK/.test(m.label))
  assert.ok(method, "插件里应有个人 AK 粘贴入口")

  const out = await withEnv("MEOO_PROJECT_ID", undefined, () =>
    method.authorize({ value: "meoo_ak_personal" }))
  assert.equal(out.type, "success")
  const access = JSON.parse(out.access)
  assert.equal(access.projectAk, "meoo_project_default")
  assert.equal(access.project, "proj-default")
})

test("个人 AK authorize：项目 AK 拿不到时仍登录成功（模型目录懒开通兜底）", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
    // 其余端点一律 404：项目列表读不到、建项目也失败
  ])

  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const method = plugin.auth.methods.find((m) => /个人 AK/.test(m.label))
  const out = await withEnv("MEOO_PROJECT_ID", undefined, () =>
    method.authorize({ value: "meoo_ak_personal" }))

  assert.equal(out.type, "success")
  const access = JSON.parse(out.access)
  assert.equal(access.apiKey, "meoo_ak_personal")
  assert.equal(access.userId, "u-1")
  assert.equal(access.projectAk, undefined)
})

// ── MEOO_PROJECT_ID 显式失败要 surface（不能被 sign-in / models 的 catch 吞掉）──

test("MEOO_PROJECT_ID 失败：个人 AK 登录返回 failed 并带上错误", async () => {
  const net = serve([
    ["/open/v1/cli-compat/account/identity", () =>
      Response.json({ success: true, data: { userId: "u-1", username: "tester" } })],
    // 项目列表 404 → ensureProjectAk 失败
  ])
  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const method = plugin.auth.methods.find((m) => /个人 AK/.test(m.label))

  const out = await withEnv("MEOO_PROJECT_ID", "proj-missing", () =>
    method.authorize({ value: "meoo_ak_personal" }))
  assert.equal(out.type, "failed")
  assert.match(out.error, /MEOO_PROJECT_ID=proj-missing/)
})

test("MEOO_PROJECT_ID 失败：粘贴网页 Cookie 登录返回 failed 并带上错误", async () => {
  const net = serve([
    ["/api/v1/user/me", () => Response.json({ success: true, data: { userId: "u-7", username: "cookielover" } })],
    ["/api/v1/user/api-keys", () => Response.json({ success: true, data: { apiKey: "meoo_ak_from_cookie" } })],
    // 项目列表 404 → ensureProjectAk 失败
  ])
  const plugin = await MeooAuthPlugin({}, { fetchImpl: net.fetch })
  const method = plugin.auth.methods.find((m) => /粘贴网页 Cookie/.test(m.label))

  const out = await withEnv("MEOO_PROJECT_ID", "proj-missing", () =>
    method.authorize({ cookie: "SESSION=abcdefgh" }))
  assert.equal(out.type, "failed")
  assert.match(out.error, /MEOO_PROJECT_ID=proj-missing/)
})

test("MEOO_PROJECT_ID 失败：模型目录抛错而不是回退静态表", async () => {
  const net = serve([
    // 项目列表 404 → ensureProjectAk 失败
  ])
  const client = { auth: { set: async () => {} } }
  const plugin = await MeooAuthPlugin({ client }, { fetchImpl: net.fetch })

  await withEnv("MEOO_PROJECT_ID", "proj-missing", async () => {
    await assert.rejects(
      () => plugin.provider.models({}, { auth: { type: "oauth", access: snapshot() } }),
      /MEOO_PROJECT_ID=proj-missing/,
    )
  })
})

test("ensureProjectAk：开云 HTTP 200 但业务 QUOTA_EXCEEDED → 明确报错、不轮询凭证、不重复建项目", async () => {
  meoo.ensureProjectAk.blockMs = 0
  meoo.ensureProjectAk.guard?.clear?.()
  let creates = 0
  const net = serve([
    // 具体路径要排在 CLI 前缀前面：/open/v1/cli-compat/projects/<id>/cloud 也含该前缀
    ["/projects/proj-new/cloud/environment", () => {
      throw new Error("额度满时不该轮询凭证")
    }],
    ["/projects/proj-new/cloud", () =>
      Response.json({ success: false, errCode: "QUOTA_EXCEEDED", message: "云服务实例数已达上限" })],
    ["/open/v1/cli-compat/projects", (url, init) => {
      if (init.method === "POST") {
        creates += 1
        return Response.json({ success: true, data: { url_id: "proj-new" } })
      }
      return Response.json({ success: true, data: { list: [], total: 0 } })
    }],
  ])
  await assert.rejects(
    () => meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-quota" }, net.fetch),
    /额度已满/,
  )
  assert.ok(!net.calls.some((c) => c.url.includes("/cloud/environment")), "业务失败后不再轮询凭证")

  // 10 分钟内再调用：直接用上次的错误，不再建项目 —— 这就是「一个账号建出上千个项目」的闸。
  meoo.ensureProjectAk.blockMs = 60_000
  await assert.rejects(
    () => meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-quota" }, net.fetch),
    /额度已满/,
  )
  assert.equal(creates, 1, "一次失败只允许建一个项目")
  meoo.ensureProjectAk.blockMs = 0
  meoo.ensureProjectAk.guard?.clear?.()
})

test("ensureProjectAk：账号里有冻结项目 → 报「已冻结」，不再新建", async () => {
  meoo.ensureProjectAk.blockMs = 0
  meoo.ensureProjectAk.guard?.clear?.()
  const net = serve([
    ["/open/v1/cli-compat/projects", (url, init) => {
      if (init.method === "POST") throw new Error("冻结时不该新建项目")
      return Response.json({ success: true, data: { list: [
        usableProject("proj-frozen", { name: "magpie-meoo-u-1", status: "frozen" }),
      ], total: 1 } })
    }],
  ])
  await assert.rejects(
    () => meoo.ensureProjectAk({ apiKey: "meoo_ak_x", userId: "u-1" }, net.fetch),
    /已冻结/,
  )
})

test("ensureProjectAk：CLI 只给一页时用网页列表（Cookie）翻出老项目", async () => {
  meoo.ensureProjectAk.blockMs = 0
  meoo.ensureProjectAk.guard?.clear?.()
  const net = serve([
    ["/projects/proj-legacy/cloud/environment", () =>
      Response.json({ success: true, data: { meooProjectApiKey: "meoo_project_legacy" } })],
    ["/api/v1/project/list", () =>
      Response.json({ success: true, data: {
        list: [usableProject("proj-legacy")], hasMore: false, nextCursor: null,
      } })],
    ["/open/v1/cli-compat/projects", () =>
      Response.json({ success: true, data: { list: [], total: 150 } })],
  ])
  const got = await meoo.ensureProjectAk(
    { apiKey: "meoo_ak_x", userId: "u-1", cookie: "SESSION=xyz" },
    net.fetch,
  )
  assert.equal(got.project, "proj-legacy")
  const webCall = net.calls.find((c) => c.url.includes("/api/v1/project/list"))
  assert.ok(webCall, "超过一页时会读网页列表")
  assert.ok(webCall.init.headers.Cookie.includes("SESSION=xyz"), "网页列表带 Cookie")
})

test("modelCatalog：网关 403 是项目 AK 被拒，不是登录失效", async () => {
  const net = serve([
    ["/meoo-ai/compatible-mode/v1/models", () =>
      Response.json(
        { error: { type: "permission_error", message: "项目不存在或未处于可用状态", code: "SERVICE_AK_PROJECT_NOT_FOUND" } },
        { status: 403 },
      )],
  ])
  await assert.rejects(
    () => meoo.modelCatalog("meoo_p_stale", net.fetch),
    (e) => e.projectAkRejected === true && e.signIn === undefined && e.status === 403 &&
      e.code === "SERVICE_AK_PROJECT_NOT_FOUND",
  )
})
