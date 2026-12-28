import { afterEach, expect, mock, test } from "bun:test"
import { OpenDesignAuthPlugin } from "./index.mjs"
import {
  IMAGE_MODELS,
  OPTION_SUPPORT,
  _imageInternal as I,
  handleImageFetch,
  imageConfigModels,
  imageModels,
  imagePath,
  learnImageCatalog,
  resetImageCatalog,
} from "./image.mjs"

const realFetch = globalThis.fetch
afterEach(() => {
  mock.restore()
  globalThis.fetch = realFetch
  resetImageCatalog()
})

const MEDIA = "https://amr-link.open-design.ai/api/v1/media"
const pluginImages = "plugin://opendesign/v1/images"
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
const PNG = Buffer.from(PNG_B64, "base64")
const DATA_PNG = `data:image/png;base64,${PNG_B64}`
// A 1x1 JPEG with complete SOI and EOI markers. The adapter checks structure,
// not pixels; this fixture exists to exercise image/jpg normalization.
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAqf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/ARMf/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwE//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9k=", "base64")
const IMAGE_IDS = [
  "seedream-5.5",
  "seedream-5.0",
  "seedream-5.0-pro",
  "seedream-5.0-flash",
  "nano-banana-2",
  "nano-banana-2-lite",
  "gpt-image-2",
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
]

const request = (body, headers = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
})
const reply = (body, status = 200, headers = {}) => new Response(
  typeof body === "string" ? body : JSON.stringify(body),
  { status, headers: { "content-type": "application/json", ...headers } },
)

// fakeImageApi is one offline recorder for every media route and the two
// credential-free hops. It follows redirects for transport calls, and keeps
// "manual" manual so a stale credential on an asset GET is visible.
function fakeImageApi(handler) {
  const sent = []
  const fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers)
    let body = init.body
    if (typeof body === "string" && (headers.get("content-type") ?? "").includes("json")) {
      try { body = JSON.parse(body) } catch {}
    }
    for (let url = String(input), hop = 0; ; hop++) {
      const call = {
        url,
        method: init.method ?? "GET",
        headers,
        body,
        rawBody: hop === 0 ? init.body : undefined,
        redirect: init.redirect,
        signal: init.signal,
      }
      sent.push(call)
      const res = await handler(call, sent.length - 1)
      const location = init.redirect === "manual" || hop >= 5 ? null : res.headers.get("location")
      if (!location || res.status < 300 || res.status > 399) return res
      url = new URL(location, url).href
    }
  }
  return { sent, fetch }
}

const image = (name = "ref.png", bytes = PNG, mime = "image/png") => new Blob([bytes], { type: mime })

function successHandler({ assets = ["out.png"], quality = "succeeded", taskDelay = 0, assetBody = PNG } = {}) {
  return (call) => {
    if (call.url.endsWith("/uploads")) {
      const n = call.url.length + call.rawBody.length
      return reply({ asset_id: `asset_${n}`, upload_url: `https://upload.example/${n}` }, 201)
    }
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "task_1" }, 202)
    if (call.url.includes("/images/tasks/")) {
      if (taskDelay-- > 0) return reply({ status: "running" }, 200)
      return reply({
        status: quality,
        created_at: 1765000000,
        assets: assets.map((name) => ({ url: `https://cdn.example/${name}?sig=never-print-this` })),
        ...(quality === "failed" ? { error: { message: "moderation refused https://cdn.example/a.png?sig=secret" } } : {}),
      }, 200)
    }
    if (call.url.startsWith("https://cdn.example/")) {
      return new Response(assetBody, { status: 200, headers: { "content-type": "image/png", "content-length": String(assetBody.length) } })
    }
    return reply({ error: { message: `unexpected ${call.method} ${call.url}` } }, 500)
  }
}

const edit = (fetch, body, options = {}) => handleImageFetch(
  `${pluginImages}/edits`,
  request(body),
  { key: "sk-test", fetch, idempotencyKey: "fixed-key", retryDelay: 0, pollDelays: [0, 0], ...options },
)
const generate = (fetch, body, options = {}) => handleImageFetch(
  `${pluginImages}/generations`,
  request(body),
  { key: "sk-test", fetch, ...options },
)
const submitCall = (api) => api.sent.find((call) => call.url.endsWith("/images/edits"))
const editBody = (body = {}) => ({ model: "gpt-image-2", prompt: "edit it", image: DATA_PNG, ...body })

test("the nine image models are image-only, with catalog caps and edit profiles", () => {
  expect(Object.keys(IMAGE_MODELS)).toEqual(IMAGE_IDS)
  expect(IMAGE_MODELS["seedream-5.5"].capabilities.max_input_images).toBe(1)
  expect(IMAGE_MODELS["nano-banana-2"].capabilities.max_input_images).toBe(5)
  expect(IMAGE_MODELS["gpt-image-2"].capabilities.max_input_images).toBe(5)
  expect(IMAGE_MODELS["gpt-image-2.6-flare"].capabilities.max_input_images).toBe(16)
  expect(IMAGE_MODELS["seedream-5.0-flash"].capabilities.max_input_images).toBe(10)
  expect(IMAGE_MODELS["gpt-image-2"].capabilities.profiles.edits.default).toEqual({ aspect_ratio: "16:9", resolution: "2K" })

  const config = imageConfigModels()
  expect(Object.keys(config)).toEqual(IMAGE_IDS)
  for (const [id, model] of Object.entries(config)) {
    expect(model).toMatchObject({
      id,
      tool_call: false,
      reasoning: false,
      modalities: { input: ["text", "image"], output: ["image"] },
      limit: { context: 0, output: 0 },
      max_input_images: IMAGE_MODELS[id].capabilities.max_input_images,
    })
    expect(model.capabilities.output).toEqual({ text: false, image: true, audio: false, video: false, pdf: false })
    expect(model.supported_endpoint_types).toEqual(["image-generation", "image-edit"])
  }
})

test("imagePath intercepts only the two OpenAI image routes", () => {
  expect(imagePath(`${pluginImages}/generations`)).toEqual({ kind: "generations" })
  expect(imagePath(`${pluginImages}/edits`)).toEqual({ kind: "edits" })
  expect(imagePath("https://amr-link.open-design.ai/v1/images/generations")).toEqual({ kind: "generations" })
  expect(imagePath("https://amr-link.open-design.ai/v1/images/edits")).toEqual({ kind: "edits" })
  expect(imagePath("https://amr-link.open-design.ai/v1/images/generations-extra")).toBeNull()
  expect(imagePath("https://amr-link.open-design.ai/v1/videos")).toBeNull()
  expect(imagePath("https://amr-link.open-design.ai/v1/chat/completions")).toBeNull()
})

test("the media catalog lists only editable image rows and keeps the named caps hard", () => {
  const rows = imageModels({ models: [
    { model: "seedream-5.5", kind: "image", display_name: "Seedream Five", capabilities: { edits: true, max_input_images: 99, sizes: { values: ["1K", "2K"], default: "1K" } } },
    { model: "new-edit", kind: "image", display_name: "New Edit", capabilities: { edits: true, max_input_images: 3 } },
    { model: "no-edit", kind: "image", capabilities: { max_input_images: 5 } },
    { model: "zero-edit", kind: "image", capabilities: { edits: true, max_input_images: 0 } },
    { model: "magi-2", kind: "video", capabilities: { max_input_images: 5 } },
    { model: "chat-x", kind: "text", capabilities: {} },
  ] })
  expect(Object.keys(rows)).toEqual(["seedream-5.5", "new-edit"])
  expect(rows["seedream-5.5"]).toMatchObject({
    name: "Seedream Five",
    max_input_images: 1,
    capabilities: {
      input: { text: true, image: true, audio: false, video: false, pdf: false },
      output: { text: false, image: true, audio: false, video: false, pdf: false },
      toolcall: false,
      reasoning: false,
      max_input_images: 1,
    },
    modalities: { input: ["text", "image"], output: ["image"] },
    supported_endpoint_types: ["image-generation", "image-edit"],
  })
  expect(rows["new-edit"].max_input_images).toBe(3)
  expect(rows["zero-edit"]).toBeUndefined()
})

test("generations rejects every image-bearing shape before any upstream call", async () => {
  const cases = [
    { image: DATA_PNG },
    { images: [DATA_PNG] },
    { image_url: DATA_PNG },
    { input_image: DATA_PNG },
    { input_reference: DATA_PNG },
    { reference_images: [DATA_PNG] },
    { mask: DATA_PNG },
    { markup: DATA_PNG },
  ]
  for (const extra of cases) {
    const api = fakeImageApi(() => reply({ data: [] }))
    const res = await generate(api.fetch, { model: "seedream-5.5", prompt: "draw", ...extra })
    expect(res.status).toBe(400)
    const payload = await res.json()
    expect(payload).toMatchObject({ error: { type: "invalid_request_error" } })
    expect(JSON.stringify(payload)).toMatch(/\/v1\/images\/edits/)
    expect(api.sent).toHaveLength(0)
  }

  const form = new FormData()
  form.set("model", "seedream-5.5")
  form.set("prompt", "draw")
  form.set("image", image())
  const api = fakeImageApi(() => reply({ data: [] }))
  const res = await handleImageFetch(`${pluginImages}/generations`, { method: "POST", body: form }, { key: "k", fetch: api.fetch })
  expect(res.status).toBe(400)
  expect(api.sent).toHaveLength(0)

  expect((await handleImageFetch(`${pluginImages}/generations`, { method: "GET" }, { key: "k", fetch: api.fetch })).status).toBe(405)
  expect((await generate(api.fetch, { model: "", prompt: "draw" })).status).toBe(400)
  expect((await generate(api.fetch, { model: "seedream-5.5", prompt: " " })).status).toBe(400)
  expect(api.sent).toHaveLength(0)
})

