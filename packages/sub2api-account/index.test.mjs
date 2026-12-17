import assert from "node:assert/strict"
import test from "node:test"
import create from "./index.mjs"

const origin = "https://sub2api.example.test"
const now = Date.parse("2026-01-10T00:00:00Z")
const inputs = {
  origin, groupID: "2", apiKey: "synthetic-model-key",
  protocol: "both", email: "user@example.test", password: "synthetic-password",
}

test("uses separate credentials and returns only the selected subscription windows", async () => {
  const subscription = {
    group_id: 2, status: "active", weekly_usage_usd: 13.25,
    weekly_window_start: "2026-01-09T06:00:00Z", expires_at: "2026-02-01T00:00:00Z",
    group: { name: "Test plan", weekly_limit_usd: 90, daily_limit_usd: null },
  }
  const data = (body) => Response.json({ code: 0, data: body })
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
