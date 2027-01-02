import { afterEach, expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { RaccoonAuthPlugin } from "./index.mjs"

function fakeJwt(claims) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const p = Buffer.from(JSON.stringify(claims)).toString("base64url")
  return `${h}.${p}.sig`
}

function decrypt(value, key = "senseraccoon2023") {
  const raw = Buffer.from(value, "base64")
  const iv = raw.subarray(0, 16)
  const body = raw.subarray(16)
  const d = createDecipheriv("aes-128-cfb", Buffer.from(key, "utf8"), iv)
  return Buffer.concat([d.update(body), d.final()]).toString("utf8")
}

let server = null

afterEach(() => {
  server?.stop(true)
  server = null
  delete process.env.RACCOON_MAIN_SITE_URL
})

test("phone + password signs in once and stores no password", async () => {
  let loginBody = null
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url)
      if (req.method === "POST" && u.pathname === "/api/iam/v1/auth/login/password/phone") {
        loginBody = await req.json()
        const access = fakeJwt({
          sub: "pu-01a1test",
          exp: Math.floor(Date.now() / 1000) + 3600,
          sid: "ses-test",
        })
        return Response.json({ code: "OK", data: { access_token: access, token_type: "Bearer" } })
      }
      if (req.method === "GET" && u.pathname === "/api/web/auth/v1/user_info") {
        return Response.json({ code: 0, data: { phone: "138****8000" } })
      }
      return new Response("not found", { status: 404 })
    },
  })
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const method = hooks.auth.methods.find((m) => m.label.includes("手机号"))
  expect(method).toBeTruthy()
  expect(method.prompts.map((p) => p.key)).toEqual(["phone", "password"])

  const flow = await method.authorize({ phone: "+86 13800138000", password: "Secret123" })
  expect(flow.opened).toBe(true)
  expect(flow.callback).toBeTypeOf("function")

  const saved = await flow.callback()

  // The wire body is the login page's AES-CFB ciphertext, not plaintext.
  expect(loginBody.phone).not.toContain("13800138000")
  expect(loginBody.password).not.toContain("Secret123")
  expect(decrypt(loginBody.phone)).toBe("13800138000")
  expect(decrypt(loginBody.password)).toBe("Secret123")

  expect(saved.type).toBe("success")
  expect(saved.access).toBeTruthy()
  expect(saved.refresh).toBe("")
  expect(saved.password).toBeUndefined()
  expect(saved.loginPhone).toBeUndefined()
})