test("text-only generations pass through unchanged with the runtime bearer", async () => {
  const upstreamBody = '{"created":7,"data":[{"url":"https://cdn.example/a.png"}]}'
  const api = fakeImageApi(() => new Response(upstreamBody, { status: 200, headers: { "content-type": "application/json" } }))
  const body = {
    model: "seedream-5.0-flash",
    prompt: "a cup",
    size: "1024x1024",
    quality: "high",
    n: 1,
    output_format: "png",
    background: "opaque",
    ratio: "16:9",
    aspect_ratio: "16:9",
    response_format: "url",
    user: "keep-me",
  }
  const text = JSON.stringify(body)
  const res = await handleImageFetch(`${pluginImages}/generations`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer client-key" },
    body: text,
  }, { key: "sk-runtime", fetch: api.fetch })
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(upstreamBody)
  expect(api.sent).toHaveLength(1)
  expect(api.sent[0].url).toBe("https://amr-link.open-design.ai/v1/images/generations")
  expect(JSON.parse(api.sent[0].rawBody)).toEqual(body)
  for (const key of ["ratio", "aspect_ratio", "response_format", "user"]) expect(JSON.parse(api.sent[0].rawBody)).toHaveProperty(key)
  expect(api.sent[0].headers.get("authorization")).toBe("Bearer sk-runtime")
})

test("a JSON data URL edit uploads, commits, submits and polls", async () => {
  const api = fakeImageApi(successHandler())
  const res = await edit(api.fetch, editBody({ model: "nano-banana-2", size: "16:9", quality: "standard", user: "drop-me" }))
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ created: 1765000000, data: [{ url: "https://cdn.example/out.png?sig=never-print-this" }] })

  const upload = api.sent.find((call) => call.url.endsWith("/uploads"))
  expect(upload.body).toEqual({ mime_type: "image/png", size_bytes: PNG.length })
  const put = api.sent.find((call) => call.url.startsWith("https://upload.example/"))
  expect(put.headers.get("authorization")).toBeNull()
  expect(put.headers.get("content-type")).toBe("image/png")
  const commit = api.sent.find((call) => call.url.endsWith("/commit"))
  expect(commit.headers.get("authorization")).toBe("Bearer sk-test")
  expect(commit.body).toEqual({})
  const submit = submitCall(api)
  expect(submit.body).toMatchObject({ model: "nano-banana-2", prompt: "edit it", output: { aspect_ratio: "16:9", resolution: "2K" } })
  expect(submit.body.images).toHaveLength(1)
  expect(Object.keys(submit.body).sort()).toEqual(["images", "model", "output", "prompt"])
  expect(submit.headers.get("idempotency-key")).toBe("fixed-key")
  const poll = api.sent.find((call) => call.url.includes("/images/tasks/"))
  expect(poll.headers.get("authorization")).toBe("Bearer sk-test")
})

test("a same-origin presigned upload URL never receives the runtime bearer", async () => {
  const api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://amr-link.open-design.ai/uploads/presigned?sig=opaque" }, 201)
    if (call.url.startsWith("https://amr-link.open-design.ai/uploads/presigned")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "task_1" }, 202)
    return reply({ status: "succeeded", assets: [{ url: "https://cdn.example/out.png" }] })
  })
  const res = await edit(api.fetch, editBody())
  expect(res.status).toBe(200)
  const put = api.sent.find((call) => call.method === "PUT")
  expect(put.url).toBe("https://amr-link.open-design.ai/uploads/presigned?sig=opaque")
  expect(put.headers.get("authorization")).toBeNull()
})

test("multipart edits collect image and image[] and validate before upload", async () => {
  const form = new FormData()
  form.set("model", "gpt-image-2")
  form.set("prompt", "combine")
  form.set("n", "1")
  form.set("size", "1024x1024")
  form.set("image", image("one.png"))
  form.append("image[]", image("two.png"))
  const encoded = new Response(form)
  await encoded.arrayBuffer()
  const boundary = "----magpie-image-test-boundary"
  const raw = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\ngpt-image-2\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\ncombine\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="n"\r\n\r\n1\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="size"\r\n\r\n1024x1024\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="one.png"\r\nContent-Type: image/png\r\n\r\n`), PNG, Buffer.from("\r\n"),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="two.png"\r\nContent-Type: image/png\r\n\r\n`), PNG, Buffer.from("\r\n"),
    Buffer.from(`--${boundary}--\r\n`),
  ])
  const api = fakeImageApi(successHandler({ assets: ["one.png", "two.png"] }))
  const res = await handleImageFetch(`${pluginImages}/edits`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: raw,
  }, { key: "sk-test", fetch: api.fetch, idempotencyKey: "multi-key", retryDelay: 0, pollDelays: [0] })
  expect(res.status).toBe(200)
  expect((await res.json()).data).toEqual([
    { url: "https://cdn.example/one.png?sig=never-print-this" },
    { url: "https://cdn.example/two.png?sig=never-print-this" },
  ])
  expect(api.sent.filter((call) => call.url.endsWith("/uploads"))).toHaveLength(2)
  const submit = submitCall(api)
  expect(submit.body.images).toHaveLength(2)
  expect(submit.body.output).toEqual({ aspect_ratio: "1:1", resolution: "1K" })
  expect(submit.body).not.toHaveProperty("size")
  expect(Object.keys(submit.body).sort()).toEqual(["images", "model", "output", "prompt"])

  const direct = new FormData()
  direct.set("model", "gpt-image-2")
  direct.set("prompt", "direct form")
  direct.set("image", image())
  const directApi = fakeImageApi(successHandler())
  expect((await handleImageFetch(`${pluginImages}/edits`, { method: "POST", body: direct }, { key: "k", fetch: directApi.fetch, idempotencyKey: "k", retryDelay: 0, pollDelays: [0] })).status).toBe(200)
})

test("the three named limits are enforced before upload", async () => {
  const cases = [
    ["seedream-5.5", 1, 2],
    ["nano-banana-2", 5, 6],
    ["gpt-image-2", 5, 6],
  ]
  for (const [model, allowed, tooMany] of cases) {
    const ok = fakeImageApi(successHandler())
    const res = await edit(ok.fetch, { model, prompt: "reference edit", images: Array(allowed).fill(DATA_PNG) })
    expect(res.status).toBe(200)

    const refused = fakeImageApi(successHandler())
    const bad = await edit(refused.fetch, { model, prompt: "reference edit", images: Array(tooMany).fill(DATA_PNG) })
    expect(bad.status).toBe(400)
    expect(refused.sent).toHaveLength(0)
  }
})

test("unknown, non-edit, uncapped and multi-output requests fail before upload", async () => {
  const api = fakeImageApi(successHandler())
  for (const body of [
    editBody({ model: "unknown-image" }),
    editBody({ n: 2 }),
    editBody({ n: "2" }),
    editBody({ n: 1.5 }),
    editBody({ image: undefined }),
  ]) {
    const res = await edit(api.fetch, body)
    expect(res.status).toBe(400)
  }
  expect(api.sent).toHaveLength(0)

  learnImageCatalog("sk-test", { models: [
    { model: "account-image", kind: "image", capabilities: { edits: true, max_input_images: 2 } },
    { model: "no-edit-account", kind: "image", capabilities: { edits: false, max_input_images: 5 } },
    { model: "uncapped-account", kind: "image", capabilities: { edits: true } },
  ] })
  const two = fakeImageApi(successHandler())
  expect((await edit(two.fetch, { model: "account-image", prompt: "x", images: [DATA_PNG, DATA_PNG] })).status).toBe(200)
  const three = fakeImageApi(successHandler())
  expect((await edit(three.fetch, { model: "account-image", prompt: "x", images: [DATA_PNG, DATA_PNG, DATA_PNG] })).status).toBe(400)
  expect(three.sent).toHaveLength(0)
  for (const model of ["no-edit-account", "uncapped-account"]) {
    const refused = fakeImageApi(successHandler())
    expect((await edit(refused.fetch, { model, prompt: "x", image: DATA_PNG })).status).toBe(400)
    expect(refused.sent).toHaveLength(0)
  }
})

