import { test, expect, afterEach } from "bun:test"
import { AmazonQuickAuthPlugin, _internal } from "./index.mjs"

const tenantUrl = "https://cell.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev"
const auth = {
  type: "oauth",
  access: "aoa_1234567890abcdef",
  refresh: "aor_1234567890abcdef",
  expires: Date.now() + 60 * 60 * 1000,
  tenantUrl,
  issuerUrl: "https://identitycenter.amazonaws.com/ssoins-abc",
  region: "us-east-1",
  clientId: "client",
  clientSecret: "secret",
}
const getAuth = async () => auth
const realFetch = globalThis.fetch

afterEach(() => { globalThis.fetch = realFetch })

async function plugin(client = { auth: { set: async () => {} } }) {
  return AmazonQuickAuthPlugin({ client })
}

test("the plugin declares one provider, two sign-ins, a loader and usage", async () => {
  const hooks = await plugin()
  expect(hooks.auth.provider).toBe("amazon-quick")
  expect(hooks.auth.methods).toHaveLength(2)
  expect(hooks.auth.methods.every((m) => m.type === "oauth")).toBe(true)
  expect(typeof hooks.auth.loader).toBe("function")
  expect(typeof hooks.auth.usage).toBe("function")
  expect(typeof hooks.auth.refresh).toBe("function")
  expect(hooks.provider.id).toBe("amazon-quick")
})

test("config offers the Quick agent modes with no image attachment", async () => {
  const hooks = await plugin()
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const p = cfg.provider["amazon-quick"]
  expect(p.name).toBe("Amazon Quick")
  expect(p.npm).toBe("@ai-sdk/openai-compatible")
  expect(Object.keys(p.models)).toContain("quick-smart-thinking")
  for (const m of Object.values(p.models)) {
    expect(m.attachment).toBe(false)
    expect(m.limit.context).toBe(1000000)
  }
  expect(p.models["quick-smart"].variants.high).toEqual({ reasoningEffort: "high" })
})

test("the loader serves chat completions only and refuses other paths", async () => {
  const hooks = await plugin()
  const out = await hooks.auth.loader(getAuth)
  expect(out.baseURL).toBe("https://quick.aws.com/v1")
  const notChat = await out.fetch("https://quick.aws.com/v1/models", { method: "GET" })
  expect(notChat.status).toBe(404)
  const badBody = await out.fetch("https://quick.aws.com/v1/chat/completions", { method: "POST", body: "{" })
  expect(badBody.status).toBe(400)
})

test("an image is refused before anything reaches Quick", async () => {
  const hooks = await plugin()
  const out = await hooks.auth.loader(getAuth)
  const res = await out.fetch("https://quick.aws.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: "quick-balanced",
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }],
    }),
  })
  expect(res.status).toBe(400)
  expect((await res.json()).error.code).toBe("unsupported_image")
})

test("an unknown model is refused before anything reaches Quick", async () => {
  const hooks = await plugin()
  const out = await hooks.auth.loader(getAuth)
  const res = await out.fetch("https://quick.aws.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "gpt-5", messages: [{ role: "user", content: "hi" }] }),
  })
  expect(res.status).toBe(400)
  expect((await res.json()).error.code).toBe("unknown_model")
})

test("a lapsed token is renewed once and saved under the account", async () => {
  let posted
  globalThis.fetch = async (url, init) => {
    posted = { url: String(url), body: JSON.parse(init.body) }
    return Response.json({ accessToken: "aoa_newtoken123456", refreshToken: "aor_newtoken123456", expiresIn: 3600 })
  }
  let saved
  const hooks = await plugin({ auth: { set: async (arg) => { saved = arg.body } } })
  const lapsed = { ...auth, expires: Date.now() - 1000 }
  const next = await _internal.fresh(async () => lapsed)
  expect(posted.url).toBe("https://oidc.us-east-1.amazonaws.com/token")
  expect(posted.body).toEqual({ clientId: "client", clientSecret: "secret", grantType: "refresh_token", refreshToken: auth.refresh })
  expect(next.access).toBe("aoa_newtoken123456")
  expect(saved.access).toBe("aoa_newtoken123456")
})

test("usage maps Quick's monthly and session windows", async () => {
  globalThis.fetch = async () => Response.json({
    eventResponse: {
      invokeAgentResponse: JSON.stringify({
        type: "api_response",
        body: JSON.stringify({
          monthly: { used: 40, limit: 100, percent: 40, resets_at: 1780000000 },
          session: { used: 2, limit: 8, percent: 25, resume_in_minutes: 0 },
          subscription: { subscription_type: "PLUS" },
        }),
      }),
    },
  })
  const got = await _internal.readUsageForTest(getAuth)
  expect(got.plan).toBe("Plus")
  expect(got.signIn).toBe("kept")
  expect(got.windows).toMatchObject([
    { name: "Monthly", used: 40, amount: 40, limit: 100 },
    { name: "Session", used: 25, amount: 2, limit: 8 },
  ])
})

test("a 401 from Quick marks the sign-in expired, a network error keeps it", async () => {
  globalThis.fetch = async () => new Response("no", { status: 401 })
  expect((await _internal.readUsageForTest(getAuth)).signIn).toBe("expired")
  globalThis.fetch = async () => { throw new Error("offline") }
  const kept = await _internal.readUsageForTest(getAuth)
  expect(kept.signIn).toBe("kept")
  expect(kept.error).toContain("unreachable")
})

export const _unused = _internal
