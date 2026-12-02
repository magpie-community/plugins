// relay-proxy.mjs rewrites agy's internal title and safety pre-check calls
// (the lite model, thinkingLevel MINIMAL) only when the relay's model list
// doesn't have the lite model; a relay that lists it gets the call untouched.
// The main conversation's calls are never touched.
import { afterAll, beforeAll, expect, test } from "bun:test"
import http from "node:http"

const LITE = "gemini-3.1-flash-lite-preview"

// read when relay-proxy.mjs is imported below
process.env.AGY_RELAY_LITE_MODEL = "gemini-test-lite"
process.env.AGY_RELAY_LITE_LEVEL = "low"

const posts = []
let listMode = "has"
let listCalls = 0
let relay
// a URL of its own: another test file may have imported the module before the
// environment above was set, and the module reads it once
const { relayProxyBase } = await import(`../relay-proxy.mjs?relay-proxy-test=${Date.now()}`)

beforeAll(async () => {
  relay = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url.startsWith("/v1beta/models")) {
      listCalls++
      if (listMode === "fail") {
        res.writeHead(500, { "content-type": "application/json" })
        res.end('{"error":{"message":"boom"}}')
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        models: [{ name: listMode === "has" ? `models/${LITE}` : "models/gemini-test-main" }],
      }))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    posts.push({ url: req.url, method: req.method, body: Buffer.concat(chunks).toString("utf8") })
    res.writeHead(200, { "content-type": "application/json" })
    res.end("{}")
  })
  await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve))
})

afterAll(() => relay?.close())

function baseOf(key) {
  return relayProxyBase({ key, base: `http://127.0.0.1:${relay.address().port}` })
}

const liteBody = JSON.stringify({
  contents: [{ role: "user", parts: [{ text: "title" }] }],
  generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: "MINIMAL", thinkingBudget: -1 } },
})

async function post(base, model, body = liteBody) {
  const res = await fetch(`${base}/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  })
  expect(res.status).toBe(200)
  await res.text()
}

test("rewrites the lite call when the relay doesn't list the model", async () => {
  listMode = "missing"
  const base = baseOf("no-lite")
  await post(base, LITE)
  expect(posts.at(-1).url).toBe(`/v1beta/models/gemini-test-lite:generateContent`)
  const sent = JSON.parse(posts.at(-1).body)
  expect(sent.generationConfig.thinkingConfig.thinkingLevel).toBe("low")
  expect("thinkingBudget" in sent.generationConfig.thinkingConfig).toBe(false)
})

test("passes the lite call through when the relay lists the model", async () => {
  listMode = "has"
  const before = listCalls
  const base = baseOf("has-lite")
  await post(base, LITE)
  expect(listCalls).toBe(before + 1)
  expect(posts.at(-1).url).toBe(`/v1beta/models/${LITE}:generateContent`)
  expect(JSON.parse(posts.at(-1).body)).toEqual(JSON.parse(liteBody))
  // the answer is remembered: a second lite call doesn't list models again
  await post(base, LITE)
  expect(listCalls).toBe(before + 1)
})

test("falls back to the rewrite when the model list can't be read", async () => {
  listMode = "fail"
  const base = baseOf("list-fails")
  await post(base, LITE)
  expect(posts.at(-1).url).toBe(`/v1beta/models/gemini-test-lite:generateContent`)
  expect(JSON.parse(posts.at(-1).body).generationConfig.thinkingConfig.thinkingLevel).toBe("low")
})

test("passes the main conversation's model and level through", async () => {
  listMode = "has"
  const before = listCalls
  const body = { contents: [], generationConfig: { thinkingConfig: { thinkingLevel: "XHIGH" } } }
  const res = await fetch(`${baseOf("main")}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(200)
  expect(listCalls).toBe(before)
  expect(posts.at(-1).url).toBe(`/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`)
  expect(JSON.parse(posts.at(-1).body)).toEqual(body)
})