test("masks, markup, URLs, paths, malformed data URLs and MIME mismatches are refused locally", async () => {
  const cases = [
    { mask: DATA_PNG },
    { markup: DATA_PNG },
    { image: "https://example.test/ref.png" },
    { image: "http://example.test/ref.png" },
    { image: "file:///tmp/ref.png" },
    { image: "../ref.png" },
    { image: "data:image/png;base64,hello" },
    { image: "data:image/png;base64,AAAA" },
    { image: "data:image/png;base64," },
    { image: `data:image/jpeg;base64,${PNG_B64}` },
    { image: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" },
    { image: `data:image/png;base64,${PNG_B64.slice(0, -1)}` },
    { image: `data:image/png;base64,${PNG_B64}!!` },
  ]
  for (const extra of cases) {
    const api = fakeImageApi(successHandler())
    const res = await edit(api.fetch, editBody(extra))
    expect(res.status).toBe(400)
    expect(api.sent).toHaveLength(0)
  }

  const form = new FormData()
  form.set("model", "gpt-image-2")
  form.set("prompt", "mask")
  form.set("image", image())
  form.set("mask", image("mask.png"))
  const api = fakeImageApi(successHandler())
  expect((await handleImageFetch(`${pluginImages}/edits`, { method: "POST", body: form }, { key: "k", fetch: api.fetch })).status).toBe(400)
  expect(api.sent).toHaveLength(0)
})

test("magic bytes decide generic parts, image/jpg normalizes, and corrupt images do not upload", async () => {
  const form = new FormData()
  form.set("model", "gpt-image-2")
  form.set("prompt", "generic part")
  form.set("image", image("ref.bin", PNG, "application/octet-stream"))
  form.set("image[]", image("ref.jpg", JPEG, "image/jpg"))
  const api = fakeImageApi(successHandler({ assets: ["a", "b"] }))
  expect((await handleImageFetch(`${pluginImages}/edits`, { method: "POST", body: form }, { key: "k", fetch: api.fetch, idempotencyKey: "k", retryDelay: 0, pollDelays: [0] })).status).toBe(200)
  expect(api.sent.filter((call) => call.url.endsWith("/uploads")).map((call) => call.body.mime_type)).toEqual(["image/png", "image/jpeg"])

  const corrupt = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4)])
  const refused = fakeImageApi(successHandler())
  const res = await edit(refused.fetch, editBody({ image: `data:image/png;base64,${corrupt.toString("base64")}` }))
  expect(res.status).toBe(400)
  expect(refused.sent).toHaveLength(0)
})

