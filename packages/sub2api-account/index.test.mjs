import assert from "node:assert/strict"
import test from "node:test"
import create from "./index.mjs"

const origin = "https://sub2api.example.test"
const now = Date.parse("2026-01-10T00:00:00Z")
const inputs = {
  origin, groupID: "2", apiKey: "synthetic-model-key",
  protocol: "both", email: "user@example.test", password: "synthetic-password",
}
const data = (body) => Response.json({ code: 0, data: body })

test("uses separate credentials and returns only the selected subscription windows", async () => {
  const subscription = {
    user_id: 42, group_id: 2, status: "active", weekly_usage_usd: 13.25,
    weekly_window_start: "2026-01-09T06:00:00Z", expires_at: "2026-02-01T00:00:00Z",
    group: { name: "Test plan", weekly_limit_usd: 90, daily_limit_usd: null },
  }
  let access = "dashboard-access"
  const requested = new Set()
  const plugin = await create({}, {
    now: () => now,
    fetcher: async (url, init) => {
      assert.ok(url.startsWith(origin + "/"))
      assert.equal(init.redirect, "error")
      const path = new URL(url).pathname
      requested.add(path)
      if (path === "/api/v1/auth/login") {
        assert.deepEqual(JSON.parse(init.body), { email: inputs.email, password: inputs.password })
        assert.equal(init.headers.authorization, undefined)
        return data({ access_token: access, refresh_token: "dashboard-refresh", expires_in: 1800 })
      }
      if (path === "/api/v1/auth/refresh") {
        assert.deepEqual(JSON.parse(init.body), { refresh_token: "dashboard-refresh" })
        assert.equal(init.headers.authorization, undefined)
        access = "renewed-dashboard-access"
        return data({ access_token: access, refresh_token: "renewed-dashboard-refresh", expires_in: 1800 })
      }
      if (path === "/api/v1/subscriptions") {
        assert.equal(init.headers.authorization, "Bearer " + access)
        return data([{ ...subscription, group_id: 1 }, subscription])
      }
      assert.equal(path, "/v1/models")
      assert.equal(init.headers.authorization, "Bearer " + inputs.apiKey)
      return Response.json({ data: [{ id: "sample-model" }] })
    },
  })

  const login = await plugin.auth.methods[0].authorize(inputs)
  assert.equal(login.type, "success", login.error)
  assert.equal(login.expires, now + 1800 * 1000)
  assert.ok(!("password" in login))
  const fresh = await plugin.auth.refresh(login)
  assert.equal(fresh.refresh, "renewed-dashboard-refresh")
  const account = { ...login, ...fresh }
  const quota = await plugin.auth.usage(async () => account)
  assert.equal(quota.plan, "Test plan")
  assert.deepEqual(quota.windows.map((w) => [w.name, w.amount, w.limit, w.resetsAt]), [
    ["7 days", 13.25, 90, "2026-01-16T06:00:00.000Z"],
  ])
  assert.equal((await plugin.auth.loader(async () => account)).apiKey, inputs.apiKey)
  assert.deepEqual((await plugin.provider.models({}, { auth: account }))["sample-model"].also, ["@ai-sdk/openai"])
  assert.equal(requested.size, 4)
})

test("refuses invalid station URLs before transmitting credentials", async () => {
  let requests = 0
  const plugin = await create({}, { fetcher: async () => { requests++ } })
  for (const url of ["http://sub2api.example.test", origin + "/admin", origin + "?x=1"]) {
    assert.equal((await plugin.auth.methods[0].authorize({ ...inputs, origin: url })).type, "failed")
  }
  assert.equal(requests, 0)
})

test("marks rejected refresh tokens expired and leaves server errors retryable", async () => {
  let status = 401
  const plugin = await create({}, {
    fetcher: async (url) => {
      assert.equal(url, origin + "/api/v1/auth/refresh")
      return new Response(null, { status })
    },
  })
  const current = { origin, refresh: "synthetic-refresh-token" }

  for (status of [401, 403]) {
    await assert.rejects(plugin.auth.refresh(current), { status, signIn: "expired" })
  }
  status = 503
  await assert.rejects(plugin.auth.refresh(current), (error) => {
    assert.equal(error.status, 503)
    assert.equal(error.signIn, undefined)
    return true
  })
})

test("temporary tokens skip scheduled renewal and report expiration on usage", async () => {
  const expires = now + 10000
  const claims = Buffer.from(JSON.stringify({ exp: expires / 1000 })).toString("base64url")
  const access = "header." + claims + ".signature"
  let clock = now
  const plugin = await create({}, {
    now: () => clock,
    fetcher: async (url, init) => {
      assert.ok(clock < expires, "expired credentials must not be sent")
      if (url.endsWith("/api/v1/subscriptions")) {
        assert.equal(init.headers.authorization, "Bearer " + access)
        return data([{ user_id: 42, group_id: 2, status: "active", group: { name: "Test plan" } }])
      }
      assert.equal(url, origin + "/v1/models")
      return data([{ id: "sample-model" }])
    },
  })
  const method = plugin.auth.methods[1]
  const login = await method.authorize({ ...inputs, access: " Bearer " + access + " " })
  assert.equal(login.type, "success", login.error)
  assert.equal(login.expires, 0)
  assert.equal(login.refresh, "")
  assert.equal(await plugin.auth.refresh(login), undefined)
  assert.deepEqual(await plugin.auth.refresh({ ...login, expires }), { expires: 0 })
  assert.equal((await plugin.auth.usage(async () => login)).plan, "Test plan")

  clock = expires
  assert.equal((await plugin.auth.usage(async () => login)).signIn, "expired")
  assert.match((await method.authorize({ ...inputs, access })).error, /已过期/)
})

test("account IDs distinguish users and instances sharing a host and group", async () => {
  let userID = 42
  const plugin = await create({}, {
    now: () => now,
    fetcher: async (url) => {
      switch (new URL(url).pathname) {
        case "/api/v1/auth/login":
          return data({ access_token: "dashboard-access", refresh_token: "dashboard-refresh", expires_in: 1800 })
        case "/api/v1/subscriptions":
          return data([{ user_id: userID, group_id: 2, status: "active" }])
        case "/v1/models":
          return data([{ id: "sample-model" }])
        default:
          assert.fail("Unexpected URL " + url)
      }
    },
  })
  const signIn = async (overrides = {}) => {
    const login = await plugin.auth.methods[0].authorize({ ...inputs, ...overrides })
    assert.equal(login.type, "success", login.error)
    return login.accountId
  }

  const accountId = await signIn()
  assert.equal(accountId, await signIn({ email: "new-address@example.test" }))
  assert.notEqual(accountId, await signIn({ origin: origin + ":8443" }))
  userID = 43
  assert.notEqual(accountId, await signIn())
})

test("rejects missing sign-in fields before sending requests", async () => {
  let requests = 0
  const plugin = await create({}, { fetcher: async () => { requests++ } })
  const [account, temporary] = plugin.auth.methods
  for (const value of [undefined, "  "]) {
    assert.match((await account.authorize({ ...inputs, email: value })).error, /请填写/)
    assert.match((await account.authorize({ ...inputs, password: value })).error, /请填写/)
    assert.match((await temporary.authorize({ ...inputs, access: value })).error, /请填写/)
  }
  assert.match((await temporary.authorize({ ...inputs, access: "Bearer " })).error, /请填写/)
  assert.equal(requests, 0)
})
