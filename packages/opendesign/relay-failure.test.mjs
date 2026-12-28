// A relay's own 400 is the relay's failure, not the request's (#5219).
// amr-link answers a request it, or the vendor behind it, turned away with
// `400 "[code=upstream_error] The request could not be completed."`; magpie
// read that as the request's own shape, so a routing group ended at that
// account and its next members were never asked (Open Design's plan models
// answered 52 requests that way in one day). The plugin's fetch notes it with
// magpie's shape-refused header, so the group's next member is asked once and
// this account doesn't rest, as for a relay's own "Upstream request failed".
// The request's own 400 stays one, and another status is never a shape
// refusal whatever its words.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

const request = {
  model: "claude-haiku-5.5",
  max_tokens: 64000,
  stream: true,
  messages: [{ role: "user", content: "What is the capital of France?" }],
}

// refuse answers the plugin's fetch with status and that body, as amr-link
// does, and gives back what was sent upstream
function refuse(status, body) {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    sent.push({ url: String(input instanceof Request ? input.url : input), key: new Headers(init.headers).get("x-api-key") })
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  }
  return sent
}

const send = (path) =>
  _internal.signFor("sk-amr-b")("https://amr-link.open-design.ai" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  })

const UPSTREAM_FAILED = {
  error: { message: "[code=upstream_error] The request could not be completed.", type: "upstream_error" },
}

test("a relay's 400 [code=upstream_error] is marked as a shape refusal", async () => {
  const sent = refuse(400, UPSTREAM_FAILED)
  const res = await send("/v1/messages")
  expect(sent.length).toBe(1)
  expect(res.status).toBe(400)
  expect(res.headers.get("x-magpie-shape-refused")).toBe("1")
  const said = await res.text()
  expect(said).toContain("[code=upstream_error]")
  expect(said).toContain("could not be completed")
  expect(res.headers.get("content-type")).toContain("application/json")
})

test("on a chat request the same relay 400 is marked too", async () => {
  const sent = refuse(400, UPSTREAM_FAILED)
  const res = await send("/v1/chat/completions")
  expect(sent.length).toBe(1)
  expect(res.status).toBe(400)
  expect(res.headers.get("x-magpie-shape-refused")).toBe("1")
  expect(await res.text()).toContain("[code=upstream_error]")
})

test("the request's own 400 stays one", async () => {
  const sent = refuse(400, { error: { message: "field required", type: "invalid_request_error" } })
  const res = await send("/v1/messages")
  expect(sent.length).toBe(1)
  expect(res.status).toBe(400)
  expect(res.headers.get("x-magpie-shape-refused")).toBeNull()
  expect(await res.text()).toContain("field required")
})

test("another status is no shape refusal, whatever its words", async () => {
  const sent = refuse(429, UPSTREAM_FAILED)
  const res = await send("/v1/messages")
  expect(sent.length).toBe(1)
  expect(res.status).toBe(429)
  expect(res.headers.get("x-magpie-shape-refused")).toBeNull()
})