test("body and image byte caps reject declared and streamed oversize", async () => {
  const declared = fakeImageApi(successHandler())
  const res = await handleImageFetch(`${pluginImages}/edits`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": "1000" },
    body: JSON.stringify(editBody()),
  }, { key: "k", fetch: declared.fetch, limits: { maxBodyBytes: 10 } })
  expect(res.status).toBe(413)
  expect(declared.sent).toHaveLength(0)

  const streamed = fakeImageApi(successHandler())
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("1234567890"))
      controller.enqueue(new TextEncoder().encode("abcdefghij"))
      controller.close()
    },
  })
  const over = await handleImageFetch(`${pluginImages}/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
  }, { key: "k", fetch: streamed.fetch, limits: { maxBodyBytes: 15 } })
  expect(over.status).toBe(413)
  expect(streamed.sent).toHaveLength(0)

  const perImage = fakeImageApi(successHandler())
  const small = await edit(perImage.fetch, editBody({ image: `data:image/png;base64,${PNG_B64}` }), { limits: { maxImageBytes: PNG.length - 1 } })
  expect(small.status).toBe(400)
  expect(perImage.sent).toHaveLength(0)
})

test("size, ratio and quality resolve against the edit profile, never generations", async () => {
  const submitted = async (extra) => {
    const api = fakeImageApi(successHandler())
    const res = await edit(api.fetch, editBody(extra))
    return { res, api, body: submitCall(api)?.body }
  }

  let got = await submitted({ size: "1024x1024" })
  expect(got.res.status).toBe(200)
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "1K" })
  expect(got.body).not.toHaveProperty("size")
  got = await submitted({ size: "1536x864" })
  expect(got.body.output).toEqual({ aspect_ratio: "16:9", resolution: "2K" })
  got = await submitted({ size: "2048x2048" })
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "2K" })
  got = await submitted({ size: "16:9" })
  expect(got.body.output).toEqual({ aspect_ratio: "16:9", resolution: "2K" })
  got = await submitted({ ratio: "9:16" })
  expect(got.body.output).toEqual({ aspect_ratio: "9:16", resolution: "2K" })
  got = await submitted({ resolution: "1K" })
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "1K" })
  got = await submitted({ size: "1K" })
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "1K" })
  got = await submitted({ size: "2K" })
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "2K" })
  got = await submitted({ quality: "high", user: "drop-me" })
  expect(got.body).toMatchObject({ quality: "high" })
  expect(got.body.user).toBeUndefined()
  got = await submitted({ size: "auto", quality: "auto" })
  expect(got.body).not.toHaveProperty("size")
  expect(got.body).not.toHaveProperty("quality")
  got = await submitted({ size: "1K", ratio: "1:1", aspect_ratio: "1:1" })
  expect(got.res.status).toBe(400)

  for (const extra of [
    { size: "1K", ratio: "16:9" },
    { size: "1:1", ratio: "16:9" },
    { ratio: "16:9", aspect_ratio: "9:16" },
    { size: "huge" },
    { size: "2560x1440" },
    { size: "1536x1024" },
    { quality: "ultra" },
    { output_format: "jpeg" },
  ]) {
    const api = fakeImageApi(successHandler())
    expect((await edit(api.fetch, editBody(extra))).status).toBe(400)
    expect(api.sent).toHaveLength(0)
  }

  const seedream = fakeImageApi(successHandler())
  expect((await edit(seedream.fetch, editBody({ model: "seedream-5.5", size: "2K", quality: "standard" }))).status).toBe(200)
  expect(submitCall(seedream).body).toMatchObject({ output: { aspect_ratio: "1:1", resolution: "2K" } })
  expect(submitCall(seedream).body).not.toHaveProperty("size")
  expect(submitCall(seedream).body).not.toHaveProperty("quality")

  for (const extra of [{ size: "16:9" }, { quality: "low" }]) {
    const api = fakeImageApi(successHandler())
    expect((await edit(api.fetch, editBody({ model: "seedream-5.5", ...extra }))).status).toBe(400)
    expect(api.sent).toHaveLength(0)
  }

  for (const size of ["1K", "1.5K", "2K"]) {
    const noProfiles = fakeImageApi(successHandler())
    expect((await edit(noProfiles.fetch, editBody({ model: "seedream-5.0-flash", size }))).status).toBe(200)
    expect(submitCall(noProfiles).body).toMatchObject({ size })
    expect(submitCall(noProfiles).body).not.toHaveProperty("output")
  }
  for (const extra of [{ size: "16:9" }, { size: "1024x1024" }, { ratio: "16:9" }, { resolution: "4K" }]) {
    const noProfiles = fakeImageApi(successHandler())
    expect((await edit(noProfiles.fetch, editBody({ model: "seedream-5.0-flash", ...extra }))).status).toBe(400)
    expect(noProfiles.sent).toHaveLength(0)
  }
})

test("edit geometry is sent as a complete output object, or legacy size for a profile-less model", async () => {
  const submitted = async (extra, model = "gpt-image-2") => {
    const api = fakeImageApi(successHandler())
    const res = await edit(api.fetch, editBody({ model, ...extra }))
    return { status: res.status, body: submitCall(api)?.body, sent: api.sent }
  }

  let got = await submitted({ size: "1024x1024" })
  expect(got.status).toBe(200)
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "1K" })
  expect(got.body).not.toHaveProperty("size")

  got = await submitted({ size: "16:9" })
  expect(got.status).toBe(200)
  expect(got.body.output).toEqual({ aspect_ratio: "16:9", resolution: "2K" })
  expect(got.body).not.toHaveProperty("size")

  got = await submitted({ size: "2K" })
  expect(got.status).toBe(200)
  expect(got.body.output).toEqual({ aspect_ratio: "1:1", resolution: "2K" })
  expect(got.body).not.toHaveProperty("size")

  got = await submitted({})
  expect(got.status).toBe(200)
  expect(got.body).not.toHaveProperty("output")
  expect(got.body).not.toHaveProperty("size")

  got = await submitted({ size: "2K" }, "seedream-5.0-flash")
  expect(got.status).toBe(200)
  expect(got.body.size).toBe("2K")
  expect(got.body).not.toHaveProperty("output")

  got = await submitted({ size: "3:2" })
  expect(got.status).toBe(400)
  expect(got.sent).toHaveLength(0)

  learnImageCatalog("sk-test", { models: [
    { model: "gpt-image-2.6-flare", kind: "image", capabilities: { edits: true, max_input_images: 16, sizes: { values: ["1K", "2K"], default: "1K" } } },
  ] })
  got = await submitted({ size: "2K" }, "gpt-image-2.6-flare")
  expect(got.status).toBe(200)
  expect(got.body.size).toBe("2K")
  expect(got.body).not.toHaveProperty("output")
})

test("the option classification can refuse a key before upload", () => {
  expect(OPTION_SUPPORT).toEqual({ size: "recognized", quality: "recognized" })
  const spec = IMAGE_MODELS["gpt-image-2"]
  const support = { size: "recognized", quality: "not_recognized" }
  expect(() => I.optionsOf({ quality: "high" }, spec, support)).toThrow(/quality/)
  expect(I.optionsOf({ size: "16:9" }, spec, support)).toEqual({ output: { aspect_ratio: "16:9", resolution: "2K" } })
  expect(I.optionsOf({ resolution: "2K" }, spec, support)).toEqual({ output: { aspect_ratio: "1:1", resolution: "2K" } })
})

test("upload, commit, submit and poll errors map without leaking a key or signed URL", async () => {
  let api = fakeImageApi(() => reply({ error: { message: "bad key sk-amr-secret" } }, 401))
  let res = await edit(api.fetch, editBody())
  expect(res.status).toBe(401)
  expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  expect((await res.text()).includes("sk-amr-secret")).toBe(false)
  expect(api.sent).toHaveLength(1)

  api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({ issues: [{ path: ["asset"], message: "not committed" }] }, 422)
    return reply({}, 500)
  })
  res = await edit(api.fetch, editBody())
  expect(res.status).toBe(422)
  expect(await res.text()).toMatch(/asset: not committed/)
  expect(api.sent).toHaveLength(3)

  api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    return reply({ issues: [{ path: ["model"], message: "unknown model" }] }, 400)
  })
  res = await edit(api.fetch, editBody())
  expect(res.status).toBe(400)
  expect(await res.text()).toMatch(/model: unknown model/)
  expect(api.sent).toHaveLength(4)

  api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    return reply({ error: { message: "server broke at https://cdn.example/x.png?sig=secret" } }, 500)
  })
  res = await edit(api.fetch, editBody())
  expect(res.status).toBe(502)
  const failed = await res.text()
  expect(failed).toContain("HTTP 500")
  expect(failed).not.toMatch(/sig=secret/)
  expect(api.sent).toHaveLength(4)

  api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "failed_task" }, 202)
    return reply({ status: "failed", error: { message: "moderation refused https://cdn.example/x.png?sig=secret" } }, 200)
  })
  res = await edit(api.fetch, editBody())
  expect(res.status).toBe(502)
  expect(await res.text()).not.toMatch(/sig=secret/)

  api = fakeImageApi(successHandler({ assets: [] }))
  expect((await edit(api.fetch, editBody())).status).toBe(502)
})

test("submit retries reuse the identical key and body, and no upload hop retries", async () => {
  let submits = 0
  const api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) {
      submits++
      if (submits === 1) return reply({ error: "gateway" }, 502)
      if (submits === 2) throw new TypeError("fetch failed")
      return reply({ task_id: "task_retry" }, 202)
    }
    return reply({ status: "succeeded", assets: [{ url: "https://cdn.example/out.png" }] })
  })
  const res = await edit(api.fetch, editBody(), { retryDelay: 0 })
  expect(res.status).toBe(200)
  const submitsSeen = api.sent.filter((call) => call.url.endsWith("/images/edits"))
  expect(submitsSeen).toHaveLength(3)
  expect(new Set(submitsSeen.map((call) => call.headers.get("idempotency-key")))).toEqual(new Set(["fixed-key"]))
  expect(new Set(submitsSeen.map((call) => JSON.stringify(call.body))).size).toBe(1)

  let attempts = 0
  const bounded = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    attempts++
    return reply({ error: "gateway" }, 504)
  })
  expect((await edit(bounded.fetch, editBody(), { retryDelay: 0 })).status).toBe(504)
  expect(attempts).toBe(3)

  let commits = 0
  const noRetry = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({}, 502)
    if (call.url.endsWith("/commit")) { commits++; return reply({}, 502) }
    return reply({}, 500)
  })
  expect((await edit(noRetry.fetch, editBody(), { retryDelay: 0 })).status).toBe(502)
  expect(commits).toBe(0)

  let polls = 0
  let clock = 0
  const afterTask = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) { submits++; return reply({ task_id: "one_task" }, 202) }
    polls++
    return reply({ status: "running" }, 200)
  })
  expect((await edit(afterTask.fetch, editBody(), { budgetMs: 30, pollDelays: [0, 20, 20], sleep: async (ms) => { clock += ms } , now: () => clock })).status).toBe(504)
  expect(afterTask.sent.filter((call) => call.url.endsWith("/images/edits"))).toHaveLength(1)
  expect(polls).toBe(3)
})

test("the local deadline returns 504 with the task id and sanitizes the sentence", async () => {
  let clock = 0
  const api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "task_waiting" }, 202)
    return reply({ status: "running" }, 200)
  })
  const res = await edit(api.fetch, editBody(), {
    budgetMs: 50,
    pollDelays: [0, 30, 40],
    now: () => clock,
    sleep: async (ms) => { clock += ms },
  })
  expect(res.status).toBe(504)
  const said = await res.text()
  expect(said).toMatch(/task_waiting/)
  expect(said).not.toMatch(/sig=/)
})

test("an aborted inbound signal stops before parsing or calling upstream", async () => {
  const controller = new AbortController()
  controller.abort(new Error("client went away"))
  const api = fakeImageApi(successHandler())
  await expect(handleImageFetch(`${pluginImages}/edits`, { method: "POST", body: request(editBody()).body, signal: controller.signal }, { key: "k", fetch: api.fetch })).rejects.toThrow(/client went away/)
  expect(api.sent).toHaveLength(0)
})

test("response_format b64_json downloads without auth and fails closed", async () => {
  const api = fakeImageApi(successHandler())
  let res = await edit(api.fetch, editBody({ response_format: "b64_json" }))
  expect(res.status).toBe(200)
  expect((await res.json()).data).toEqual([{ b64_json: PNG_B64 }])
  const asset = api.sent.find((call) => call.url.startsWith("https://cdn.example/"))
  expect(asset.headers.get("authorization")).toBeNull()

  const http = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "t" }, 202)
    return reply({ status: "succeeded", assets: [{ url: "http://cdn.example/a.png" }] })
  })
  res = await edit(http.fetch, editBody({ response_format: "b64_json" }))
  expect(res.status).toBe(502)
  expect((await res.json()).data).toBeUndefined()

  const huge = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "t" }, 202)
    if (call.url.includes("/images/tasks/")) return reply({ status: "succeeded", assets: [{ url: "https://cdn.example/huge.png" }] })
    return new Response(PNG, { status: 200, headers: { "content-type": "image/png", "content-length": "999" } })
  })
  res = await edit(huge.fetch, editBody({ response_format: "b64_json" }), { limits: { maxAssetBytes: 100 } })
  expect(res.status).toBe(502)

  const unknown = fakeImageApi(successHandler())
  expect((await edit(unknown.fetch, editBody({ response_format: "png" }))).status).toBe(400)
  expect(unknown.sent).toHaveLength(0)
})

test("provider.models keeps image rows out of chat and never resurrects a stale image after media 401/403", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const chat = { data: [
    { id: "gpt-6-luna", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: {} },
    { id: "seedream-5.5", architecture: { input_modalities: ["text", "image"], output_modalities: ["image"] }, metadata: {} },
  ] }
  const media = { models: [
    { model: "seedream-5.5", kind: "image", capabilities: { edits: true, max_input_images: 1, sizes: { values: ["1K", "2K"], default: "1K" }, profiles: { edits: { profiles: [{ aspect_ratio: "1:1", resolution: "1K" }], default: { aspect_ratio: "1:1", resolution: "1K" } } } } },
    { model: "no-edit", kind: "image", capabilities: { edits: false, max_input_images: 5 } },
    { model: "magi-2", kind: "video", capabilities: { max_input_images: 5 } },
  ] }
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response(JSON.stringify(media), { status: 200 })
    : new Response(JSON.stringify(chat), { status: 200 })
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  expect(Object.keys(models)).toEqual(["gpt-6-luna", "magi-2", "seedream-5.5"])
  expect(models["seedream-5.5"].capabilities.output).toMatchObject({ text: false, image: true })
  expect(models["seedream-5.5"].max_input_images).toBe(1)
  expect(models["seedream-5.5"].supported_endpoint_types).toContain("image-edit")

  const previous = { models: {
    "chat-x": { id: "chat-x", capabilities: { output: { text: true } } },
    "old-image": { id: "old-image", capabilities: { output: { image: true, text: false } }, modalities: { input: ["text", "image"], output: ["image"] } },
  } }
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })
    : new Response(JSON.stringify(chat), { status: 200 })
  const refused = await hooks.provider.models(previous, { auth: { access: "sk-test" } })
  // a refused media list keeps prior chat rows and drops only image/video
  expect(Object.keys(refused).sort()).toEqual(["chat-x", "gpt-6-luna"])
  expect(refused["old-image"]).toBeUndefined()

  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response("{}", { status: 502 })
    : new Response(JSON.stringify(chat), { status: 200 })
  // a fresh account has no refusal recorded, so its first media failure seeds
  const fallback = await hooks.provider.models({ models: {} }, { auth: { access: "sk-fresh" } })
  for (const id of IMAGE_IDS) expect(fallback[id]).toBeDefined()
  expect(Object.keys(fallback)).toEqual(expect.arrayContaining(["gpt-6-luna", "seedream-5.5", ...IMAGE_IDS]))
  expect(fallback["seedream-5.5"].capabilities.output).toMatchObject({ text: false, image: true })
})

test("the learned image catalog is account-scoped and survives a media hiccup", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const chat = { data: [{ id: "gpt-6-luna", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: {} }] }
  const catalog = (edit) => ({ data: [
    { model: edit, kind: "image", capabilities: { edits: true, max_input_images: 4 } },
  ] })
  const call = async (access, body, status = 200) => {
    globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
      ? new Response(JSON.stringify(body), { status })
      : new Response(JSON.stringify(chat), { status: 200 })
    return hooks.provider.models({ models: {} }, { auth: { access } })
  }

  const first = await call("sk-account-a", catalog("account-a-edit"))
  expect(first["account-a-edit"]).toBeDefined()
  expect(await I.maxReferences("account-a-edit", "sk-account-a")).toBe(4)
  expect(await I.maxReferences("account-a-edit", "sk-account-b")).toBeUndefined()

  // a media hiccup keeps the account's last successful catalog
  const hiccup = await call("sk-account-a", { error: "gateway" }, 502)
  expect(hiccup["account-a-edit"]).toBeDefined()
  expect(await I.maxReferences("account-a-edit", "sk-account-a")).toBe(4)

  const refused = await call("sk-account-a", { error: "forbidden" }, 403)
  expect(refused["account-a-edit"]).toBeUndefined()
  expect(I.maxReferences("account-a-edit", "sk-account-a")).toBeUndefined()
})

test("config seeds the image models as image-only and keeps chat and video behaviour", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const cfg = { provider: {} }
  await hooks.config(cfg)
  const models = cfg.provider.opendesign.models
  for (const id of IMAGE_IDS) {
    expect(models[id]).toMatchObject({ tool_call: false, reasoning: false, modalities: { input: ["text", "image"], output: ["image"] } })
    expect(models[id].capabilities.output.image).toBe(true)
    expect(models[id].also).toBeUndefined()
  }
  expect(models["magi-2"].modalities.output).toEqual(["video"])
  expect(models["gpt-6-luna"].modalities.output).toEqual(["text"])
})

test("signFor dispatches both routes before the generic model fetch", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-runtime" }))
  const api = fakeImageApi(successHandler())
  globalThis.fetch = api.fetch
  const res = await loaded.fetch(`${loaded.baseURL}/images/edits`, request(editBody(), { "idempotency-key": "wire-key" }))
  expect(res.status).toBe(200)
  expect(submitCall(api).headers.get("idempotency-key")).toBe("wire-key")
  expect(api.sent.every((call) => !call.url.endsWith("/v1/images/edits") || call.url.includes("/api/v1/media/images/edits"))).toBe(true)

  const generated = fakeImageApi(() => reply({ data: [] }))
  globalThis.fetch = generated.fetch
  const guard = await loaded.fetch(`${loaded.baseURL}/images/generations`, request({ model: "seedream-5.5", prompt: "x", image: DATA_PNG }))
  expect(guard.status).toBe(400)
  expect(generated.sent).toHaveLength(0)
})

// ---- whole-result correction round -------------------------------------

const t21Catalog = (rows) => ({ models: rows })
const t21MediaRow = (model, capabilities = {}) => ({ model, kind: "image", capabilities })

test("a successful catalog edits:false denies a seeded edit before upload and advertising", async () => {
  learnImageCatalog("sk-test", t21Catalog([
    t21MediaRow("gpt-image-2", { edits: false, max_input_images: 5 }),
  ]))
  const api = fakeImageApi(successHandler())
  const res = await edit(api.fetch, editBody())
  expect(res.status).toBe(400)
  expect(api.sent).toHaveLength(0)

  const hooks = await OpenDesignAuthPlugin({})
  const chat = { data: [] }
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? reply(t21Catalog([t21MediaRow("gpt-image-2", { edits: false, max_input_images: 5 })]))
    : reply(chat)
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  expect(models["gpt-image-2"]).toBeUndefined()
})

test("only edits:true with a positive cap is advertised and admitted", () => {
  const rows = imageModels(t21Catalog([
    t21MediaRow("capped", { edits: true, max_input_images: 4 }),
    t21MediaRow("uncapped", { edits: true }),
    t21MediaRow("zero", { edits: true, max_input_images: 0 }),
    t21MediaRow("negative", { edits: true, max_input_images: -2 }),
    t21MediaRow("false-edit", { edits: false, max_input_images: 4 }),
    t21MediaRow("float", { edits: true, max_input_images: 4.5 }),
  ]))
  expect(Object.keys(rows)).toEqual(["capped"])
  expect(rows.capped.supported_endpoint_types).toEqual(["image-generation", "image-edit"])
  expect(rows.capped.max_input_images).toBe(4)
})

test("a successful catalog absence does not resurrect a seed row", async () => {
  learnImageCatalog("sk-test", t21Catalog([]))
  const api = fakeImageApi(successHandler())
  const res = await edit(api.fetch, editBody({ model: "gpt-image-2" }))
  expect(res.status).toBe(400)
  expect(api.sent).toHaveLength(0)

  const hooks = await OpenDesignAuthPlugin({})
  const call = async (status) => {
    globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
      ? new Response(status === 200 ? JSON.stringify(t21Catalog([])) : "{}", { status })
      : reply({ data: [] })
    return hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  }
  let models = await call(200)
  for (const id of IMAGE_IDS) expect(models[id]).toBeUndefined()
  // the successful empty account list stays authoritative through a later
  // media failure: seed rows must not reappear
  models = await call(502)
  for (const id of IMAGE_IDS) expect(models[id]).toBeUndefined()
})

test("a dynamic edit row without a cap is neither advertised nor admitted", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? reply(t21Catalog([t21MediaRow("dynamic-uncapped", { edits: true })]))
    : reply({ data: [] })
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  expect(models["dynamic-uncapped"]).toBeUndefined()
  const api = fakeImageApi(successHandler())
  expect((await edit(api.fetch, editBody({ model: "dynamic-uncapped" }))).status).toBe(400)
  expect(api.sent).toHaveLength(0)
})

test("a dynamic edit row with cap 4 advertises and admits four but refuses five", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? reply(t21Catalog([t21MediaRow("dynamic-four", { edits: true, max_input_images: 4 })]))
    : reply({ data: [] })
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  expect(models["dynamic-four"].max_input_images).toBe(4)
  expect(models["dynamic-four"].supported_endpoint_types).toContain("image-edit")
  expect(await I.maxReferences("dynamic-four", "sk-test")).toBe(4)

  const four = fakeImageApi(successHandler({ assets: ["a", "b", "c", "d"] }))
  expect((await edit(four.fetch, { model: "dynamic-four", prompt: "x", image: undefined, images: Array(4).fill(DATA_PNG) })).status).toBe(200)
  const five = fakeImageApi(successHandler())
  expect((await edit(five.fetch, { model: "dynamic-four", prompt: "x", image: undefined, images: Array(5).fill(DATA_PNG) })).status).toBe(400)
  expect(five.sent).toHaveLength(0)
})

test("a media 502 advertises only seeds, never dynamic /v1/models image rows", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response("{}", { status: 502 })
    : reply({ data: [
      { id: "dynamic-chat-image", architecture: { input_modalities: ["text"], output_modalities: ["image"] } },
      { id: "chat-ok", architecture: { input_modalities: ["text"], output_modalities: ["text"] } },
    ] })
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  expect(models["dynamic-chat-image"]).toBeUndefined()
  expect(models["chat-ok"]).toBeDefined()
  for (const id of IMAGE_IDS) expect(models[id]).toBeDefined()
  const dynamic = fakeImageApi(successHandler())
  expect((await edit(dynamic.fetch, editBody({ model: "dynamic-chat-image" }))).status).toBe(400)
  expect(dynamic.sent).toHaveLength(0)
})

test("named 1/5/5 caps stay hard even when a successful catalog says 99", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const rows = [
    t21MediaRow("seedream-5.5", { edits: true, max_input_images: 99 }),
    t21MediaRow("nano-banana-2", { edits: true, max_input_images: 99 }),
    t21MediaRow("gpt-image-2", { edits: true, max_input_images: 99 }),
  ]
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? reply(t21Catalog(rows))
    : reply({ data: [] })
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test" } })
  expect(models["seedream-5.5"].max_input_images).toBe(1)
  expect(models["nano-banana-2"].max_input_images).toBe(5)
  expect(models["gpt-image-2"].max_input_images).toBe(5)
  for (const [model, max] of [["seedream-5.5", 1], ["nano-banana-2", 5], ["gpt-image-2", 5]]) {
    const api = fakeImageApi(successHandler())
    expect((await edit(api.fetch, { model, prompt: "x", image: undefined, images: Array(max + 1).fill(DATA_PNG) })).status).toBe(400)
    expect(api.sent).toHaveLength(0)
  }
})

test("a combined tier+ratio or pixel+resolution is refused before upload", async () => {
  for (const body of [
    { size: "2K", ratio: "16:9" },
    { size: "2K", aspect_ratio: "16:9" },
    { size: "1024x1024", resolution: "2K" },
    { size: "1K", resolution: "2K" },
  ]) {
    const api = fakeImageApi(successHandler())
    const res = await edit(api.fetch, editBody(body))
    expect(res.status).toBe(400)
    expect(api.sent).toHaveLength(0)
  }
})

test("standalone geometry still maps, and quality-only 2.6 rows reach upstream", async () => {
  for (const model of ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) {
    const api = fakeImageApi(successHandler())
    const res = await edit(api.fetch, editBody({ model, quality: "high" }))
    expect(res.status).toBe(200)
    expect(submitCall(api).body).toMatchObject({ model, quality: "high" })
  }
  const standalone = fakeImageApi(successHandler())
  expect((await edit(standalone.fetch, editBody({ size: "2K" }))).status).toBe(200)
  expect(submitCall(standalone).body).toMatchObject({ output: { aspect_ratio: "1:1", resolution: "2K" } })
  expect(submitCall(standalone).body).not.toHaveProperty("size")
  const ratio = fakeImageApi(successHandler())
  expect((await edit(ratio.fetch, editBody({ ratio: "16:9" }))).status).toBe(200)
  expect(submitCall(ratio).body).toMatchObject({ output: { aspect_ratio: "16:9", resolution: "2K" } })
  expect(submitCall(ratio).body).not.toHaveProperty("size")
})

test("fresh filtered chat rows win; stale previous chat rows are only a fallback", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const media = t21Catalog([t21MediaRow("seedream-5.5", { edits: true, max_input_images: 1 })])
  const previous = { models: {
    "chat-fallback": { id: "chat-fallback", capabilities: { output: { text: true } } },
  } }

  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? reply(media)
    : reply({ data: [
      { id: "chat-fresh", name: "Fresh", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: {} },
      { id: "seedream-5.5", architecture: { input_modalities: ["text"], output_modalities: ["image"] }, metadata: {} },
    ] })
  let models = await hooks.provider.models(previous, { auth: { access: "sk-test" } })
  expect(models["chat-fresh"]).toBeDefined()
  expect(models["chat-fallback"]).toBeUndefined()

  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? reply(media)
    : reply({ data: [{ id: "seedream-5.5", architecture: { input_modalities: ["text"], output_modalities: ["image"] }, metadata: {} }] })
  models = await hooks.provider.models(previous, { auth: { access: "sk-test" } })
  expect(models["chat-fallback"]).toBeDefined()
})

test("media 403 keeps fresh chat metadata and never restores stale chat", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const previous = { models: {
    "chat-x": { id: "chat-x", name: "Stale name", limit: { context: 1, output: 1 }, capabilities: { output: { text: true } } },
  } }
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response("{}", { status: 403 })
    : reply({ data: [{ id: "chat-x", name: "Fresh name", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: { context_limit: 4096, context_budget: 2048 } }] })
  const models = await hooks.provider.models(previous, { auth: { access: "sk-test" } })
  expect(models["chat-x"].name).toBe("chat-x")
  expect(models["chat-x"].limit).toEqual({ context: 4096, output: 2048 })
})

test("media 403 merges prior and fresh chat rows with fresh precedence", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const previous = { models: {
    "existing-chat": { id: "existing-chat", name: "Existing", limit: { context: 1111, output: 333 }, capabilities: { output: { text: true } } },
    "same-id": { id: "same-id", name: "Old name", limit: { context: 1, output: 1 }, capabilities: { output: { text: true } } },
    "old-image": { id: "old-image", capabilities: { output: { image: true, text: false } }, modalities: { input: ["text", "image"], output: ["image"] } },
    "old-video": { id: "old-video", capabilities: { output: { video: true } }, modalities: { input: ["text"], output: ["video"] } },
  } }
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response("{}", { status: 403 })
    : reply({ data: [
      { id: "same-id", name: "ignored", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: { context_limit: 4096, context_budget: 2048 } },
    ] })
  const models = await hooks.provider.models(previous, { auth: { access: "sk-test" } })
  expect(Object.keys(models).sort()).toEqual(["existing-chat", "same-id"])
  // fresh metadata wins for the id it refreshed
  expect(models["same-id"].limit).toEqual({ context: 4096, output: 2048 })
  // the unrelated prior row is kept, at its prior limit
  expect(models["existing-chat"].limit).toEqual({ context: 1111, output: 333 })
  // the refused media list restores no image or video row
  expect(models["old-image"]).toBeUndefined()
  expect(models["old-video"]).toBeUndefined()
})

// ---- catalog refresh and media refusal --------------------------------

const t26Row = (model, capabilities) => ({ model, kind: "image", capabilities })
const t26Pair = (aspect_ratio, resolution) => ({ aspect_ratio, resolution })
const t26Catalog = { models: [
  t26Row("gpt-image-2", {
    edits: true,
    max_input_images: 5,
    profiles: { edits: {
      profiles: [t26Pair("1:1", "1K"), t26Pair("1:1", "2K"), t26Pair("16:9", "2K")],
      default: t26Pair("16:9", "2K"),
    } },
    quality: { values: ["high", "low", "medium"], default: "low" },
  }),
  t26Row("gpt-image-2.6-flare", {
    edits: true,
    max_input_images: 16,
    profiles: { edits: { profiles: [t26Pair("16:9", "2K")], default: t26Pair("16:9", "2K") } },
    quality: { values: ["high", "low", "medium"], default: "low" },
  }),
  t26Row("gpt-image-2.6-sunburst", {
    edits: true,
    max_input_images: 16,
    profiles: { edits: { profiles: [t26Pair("16:9", "2K")], default: t26Pair("16:9", "2K") } },
    quality: { values: ["high", "low", "medium"], default: "low" },
  }),
] }

test("a catalog refresh keeps normalized edit metadata through the real loader", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-test26-catalog" }))
  const chat = { data: [{ id: "chat-ok", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: {} }] }

  const hostMultipart = () => {
    const form = new FormData()
    form.set("model", "gpt-image-2")
    form.set("prompt", "replace the background")
    form.set("n", "1")
    form.set("size", "16:9")
    form.append("image", image("a.png"))
    form.append("image[]", image("b.png"))
    return form
  }
  const jsonEdit = (body) => ({ model: "gpt-image-2", prompt: "x", image: DATA_PNG, ...body })
  const apiFor = (handler = successHandler()) => fakeImageApi(handler)
  const send = async (api, body, headers = {}) => {
    globalThis.fetch = api.fetch
    const bound = await hooks.auth.loader(async () => ({ access: "sk-test26-catalog" }))
    return bound.fetch(`${loaded.baseURL}/images/edits`, body instanceof FormData ? { method: "POST", body } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
  }
  const run = async () => {
    const out = {}
    const multipart = apiFor()
    const mres = await send(multipart, hostMultipart())
    const multipartBody = submitCall(multipart)?.body
    out.multipart = { status: mres.status, output: multipartBody?.output, size: multipartBody?.size, refs: multipartBody?.images?.length }
    for (const [name, body] of [["ratio", { ratio: "16:9" }], ["aspect", { aspect_ratio: "16:9" }]]) {
      const api = apiFor()
      const res = await send(api, jsonEdit(body))
      out[name] = { status: res.status, output: submitCall(api)?.body?.output }
    }
    for (const model of ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) {
      const api = apiFor()
      const res = await send(api, { model, prompt: "x", image: DATA_PNG, quality: "high" })
      out[model] = { status: res.status, quality: submitCall(api)?.body?.quality, size: submitCall(api)?.body?.size }
    }
    const pixel = apiFor()
    const pres = await send(pixel, jsonEdit({ size: "1024x1024" }))
    out.pixel = { status: pres.status, output: submitCall(pixel)?.body?.output }
    for (const [name, body] of [
      ["tierRatio", { size: "2K", ratio: "16:9" }],
      ["pixelResolution", { size: "1024x1024", resolution: "2K" }],
      ["ratioResolution", { ratio: "16:9", resolution: "2K" }],
    ]) {
      const api = apiFor()
      const res = await send(api, jsonEdit(body))
      out[name] = { status: res.status, calls: api.sent.length }
    }
    return out
  }

  const before = await run()
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models") ? reply(t26Catalog) : reply(chat)
  const advertised = await hooks.provider.models({ models: {} }, { auth: { access: "sk-test26-catalog" } })
  for (const id of ["gpt-image-2", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) expect(advertised[id]).toBeDefined()
  const after = await run()

  // the learned catalog keeps the seed's validated option behavior
  expect(after).toEqual(before)
  expect(before.multipart).toEqual({ status: 200, output: { aspect_ratio: "16:9", resolution: "2K" }, size: undefined, refs: 2 })
  expect(after.multipart).toEqual({ status: 200, output: { aspect_ratio: "16:9", resolution: "2K" }, size: undefined, refs: 2 })
  expect(after.ratio).toEqual({ status: 200, output: { aspect_ratio: "16:9", resolution: "2K" } })
  expect(after.aspect).toEqual({ status: 200, output: { aspect_ratio: "16:9", resolution: "2K" } })
  for (const model of ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) {
    expect(after[model]).toEqual({ status: 200, quality: "high", size: undefined })
  }
  expect(after.pixel).toEqual({ status: 200, output: { aspect_ratio: "1:1", resolution: "1K" } })
  for (const name of ["tierRatio", "pixelResolution", "ratioResolution"]) {
    expect(after[name]).toEqual({ status: 400, calls: 0 })
  }
})

test("a media 401 or 403 is an authoritative denial that survives a 502 and a later catalog reset", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const key = "sk-test26-refuse"
  const chat = { data: [{ id: "chat-ok", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, metadata: {} }] }
  const call = async (respond) => {
    globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models") ? respond() : reply(chat)
    return hooks.provider.models({ models: {} }, { auth: { access: key } })
  }
  const denied = async (label) => {
    for (const id of IMAGE_IDS) expect([label, id, models[id]]).toEqual([label, id, undefined])
  }
  let models = await call(() => reply({ models: [] }))
  expect(models["gpt-image-2"]).toBeUndefined()

  for (const status of [401, 403]) {
    models = await call(() => new Response("{}", { status }))
    await denied(`media ${status}`)
    const api = fakeImageApi(successHandler())
    expect((await edit(api.fetch, editBody({ model: "gpt-image-2" }), { key })).status).toBe(400)
    expect(api.sent).toHaveLength(0)
    // a later transient failure does not reopen the denial
    models = await call(() => new Response("{}", { status: 502 }))
    await denied(`media ${status} then 502`)
    const again = fakeImageApi(successHandler())
    expect((await edit(again.fetch, editBody({ model: "gpt-image-2" }), { key })).status).toBe(400)
    expect(again.sent).toHaveLength(0)
  }

  // the next successful catalog replaces the denial
  models = await call(() => reply({ models: [t26Row("refreshed-edit", { edits: true, max_input_images: 4 })] }))
  expect(models["refreshed-edit"]).toBeDefined()
  const api = fakeImageApi(successHandler())
  expect((await edit(api.fetch, editBody({ model: "refreshed-edit" }), { key })).status).toBe(200)
})

test("direct JSON n accepts omitted, empty, the number 1 and the string \"1\"", async () => {
  for (const body of [{}, { n: "" }, { n: 1 }, { n: "1" }]) {
    const api = fakeImageApi(successHandler())
    expect((await edit(api.fetch, editBody(body))).status).toBe(200)
  }
})

test("multipart n omitted, empty (n=) and \"1\" all edit, and an empty n reaches upstream as n=1", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-n-shapes" }))
  const form = (n) => {
    const body = new FormData()
    body.set("model", "gpt-image-2")
    body.set("prompt", "x")
    if (n !== undefined) body.set("n", n)
    body.append("image", image("a.png"))
    return body
  }
  for (const [label, n] of [["omitted", undefined], ["empty", ""], ["one", "1"]]) {
    const api = fakeImageApi(successHandler())
    globalThis.fetch = api.fetch
    const res = await loaded.fetch(`${loaded.baseURL}/images/edits`, { method: "POST", body: form(n) })
    expect([label, res.status]).toEqual([label, 200])
    // n is not sent upstream: an edit always returns one image
    expect([label, submitCall(api)?.body?.n]).toEqual([label, undefined])
  }
})

test("a post-submit poll failure returns 502 with the task id and never resubmits", async () => {
  for (const [failure, expected] of [
    [422, 502], [503, 502], [500, 502],
  ]) {
    let submits = 0
    let polls = 0
    const api = fakeImageApi((call) => {
      if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
      if (call.url.startsWith("https://upload.example/")) return reply("")
      if (call.url.endsWith("/commit")) return reply({})
      if (call.url.endsWith("/images/edits")) { submits++; return reply({ task_id: "task_poll_fail" }, 202) }
      polls++
      return reply({ error: { message: `poll failed ${failure}` } }, failure)
    })
    const res = await edit(api.fetch, editBody(), { retryDelay: 0 })
    expect(res.status).toBe(expected)
    const message = await res.text()
    expect(message).toContain("task_poll_fail")
    expect(message).toMatch(/submitted and may still finish/i)
    expect(submits).toBe(1)
    expect(polls).toBe(1)
  }
})

test("a post-submit network failure returns 502 with the task id", async () => {
  let submits = 0
  let polls = 0
  const api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) { submits++; return reply({ task_id: "task_network_fail" }, 202) }
    polls++
    throw new TypeError("socket closed after submit")
  })
  const res = await edit(api.fetch, editBody(), { retryDelay: 0 })
  expect(res.status).toBe(502)
  const message = await res.text()
  expect(message).toContain("task_network_fail")
  expect(message).toMatch(/submitted and may still finish/i)
  expect(submits).toBe(1)
  expect(polls).toBe(1)
})

test("pre-submit 422 still passes through without a task id", async () => {
  const api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    return reply({ error: { message: "validation refused" } }, 422)
  })
  const res = await edit(api.fetch, editBody())
  expect(res.status).toBe(422)
  expect(await res.text()).toMatch(/validation refused/)
})

test("the request body cap is applied while streaming a Request and init.body", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-runtime" }))
  const payload = JSON.stringify(editBody()) + " ".repeat(64 * 1024 * 1024)
  const api = fakeImageApi(successHandler())
  globalThis.fetch = api.fetch
  const req = new Request(`${loaded.baseURL}/images/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  })
  const res = await loaded.fetch(req)
  expect(res.status).toBe(413)
  expect(api.sent).toHaveLength(0)

  // a streamed Request is refused while reading: the source would fail after
  // the cap, so a 413 proves the reader stopped instead of buffering it all
  const streamedApi = fakeImageApi(successHandler())
  globalThis.fetch = streamedApi.fetch
  const chunk = new Uint8Array(8 * 1024 * 1024)
  let pulled = 0
  const source = new ReadableStream({
    pull(controller) {
      pulled++
      if (pulled > 9) return controller.error(new Error("source failed past the cap"))
      controller.enqueue(chunk)
    },
  })
  const streamed = await loaded.fetch(new Request(`${loaded.baseURL}/images/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: source,
    duplex: "half",
  }))
  expect(streamed.status).toBe(413)
  expect(pulled).toBe(10)
  expect(streamedApi.sent).toHaveLength(0)

  const initApi = fakeImageApi(successHandler())
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify(editBody())))
      controller.close()
    },
  })
  globalThis.fetch = initApi.fetch
  const bounded = await handleImageFetch(`${pluginImages}/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
  }, { key: "k", fetch: initApi.fetch, limits: { maxBodyBytes: 16 } })
  expect(bounded.status).toBe(413)
  expect(initApi.sent).toHaveLength(0)
})

