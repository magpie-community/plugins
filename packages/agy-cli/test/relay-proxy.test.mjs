// relay-proxy.mjs rewrites agy's internal title and safety pre-check calls
// (the lite model, thinkingLevel MINIMAL) to a model and level a Gemini API
// relay serves, and leaves the main conversation's calls untouched.
import { afterAll, beforeAll, expect, test } from "bun:test"
import http from "node:http"

const LITE = "gemini-3.1-flash-lite-preview"

// read when relay-proxy.mjs is imported below
process.env.AGY_RELAY_LITE_MODEL = "gemini-test-lite"
process.env.AGY_RELAY_LITE_LEVEL = "low"

const seen = []
let relay
// a URL of its own: another test file may have imported the module before the
// environment above was set, and the module reads it once
const { relayProxyBase } = await import(`../relay-proxy.mjs?relay-proxy-test=${Date.now()}`)

beforeAll(async () => {
  relay = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    seen.push({ url: req.url, method: req.method, body: Buffer.concat(chunks).toString("utf8") })
    res.writeHead(200, { "content-type": "application/json" })
    res.end("{}")
  })
  await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve))
})

afterAll(() => relay?.close())

function baseOf(key = "test-key") {
  return relayProxyBase({ key, base: `http://127.0.0.1:${relay.address().port}` })
}

test("rewrites the lite call to the configured model and level", async () => {
  const res = await fetch(`${baseOf()}/v1beta/models/${LITE}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [],
      generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } },
    }),
  })
  expect(res.status).toBe(200)
  const last = seen.at(-1)
  expect(last.url).toBe(`/v1beta/models/gemini-test-lite:streamGenerateContent?alt=sse`)
  const sent = JSON.parse(last.body)
  expect(sent.generationConfig.thinkingConfig.thinkingLevel).toBe("low")
  expect("thinkingBudget" in sent.generationConfig.thinkingConfig).toBe(false)
})

test("passes the main conversation's model and level through", async () => {
  const body = { contents: [], generationConfig: { thinkingConfig: { thinkingLevel: "XHIGH" } } }
  const res = await fetch(`${baseOf()}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(200)
  const last = seen.at(-1)
  expect(last.url).toBe(`/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`)
  expect(JSON.parse(last.body)).toEqual(body)
})
