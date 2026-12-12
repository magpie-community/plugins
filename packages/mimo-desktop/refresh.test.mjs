import { test, expect } from "bun:test"
import { MimoDesktopPlugin } from "./index.mjs"

function authFor(base, expires) {
  return {
    type: "oauth",
    refresh: JSON.stringify({ userId: "u1", cUserId: "c1", passToken: "p1", deviceId: "d1", base }),
    access: JSON.stringify({ serviceToken: "old", userId: "u1", cUserId: "c1" }),
    expires,
  }
}

const SSE = 'data: {"id":"chatcmpl-9","object":"chat.completion.chunk","created":1700000009,"model":"mimo-x-pro-preview","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'

test("loader renews a session that is inside the refresh lead and saves it", async () => {
  let saved
  let chats = 0
  const client = { auth: { set: async ({ body }) => { saved = body } }, app: { log: async () => {} } }
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url)
      if (url.pathname === "/api/user/xiaomi/me") {
        const has = (req.headers.get("cookie") ?? "").includes("serviceToken=fresh")
        if (!has) return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${server.port}/serviceLogin` } })
        return Response.json({ code: 0, data: { userId: "u1" } })
      }
      if (url.pathname === "/serviceLogin") {
        return new Response(null, { status: 302, headers: { location: "/api/sts", "set-cookie": "serviceToken=fresh; Path=/" } })
      }
      if (url.pathname === "/api/sts") return new Response(null, { status: 302, headers: { location: "/api/user/xiaomi/me" } })
      chats++
      const cookie = req.headers.get("cookie") ?? ""
      expect(cookie).toContain("serviceToken=fresh")
      return new Response(SSE, { headers: { "content-type": "text/event-stream" } })
    },
  })
  const base = `http://127.0.0.1:${server.port}/api`
  const expires = Date.now() + 60 * 1000
  const hooks = await MimoDesktopPlugin({ client })
  try {
    const loader = await hooks.auth.loader(async () => authFor(base, expires))
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-pro", messages: [{ role: "user", content: "hi" }], stream: true }),
    })
    expect(await res.text()).toContain('"content":"ok"')
    expect(chats).toBe(1)
    expect(JSON.parse(saved.access).serviceToken).toBe("fresh")
    expect(JSON.parse(saved.access).mimopc_serviceToken).toBe("fresh")
    expect(saved.expires - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000)
  } finally {
    server.stop(true)
  }
})

test("refresh reports region refusals from the status and the response body", async () => {
  const answers = [
    () => new Response("<html>not served here</html>", { status: 403, headers: { "content-type": "text/html" } }),
    () => Response.json({ code: 403, msg: "not served here" }),
    () => Response.json({ code: 46109, msg: "not served here" }),
  ]
  for (const answer of answers) {
    const server = Bun.serve({ port: 0, fetch: async () => answer() })
    const base = `http://127.0.0.1:${server.port}/api`
    const hooks = await MimoDesktopPlugin({ client: { auth: { set: async () => {} }, app: { log: async () => {} } } })
    try {
      const err = await hooks.auth.refresh(authFor(base, Date.now() + 60 * 60 * 1000)).then(() => null, (e) => e)
      expect(err.message).toContain("doesn't serve")
      expect(err.signIn).toBeUndefined()
    } finally {
      server.stop(true)
    }
  }
})

test("loader retries saving a renewed sign-in and logs when every attempt fails", async () => {
  let saves = 0
  let logged
  const client = {
    auth: { set: async () => { saves++; throw new Error("disk full") } },
    app: { log: async ({ body }) => { logged = body } },
  }
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url)
      if (url.pathname === "/api/user/xiaomi/me") {
        const has = (req.headers.get("cookie") ?? "").includes("serviceToken=fresh")
        if (!has) return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${server.port}/serviceLogin` } })
        return Response.json({ code: 0, data: { userId: "u1" } })
      }
      if (url.pathname === "/serviceLogin") {
        return new Response(null, { status: 302, headers: { location: "/api/sts", "set-cookie": "serviceToken=fresh; Path=/" } })
      }
      if (url.pathname === "/api/sts") return new Response(null, { status: 302, headers: { location: "/api/user/xiaomi/me" } })
      return new Response(SSE, { headers: { "content-type": "text/event-stream" } })
    },
  })
  const base = `http://127.0.0.1:${server.port}/api`
  const hooks = await MimoDesktopPlugin({ client })
  try {
    const loader = await hooks.auth.loader(async () => authFor(base, Date.now() + 60 * 1000))
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-pro", messages: [{ role: "user", content: "hi" }], stream: true }),
    })
    expect(res.status).toBe(200)
    expect(saves).toBe(3)
    expect(logged.message).toContain("disk full")
  } finally {
    server.stop(true)
  }
})

test("refresh marks a passToken the server no longer takes as expired", async () => {
  const server = Bun.serve({ port: 0, fetch: async () => Response.json({ code: 700, msg: "passToken invalid" }) })
  const base = `http://127.0.0.1:${server.port}/api`
  const hooks = await MimoDesktopPlugin({ client: { auth: { set: async () => {} }, app: { log: async () => {} } } })
  try {
    await expect(hooks.auth.refresh(authFor(base, Date.now() + 60 * 60 * 1000))).rejects.toMatchObject({ signIn: "expired" })
  } finally {
    server.stop(true)
  }
})