test("a serialized FormData over the cap is 413 and a bounded one succeeds", async () => {
  const form = new FormData()
  form.set("model", "gpt-image-2")
  form.set("prompt", "x")
  form.set("image", image())
  const over = await handleImageFetch(`${pluginImages}/edits`, { method: "POST", body: form }, { key: "k", fetch: fakeImageApi(successHandler()).fetch, limits: { maxBodyBytes: 32 } })
  expect(over.status).toBe(413)

  const bounded = new FormData()
  bounded.set("model", "gpt-image-2")
  bounded.set("prompt", "x")
  bounded.set("image", image())
  const api = fakeImageApi(successHandler())
  const ok = await handleImageFetch(`${pluginImages}/edits`, { method: "POST", body: bounded }, { key: "k", fetch: api.fetch, idempotencyKey: "k", retryDelay: 0, pollDelays: [0] })
  expect(ok.status).toBe(200)
})

test("mixed reference aliases count together and n only accepts omitted, 1 or \"1\"", async () => {
  const mixed = fakeImageApi(successHandler())
  const over = await edit(mixed.fetch, editBody({ model: "seedream-5.5", image: DATA_PNG, images: [DATA_PNG], reference_images: [DATA_PNG] }))
  expect(over.status).toBe(400)
  expect(mixed.sent).toHaveLength(0)

  for (const n of [true, [], {}, 2, "2", 1.5, null]) {
    const api = fakeImageApi(successHandler())
    expect((await edit(api.fetch, editBody({ n }))).status).toBe(400)
    expect(api.sent).toHaveLength(0)
  }
  const omitted = fakeImageApi(successHandler())
  expect((await edit(omitted.fetch, editBody())).status).toBe(200)
  const one = fakeImageApi(successHandler())
  expect((await edit(one.fetch, editBody({ n: "1" }))).status).toBe(200)
})

