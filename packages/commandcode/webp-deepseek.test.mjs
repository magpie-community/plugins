// liu1cun (magpie-community/plugins#3059): Command Code's Provider API
// refuses a WebP image to deepseek/deepseek-v4.1-flash with 400
// invalid_request_error, whatever type the data URL declares, while the
// same image as PNG or JPEG passes. DeepSeek Harness sends pictures with
// transparency as WebP. A DeepSeek model's WebP images sent inline now go
// as PNG, on chat completions, on Go's /v1/generate and on Responses.
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
  _internal.extraSeen.clear()
})

// a 3x2 RGBA picture, as lossless WebP, as lossy WebP, and as PNG
const WEBP = "UklGRh4AAABXRUJQVlA4TBEAAAAvAkAAEAdQ5CrUo1qBiOh/AAA="
const WEBP_LOSSY = "UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoDAAIAAUAmJaACdLoAA5gA/vWJH+N5vNa1v/37S/8Cd/8Cd/0MAAAA"
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAE0lEQVR4nGPkOiEXxQAFTAxIAAAedgFOmrpjbwAAAABJRU5ErkJggg=="
const DS = "deepseek/deepseek-v4.1-flash"

const isPng = (url) => {
  if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) return false
  const b = Buffer.from(url.slice("data:image/png;base64,".length), "base64")
  return b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
}
const pixels = async (url) => {
  const b = Buffer.from(url.slice(url.indexOf(",") + 1), "base64")
  const img = new Bun.Image(b)
  const meta = await img.metadata()
  return { format: meta.format, width: meta.width, height: meta.height }
}

// post sends body to path through an account of plan and gives the body
// the upstream was sent (the Provider API, or Go's /v1/generate params)
async function post(path, body, plan = "GOAT") {
  let seen
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url
    const p = new URL(url).pathname
    const raw = init.body ?? (input instanceof Request ? await input.text() : undefined)
    if (p === "/v1/generate") {
      seen = { path: p, json: JSON.parse(raw).params }
      return new Response(JSON.stringify({ type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1 } }) + "\n")
    }
    seen = { path: p, json: JSON.parse(raw) }
    return Response.json({ id: "r1", status: "completed", output: [], choices: [] })
  }
  const hooks = await CommandCodePlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "cc_test", metadata: { plan } }))
  const res = await loader.fetch("https://api.commandcode.ai/provider/v1" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(200)
  return seen
}

const chatWith = (model, url) => ({
  model,
  stream: false,
  messages: [{ role: "user", content: [{ type: "text", text: "What is in this image?" }, { type: "image_url", image_url: { url } }] }],
})

test("a WebP image to a DeepSeek model goes to the Provider API as a PNG of the same size", async () => {
  for (const webp of [WEBP, WEBP_LOSSY]) {
    const seen = await post("/chat/completions", chatWith(DS, "data:image/webp;base64," + webp))
    expect(seen.path).toBe("/provider/v1/chat/completions")
    const url = seen.json.messages[0].content[1].image_url.url
    expect(isPng(url)).toBe(true)
    expect(await pixels(url)).toEqual({ format: "png", width: 3, height: 2 })
    expect(seen.json.messages[0].content[0]).toEqual({ type: "text", text: "What is in this image?" })
  }
})

test("a WebP declared as PNG is known by its bytes and goes as a PNG too", async () => {
  const seen = await post("/chat/completions", chatWith(DS, "data:image/png;base64," + WEBP))
  expect(isPng(seen.json.messages[0].content[1].image_url.url)).toBe(true)
})

test("a WebP image_url given as a string goes as a PNG string", async () => {
  const body = { model: DS, messages: [{ role: "user", content: [{ type: "image_url", image_url: "data:image/webp;base64," + WEBP }] }] }
  const seen = await post("/chat/completions", body)
  expect(isPng(seen.json.messages[0].content[0].image_url)).toBe(true)
})

test("a PNG image, another model's WebP, and a WebP given by URL go as they came", async () => {
  const png = "data:image/png;base64," + PNG
  expect((await post("/chat/completions", chatWith(DS, png))).json).toEqual(chatWith(DS, png))
  const webp = "data:image/webp;base64," + WEBP
  const other = chatWith("moonshotai/Kimi-K3", webp)
  expect((await post("/chat/completions", other)).json).toEqual(other)
  const remote = chatWith(DS, "https://example.com/a.webp")
  expect((await post("/chat/completions", remote)).json).toEqual(remote)
})

test("a host without Bun.Image sends the WebP as it came", async () => {
  const realImage = Bun.Image
  Bun.Image = undefined
  try {
    const webp = chatWith(DS, "data:image/webp;base64," + WEBP)
    expect((await post("/chat/completions", webp)).json).toEqual(webp)
  } finally {
    Bun.Image = realImage
  }
})

test("Go's /v1/generate gets a DeepSeek model's WebP image as a PNG", async () => {
  const seen = await post("/chat/completions", chatWith(DS, "data:image/webp;base64," + WEBP), "Go")
  expect(seen.path).toBe("/v1/generate")
  const image = seen.json.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((p) => p.type === "image")
  expect(image).toBeDefined()
  expect(isPng(image.image)).toBe(true)
  expect(image.mimeType).toBe("image/png")
})

test("a Responses request's WebP images go to a DeepSeek model as PNG, in a message and in a tool result", async () => {
  const webp = "data:image/webp;base64," + WEBP
  const body = {
    model: DS,
    input: [
      { role: "user", content: [{ type: "input_text", text: "look" }, { type: "input_image", image_url: webp }] },
      { type: "function_call", call_id: "c1", name: "read_image", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: [{ type: "input_image", image_url: webp }] },
    ],
    tools: [{ type: "function", name: "read_image", parameters: { type: "object", properties: {} } }],
  }
  const seen = await post("/responses", body)
  expect(seen.path).toBe("/provider/v1/responses")
  expect(isPng(seen.json.input[0].content[1].image_url)).toBe(true)
  expect(isPng(seen.json.input[2].output[0].image_url)).toBe(true)
  const other = { ...body, model: "moonshotai/Kimi-K3" }
  expect((await post("/responses", other)).json).toEqual(other)
})
