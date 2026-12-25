import { test, expect } from "bun:test"
import { gzipSync } from "node:zlib"
import { MimoDesktopPlugin } from "./index.mjs"

const client = {
  auth: { set: async () => {} },
  app: { log: async () => {} },
}

function authFor(base) {
  return {
    type: "oauth",
    refresh: JSON.stringify({ userId: "u1", cUserId: "c1", passToken: "p1", deviceId: "d1", base }),
    access: JSON.stringify({ serviceToken: "st", userId: "u1", cUserId: "c1" }),
    expires: Date.now() + 60 * 60 * 1000,
  }
}

async function serve(handler) {
  const server = Bun.serve({ port: 0, fetch: handler })
  const base = `http://127.0.0.1:${server.port}/api`
  const getAuth = async () => authFor(base)
  const hooks = await MimoDesktopPlugin({ client })
  const loader = await hooks.auth.loader(getAuth)
  return { server, base, loader, getAuth }
}

const SSE = [
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"mimo-x-pro-preview","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"content":" there"},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
].join("")

test("loader sends the session cookies and a normalized streaming payload", async () => {
  let seen
  const { server, base, loader } = await serve(async (req) => {
    seen = { headers: req.headers, body: await req.json() }
    return new Response(SSE, { headers: { "content-type": "text/event-stream" } })
  })
  try {
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer gateway",
        "x-api-key": "gateway",
        "x-magpie-account": "a1",
        host: "gateway.example",
        origin: "https://gateway.example",
        "content-length": "999",
      },
      body: JSON.stringify({
        model: "mimo-auto",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
        n: 2,
        service_tier: "auto",
        metadata: { a: 1 },
      }),
    })
    expect(loader.baseURL).toBe(base + "/route")
    expect(seen.headers.get("authorization")).toBeNull()
    expect(seen.headers.get("x-api-key")).toBeNull()
    expect(seen.headers.get("x-magpie-account")).toBeNull()
    expect(seen.headers.get("host")).not.toBe("gateway.example")
    expect(seen.headers.get("origin")).toBeNull()
    expect(seen.headers.get("content-length")).not.toBe("999")
    expect(seen.headers.get("cookie")).toContain("serviceToken=st")
    expect(seen.headers.get("cookie")).toContain("mimopc_serviceToken=st")
    expect(seen.headers.get("x-mimo-source")).toBe("mimocode-cli-free")
    expect(seen.headers.get("x-client-version")).toBe("26.929.292248")
    expect(seen.headers.get("user-agent")).toContain("XiaomiMiMo/1.0")
    expect(seen.headers.get("accept")).toBe("text/event-stream")
    expect(seen.body.model).toBe("mimo-pro")
    expect(seen.body.stream).toBe(true)
    expect(seen.body.stream_options).toEqual({ include_usage: true })
    expect(seen.body.n).toBeUndefined()
    expect(seen.body.service_tier).toBeUndefined()
    expect(seen.body.metadata).toBeUndefined()
    expect(await res.text()).toBe(SSE)
  } finally {
    server.stop(true)
  }
})

test("loader strips compression headers before re-wrapping the upstream response", async () => {
  const gz = gzipSync(Buffer.from(SSE))
  const { server, loader } = await serve(async () => new Response(gz, {
    headers: { "content-type": "text/event-stream", "content-encoding": "gzip", "content-length": String(gz.length) },
  }))
  try {
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-pro", messages: [{ role: "user", content: "hi" }], stream: true }),
    })
    expect(res.headers.get("content-encoding")).toBeNull()
    expect(res.headers.get("content-length")).toBeNull()
    expect(await res.text()).toBe(SSE)
  } finally {
    server.stop(true)
  }
})

const RICH = [
  'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1700000001,"model":"mimo-x-pro-preview","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"think "},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"reasoning_content":"hard","content":"Hello"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_","arguments":"a"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"b"}}]},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"prompt_tokens_details":{"cached_tokens":4},"completion_tokens_details":{"reasoning_tokens":2}}}\n\n',
  'data: [DONE]\n\n',
].join("")