test("a redirected authorized call keeps the key on amr-link", async () => {
  const api = fakeImageApi((call) => {
    if (call.url === "https://amr-link.open-design.ai/v1/images/generations") {
      return new Response(null, { status: 302, headers: { location: "https://amr-link.open-design.ai/v1/images/generations?via=1" } })
    }
    return new Response('{"created":7,"data":[{"url":"https://cdn.example/a.png"}]}', { status: 200, headers: { "content-type": "application/json" } })
  })
  const res = await handleImageFetch(`${pluginImages}/generations`, request({ model: "seedream-5.0-flash", prompt: "a cup" }), { key: "sk-test", fetch: api.fetch })
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('{"created":7,"data":[{"url":"https://cdn.example/a.png"}]}')
  expect(api.sent.map((call) => [call.url, call.headers.get("authorization"), call.redirect])).toEqual([
    ["https://amr-link.open-design.ai/v1/images/generations", "Bearer sk-test", "manual"],
    ["https://amr-link.open-design.ai/v1/images/generations?via=1", "Bearer sk-test", "manual"],
  ])
})

test("a redirected authorized call drops the key off amr-link and refuses non-https", async () => {
  const api = fakeImageApi((call) => {
    if (call.url === "https://amr-link.open-design.ai/v1/images/generations") {
      return new Response(null, { status: 302, headers: { location: "https://cdn.example/generations" } })
    }
    return new Response('{"created":7,"data":[{"url":"https://cdn.example/a.png"}]}', { status: 200, headers: { "content-type": "application/json" } })
  })
  const res = await handleImageFetch(`${pluginImages}/generations`, request({ model: "seedream-5.0-flash", prompt: "a cup" }), { key: "sk-test", fetch: api.fetch })
  expect(res.status).toBe(200)
  expect(api.sent.map((call) => [call.url, call.headers.get("authorization"), call.redirect])).toEqual([
    ["https://amr-link.open-design.ai/v1/images/generations", "Bearer sk-test", "manual"],
    ["https://cdn.example/generations", null, "manual"],
  ])

  const insecure = fakeImageApi(() => new Response(null, { status: 302, headers: { location: "http://cdn.example/generations" } }))
  expect((await handleImageFetch(`${pluginImages}/generations`, request({ model: "seedream-5.0-flash", prompt: "a cup" }), { key: "sk-test", fetch: insecure.fetch })).status).toBe(502)
  expect(insecure.sent).toHaveLength(1)
  expect(insecure.sent[0].redirect).toBe("manual")
  expect(insecure.sent[0].headers.get("authorization")).toBe("Bearer sk-test")
})

