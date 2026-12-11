import { describe, expect, test } from "bun:test"
import {
  isSafetyRefusalBody,
  relabelledResponse,
  safetyRelabelFetch,
} from "./lib/safety-relabel.mjs"

const SECURITY = JSON.stringify({
  error: { code: null, message: "SenseNova: Inappropriate input/output rejected for security reasons (HTTP 400)", param: null, type: "invalid_request_error" },
})
const RACCOON = JSON.stringify({
  error: { code: "100041", message: "商汤小浣熊: Inappropriate input/output rejected for security reasons", param: null, type: "invalid_request_error" },
})
const CHECK = JSON.stringify({ type: "content_check_error", code: "content_check_rejected", message: "The request contains sensitive content." })
const GENERIC = JSON.stringify({ error: { code: null, message: "SenseNova: inference request is invalid (HTTP 400)", type: "invalid_request_error" } })
const GO_SHAPE = JSON.stringify({ error: { message: "invalid request: json: cannot unmarshal object into Go struct field", type: "invalid_request_error" } })

function res(status, body) {
  return new Response(body, { status, headers: { "content-type": "application/json" } })
}

describe("raccoon safety-refusal relabel", () => {
  test("detects the three refusal shapes and nothing else", () => {
    expect(isSafetyRefusalBody(400, SECURITY)).toBe(true)
    expect(isSafetyRefusalBody(400, RACCOON)).toBe(true)
    expect(isSafetyRefusalBody(400, CHECK)).toBe(true)
    expect(isSafetyRefusalBody(400, GENERIC)).toBe(false)
    expect(isSafetyRefusalBody(400, GO_SHAPE)).toBe(false)
    expect(isSafetyRefusalBody(200, SECURITY)).toBe(false)
    expect(isSafetyRefusalBody(429, SECURITY)).toBe(false)
    expect(isSafetyRefusalBody(400, "")).toBe(false)
  })

  test("relabel keeps the status, the vendor message and adds the content_filter class", async () => {
    const out = relabelledResponse(res(400, RACCOON), RACCOON)
    expect(out.status).toBe(400)
    const body = JSON.parse(await out.text())
    expect(body.error.type).toBe("content_filter")
    expect(body.error.code).toBe("content_filter")
    expect(body.error.upstream_message).toContain("Inappropriate input/output rejected for security reasons")
    expect(body.error.message).toContain("content filter")
    expect(body.error.message).toContain("upstream said")
  })

  test("relabel without a JSON body still relabels, without upstream_message", async () => {
    const out = relabelledResponse(res(400, "Inappropriate input/output rejected for security reasons"), "Inappropriate input/output rejected for security reasons")
    const body = JSON.parse(await out.text())
    expect(body.error.type).toBe("content_filter")
    expect(body.error.upstream_message).toBeUndefined()
  })

  test("wrapper passes through everything but a safety 400", async () => {
    const marker = new Response("untouched", { status: 200 })
    const next = async (input) => {
      const url = String(input)
      if (url.endsWith("safety")) return res(400, RACCOON)
      if (url.endsWith("generic")) return res(400, GENERIC)
      if (url.endsWith("ok")) return marker
      return res(429, "busy")
    }
    const wrapped = safetyRelabelFetch(next)
    expect(await wrapped("http://x/ok", {})).toBe(marker)
    expect((await wrapped("http://x/busy", {})).status).toBe(429)
    const generic = await wrapped("http://x/generic", {})
    expect(generic.status).toBe(400)
    expect(await generic.text()).toBe(GENERIC)
    const safety = await wrapped("http://x/safety", {})
    expect(safety.status).toBe(400)
    expect(JSON.parse(await safety.text()).error.type).toBe("content_filter")
  })

  test("revert-fix: with the relabel disabled the real wrapper hands the vendor class through", async () => {
    // The switch is the wrapper's own `enabled` option, so a broken
    // production branch is what this exercises, not a hand-copied stand-in.
    const next = async () => res(400, RACCOON)
    const off = safetyRelabelFetch(next, { enabled: false })
    const body = JSON.parse(await (await off("http://x/safety", {})).text())
    expect(body.error.type).toBe("invalid_request_error")

    const on = safetyRelabelFetch(next, { enabled: true })
    const fixed = JSON.parse(await (await on("http://x/safety", {})).text())
    expect(fixed.error.type).toBe("content_filter")
  })
})

// The relabel must fire on the real request path: an upstream 400 carrying
// raccoon's refusal is handed to the caller as a content_filter refusal.
test("loader relabels an upstream safety 400 to content_filter", async () => {
  const { RaccoonAuthPlugin } = await import("./index.mjs")
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname.endsWith("/chat/completions")) {
        return Response.json(
          { error: { code: "100041", message: "Inappropriate input/output rejected for security reasons", type: "invalid_request_error" } },
          { status: 400 },
        )
      }
      return Response.json({ code: 0, data: { models: [] } })
    },
  })
  const prevSite = process.env.RACCOON_MAIN_SITE_URL
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
  try {
    const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
    const p = Buffer.from(JSON.stringify({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
    const tok = `${h}.${p}.sig`
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: tok, expires: Date.now() + 3600_000 }))
    const out = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "sn-sensenova-6-8-flash-lite", messages: [{ role: "user", content: "x" }] }),
    })
    expect(out.status).toBe(400)
    const body = JSON.parse(await out.text())
    expect(body.error.type).toBe("content_filter")
    expect(body.error.upstream_message).toContain("Inappropriate input/output")
  } finally {
    server.stop(true)
    if (prevSite === undefined) delete process.env.RACCOON_MAIN_SITE_URL
    else process.env.RACCOON_MAIN_SITE_URL = prevSite
  }
})
