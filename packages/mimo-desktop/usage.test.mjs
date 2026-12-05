import { test, expect } from "bun:test"
import { MimoDesktopPlugin } from "./index.mjs"

const client = { auth: { set: async () => {} }, app: { log: async () => {} } }

function authFor(base) {
  return {
    type: "oauth",
    refresh: JSON.stringify({ userId: "u1", cUserId: "c1", passToken: "p1", deviceId: "d1", base }),
    access: JSON.stringify({ serviceToken: "st", userId: "u1", cUserId: "c1" }),
    expires: Date.now() + 60 * 60 * 1000,
  }
}

async function usageWith(payload, status = 200) {
  let seen
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      seen = { headers: req.headers, url: req.url }
      return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })
    },
  })
  const base = `http://127.0.0.1:${server.port}/api`
  const hooks = await MimoDesktopPlugin({ client })
  try {
    const got = await hooks.auth.usage(async () => authFor(base))
    return { got, seen }
  } finally {
    server.stop(true)
  }
}

test("usage reads the week's remaining allowance from the upstream", async () => {
  const { got, seen } = await usageWith({ code: 0, data: { percent: 37.5, resetAt: 1790230258 } })
  expect(new URL(seen.url).pathname).toBe("/api/user/usage")
  expect(seen.headers.get("cookie")).toContain("serviceToken=st")
  expect(seen.headers.get("x-mimo-source")).toBe("mimocode-cli-free")
  expect(seen.headers.get("x-client-version")).toBe("26.929.292248")
  expect(got).toEqual({
    plan: "Free",
    signIn: "kept",
    windows: [{
      name: "7 days",
      used: 62.5,
      span: 604800,
      resetsAt: new Date(1790230258 * 1000).toISOString(),
    }],
  })
})

test("usage reads a reset day as Beijing midnight when there is no epoch", async () => {
  const { got } = await usageWith({ code: 0, data: { percent: 100, resetDate: "2026-09-24" } })
  expect(got.windows[0]).toEqual({
    name: "7 days",
    used: 0,
    span: 604800,
    resetsAt: "2026-09-23T16:00:00.000Z",
  })
})

test("usage falls back to the reset day when resetAt is null, empty or non-positive", async () => {
  for (const resetAt of [null, "", 0, -1]) {
    const { got } = await usageWith({ code: 0, data: { percent: 100, resetAt, resetDate: "2026-09-24" } })
    expect(got.windows[0].resetsAt).toBe("2026-09-23T16:00:00.000Z")
  }
})

test("usage reports the upstream's error instead of inventing a window", async () => {
  const { got } = await usageWith({ code: 46109, msg: "not served here" })
  expect(got.windows).toBeUndefined()
  expect(got.error).toContain("46109")
  expect(got.error).toContain("not served here")
})