test("an unprefixed runtime key is scrubbed from upstream errors", async () => {
  const opaque = ["zq8Wm4Lp0Rt7", "Vx2Nc6Hs9Kd3Fb5Gy1"].join("")
  const api = fakeImageApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ error: { message: `bad key ${opaque} ${"x".repeat(400)}` } }, 500)
    return reply({})
  })
  const res = await handleImageFetch(`${pluginImages}/edits`, request(editBody()), { key: opaque, fetch: api.fetch })
  expect(res.status).toBe(502)
  const message = await res.text()
  expect(message).toContain("[secret]")
  expect(message).not.toContain(opaque)
})

test("the edit budget follows magpie's imageTimeout, then the env override, then 270s", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { editBudgetMs } = await import("./image.mjs")
  expect(editBudgetMs({ coreWaitMs: () => 5 * 60_000, env: {} })).toBe(270_000)
  expect(editBudgetMs({ coreWaitMs: () => 10 * 60_000, env: { OPENDESIGN_EDIT_BUDGET_MS: "60000" } })).toBe(570_000)
  expect(editBudgetMs({ coreWaitMs: () => 60_000, env: {} })).toBe(30_000)
  expect(editBudgetMs({ coreWaitMs: () => null, env: { OPENDESIGN_EDIT_BUDGET_MS: "120000" } })).toBe(120_000)
  expect(editBudgetMs({ coreWaitMs: () => null, env: { OPENDESIGN_EDIT_BUDGET_MS: "nope" } })).toBe(270_000)
  expect(editBudgetMs({ coreWaitMs: () => null, env: {} })).toBe(270_000)

  const dir = mkdtempSync(join(tmpdir(), "od-budget-"))
  const saved = process.env.XDG_CONFIG_HOME
  const savedEnv = process.env.OPENDESIGN_EDIT_BUDGET_MS
  try {
    const { mkdirSync } = await import("node:fs")
    mkdirSync(join(dir, "magpie"))
    process.env.XDG_CONFIG_HOME = dir
    delete process.env.OPENDESIGN_EDIT_BUDGET_MS
    // no settings.json: the env override, else 270s
    process.env.OPENDESIGN_EDIT_BUDGET_MS = "90000"
    expect(editBudgetMs()).toBe(90_000)
    delete process.env.OPENDESIGN_EDIT_BUDGET_MS
    expect(editBudgetMs()).toBe(270_000)
    // settings.json without imageTimeout: core's default 5 minutes, less 30s
    writeFileSync(join(dir, "magpie", "settings.json"), JSON.stringify({}))
    expect(editBudgetMs()).toBe(270_000)
    writeFileSync(join(dir, "magpie", "settings.json"), JSON.stringify({ imageTimeout: 8 }))
    expect(editBudgetMs()).toBe(450_000)
    writeFileSync(join(dir, "magpie", "settings.json"), JSON.stringify({ imageTimeout: 500 }))
    expect(editBudgetMs()).toBe(60 * 60_000 - 30_000)
    writeFileSync(join(dir, "magpie", "settings.json"), "{not json")
    process.env.OPENDESIGN_EDIT_BUDGET_MS = "100000"
    expect(editBudgetMs()).toBe(100_000)
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved
    if (savedEnv === undefined) delete process.env.OPENDESIGN_EDIT_BUDGET_MS; else process.env.OPENDESIGN_EDIT_BUDGET_MS = savedEnv
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an edit still running past the resolved budget gets the 504 with its task id, and polls are at most 5s apart", async () => {
  const saved = process.env.XDG_CONFIG_HOME
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = mkdtempSync(join(tmpdir(), "od-budget-"))
  process.env.XDG_CONFIG_HOME = dir // no settings.json
  const savedEnv = process.env.OPENDESIGN_EDIT_BUDGET_MS
  delete process.env.OPENDESIGN_EDIT_BUDGET_MS
  try {
    let clock = 0
    const pollAt = []
    const api = fakeImageApi((call) => {
      if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
      if (call.url.startsWith("https://upload.example/")) return reply("")
      if (call.url.endsWith("/commit")) return reply({})
      if (call.url.endsWith("/images/edits")) return reply({ task_id: "slow_task" }, 202)
      pollAt.push(clock)
      return reply({ status: "running" }, 200)
    })
    const res = await handleImageFetch(`${pluginImages}/edits`, request(editBody()), {
      key: "sk-test", fetch: api.fetch, idempotencyKey: "k", retryDelay: 0,
      pollDelays: [1000, 2000, 60_000],
      now: () => clock,
      sleep: async (ms) => { clock += ms },
    })
    expect(res.status).toBe(504)
    expect(await res.text()).toMatch(/slow_task.*may still finish|may still finish.*slow_task/)
    expect(clock).toBeGreaterThan(240_000)
    expect(clock).toBeLessThanOrEqual(270_000)
    for (let i = 1; i < pollAt.length; i++) expect(pollAt[i] - pollAt[i - 1]).toBeLessThanOrEqual(5_000)
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved
    if (savedEnv === undefined) delete process.env.OPENDESIGN_EDIT_BUDGET_MS; else process.env.OPENDESIGN_EDIT_BUDGET_MS = savedEnv
    rmSync(dir, { recursive: true, force: true })
  }
})