test("loader assembles a non-streaming chat.completion from the upstream SSE", async () => {
  let seen
  const { server, loader } = await serve(async (req) => {
    seen = { headers: req.headers, body: await req.json() }
    return new Response(RICH, { headers: { "content-type": "text/event-stream" } })
  })
  try {
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-x-pro-preview", messages: [{ role: "user", content: "hi" }], stream: false }),
    })
    expect(seen.headers.get("accept")).toBe("text/event-stream")
    expect(seen.body.stream).toBe(true)
    expect(seen.body.stream_options).toEqual({ include_usage: true })
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(await res.json()).toEqual({
      id: "chatcmpl-2",
      object: "chat.completion",
      created: 1700000001,
      model: "mimo-x-pro-preview",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: "Hello",
          reasoning_content: "think hard",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "ab" } }],
        },
        finish_reason: "tool_calls",
      }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        prompt_tokens_details: { cached_tokens: 4 },
        completion_tokens_details: { reasoning_tokens: 2 },
      },
    })
  } finally {
    server.stop(true)
  }
})

const NO_FINISH = [
  'data: {"id":"chatcmpl-3","object":"chat.completion.chunk","created":1700000003,"model":"mimo-pro","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
  'data: [DONE]\n\n',
].join("")

test("loader does not invent a finish reason the upstream never sent", async () => {
  const { server, loader } = await serve(async () => new Response(NO_FINISH, { headers: { "content-type": "text/event-stream" } }))
  try {
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-pro", messages: [{ role: "user", content: "hi" }], stream: false }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBeNull()
  } finally {
    server.stop(true)
  }
})

test("loader signs in again once when the upstream answers 401", async () => {
  let chats = 0
  let cookies = []
  const { server, loader } = await serve(async (req) => {
    const url = new URL(req.url)
    if (url.pathname === "/api/user/xiaomi/me") {
      const has = (req.headers.get("cookie") ?? "").includes("serviceToken=fresh")
      if (!has) return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${server.port}/serviceLogin` } })
      return Response.json({ code: 0, data: { userId: "u1", region: "CN" } })
    }
    if (url.pathname === "/serviceLogin") {
      return new Response(null, { status: 302, headers: { location: "/api/sts", "set-cookie": "serviceToken=fresh; Path=/" } })
    }
    if (url.pathname === "/api/sts") {
      return new Response(null, { status: 302, headers: { location: "/api/user/xiaomi/me" } })
    }
    chats++
    cookies = (req.headers.get("cookie") ?? "").split("; ").map((p) => p.split("=")[0])
    if (chats === 1) return Response.json({ error: { code: "unauthorized" } }, { status: 401 })
    return new Response(SSE, { headers: { "content-type": "text/event-stream" } })
  })
  try {
    const res = await loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-pro", messages: [{ role: "user", content: "hi" }], stream: true }),
    })
    expect(chats).toBe(2)
    expect(cookies).toContain("serviceToken")
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(SSE)
  } finally {
    server.stop(true)
  }
})

test("loader marks a chat request whose sign-in the server rejects as expired", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url)
      if (url.pathname === "/api/user/xiaomi/me") return Response.json({ code: 700, msg: "passToken invalid" })
      return Response.json({ error: { code: "unauthorized" } }, { status: 401 })
    },
  })
  const base = `http://127.0.0.1:${server.port}/api`
  const hooks = await MimoDesktopPlugin({ client })
  try {
    const loader = await hooks.auth.loader(async () => authFor(base))
    await expect(loader.fetch(loader.baseURL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mimo-pro", messages: [{ role: "user", content: "hi" }], stream: true }),
    })).rejects.toMatchObject({ signIn: "expired" })
  } finally {
    server.stop(true)
  }
})