test("reference uploads that use up the budget refuse before POST /images/edits (nothing submitted)", async () => {
  // Reviewer repro: budgetMs 200, and the presigned upload PUT takes 300 ms.
  const api = fakeImageApi(async (call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "a1", upload_url: "https://upload.example/a1" }, 201)
    if (call.url.startsWith("https://upload.example/")) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return reply("")
    }
    if (call.url.endsWith("/commit")) return reply({})
    if (call.url.endsWith("/images/edits")) return reply({ task_id: "never" }, 202)
    return reply({ status: "succeeded", assets: [{ url: "https://cdn.example/out.png" }] })
  })
  const res = await edit(api.fetch, editBody(), { budgetMs: 200 })
  expect(res.status).toBe(504)
  expect(await res.text()).toMatch(/budget ran out while uploading references; nothing was submitted or charged/)
  expect(api.sent.filter((call) => call.url.endsWith("/images/edits"))).toHaveLength(0)
  expect(api.sent.filter((call) => call.url.includes("/images/tasks/"))).toHaveLength(0)
  // the uploads themselves did happen, so the refusal is after them
  expect(api.sent.filter((call) => call.url.startsWith("https://upload.example/"))).toHaveLength(1)
})

test("an object-valued image_url reference is read from its url", async () => {
  const api = fakeImageApi(successHandler())
  const res = await edit(api.fetch, editBody({ image: { image_url: { url: DATA_PNG } } }))
  expect(res.status).toBe(200)
  expect(api.sent.filter((call) => call.url.endsWith("/uploads"))).toHaveLength(1)
  expect(submitCall(api)).toBeDefined()

  const str = fakeImageApi(successHandler())
  expect((await edit(str.fetch, editBody({ image: { image_url: DATA_PNG } }))).status).toBe(200)

  const listed = fakeImageApi(successHandler())
  expect((await edit(listed.fetch, editBody({ image: undefined, images: [{ image_url: { url: DATA_PNG } }] }))).status).toBe(200)
})
