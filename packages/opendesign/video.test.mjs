import { afterEach, expect, mock, test } from "bun:test"
import { OpenDesignAuthPlugin } from "./index.mjs"
import {
  VIDEO_MODELS,
  _videoInternal as I,
  handleVideoFetch,
  videoConfigModels,
  videoModels,
  videoPath,
} from "./video.mjs"

const realFetch = globalThis.fetch
afterEach(() => {
  mock.restore()
  globalThis.fetch = realFetch
})

const BASE = "https://amr-link.open-design.ai/api/v1/media"
const pluginVideo = "plugin://opendesign/v1/videos"
const request = (body) => ({ method: "POST", body: JSON.stringify(body) })
const reply = (body, status = 200, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

// fakeVideoApi follows a redirect unless the request asks for "manual", and
// sends every header on to the next host, as a fetch that keeps them would.
function fakeVideoApi(handler) {
  const sent = []
  const fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers)
    const body = typeof init.body === "string" && headers.get("content-type")?.includes("json") ? JSON.parse(init.body) : init.body
    for (let url = String(input), hop = 0; ; hop++) {
      const call = { url, method: init.method, headers, body, redirect: init.redirect }
      sent.push(call)
      const res = await handler(call, sent.length - 1)
      const location = init.redirect === "manual" || hop >= 5 ? null : res.headers.get("location")
      if (!location || res.status < 300 || res.status > 399) return res
      url = new URL(location, url).href
    }
  }
  return { sent, fetch }
}

const submit = (fetch, body = { model: "magi-2", prompt: "mist over a lake", seconds: "4", size: "1920x1080" }) =>
  handleVideoFetch(pluginVideo, request(body), { key: "sk-test", fetch, idempotencyKey: "fixed-key", retryDelay: 0 })

test("the six video models are pure video models, with the official limits", () => {
  expect(Object.keys(VIDEO_MODELS)).toEqual([
    "doubao-seedance-2-6-261215",
    "doubao-seedance-2-5-260628",
    "doubao-seedance-2-5-flash-261115",
    "doubao-seedance-2-0-260128",
    "wan-2.7",
    "magi-2",
  ])
  for (const [id, model] of Object.entries(videoConfigModels())) {
    expect(model).toMatchObject({ id, name: VIDEO_MODELS[id].name, reasoning: false, tool_call: false, attachment: true, modalities: { input: id === "doubao-seedance-2-6-261215" ? ["text", "image", "video"] : ["text", "image"], output: ["video"] }, limit: { context: 0, output: 0 } })
  }
  expect(VIDEO_MODELS["doubao-seedance-2-6-261215"]).toMatchObject({ min: 4, max: 30, resolutions: ["720p", "1080p", "4K"], referenceVideos: true })
  expect(videoConfigModels()["doubao-seedance-2-6-261215"].modalities.input).toEqual(["text", "image", "video"])
  expect(videoConfigModels()["magi-2"].modalities.input).toEqual(["text", "image"])
  expect(VIDEO_MODELS["magi-2"]).toMatchObject({ min: 4, max: 5, images: 5, resolutions: ["1080p"] })
  expect(VIDEO_MODELS["wan-2.7"]).toMatchObject({ min: 2, max: 15, images: 1 })
})

test("only OpenAI-shaped video paths are intercepted", () => {
  expect(videoPath(pluginVideo)).toEqual({ kind: "create" })
  expect(videoPath("https://amr-link.open-design.ai/v1/videos")).toEqual({ kind: "create" })
  expect(videoPath(`${pluginVideo}/${encodeURIComponent("magi-2::task 1")}`)).toEqual({ kind: "get", id: "magi-2::task 1" })
  expect(videoPath(`${pluginVideo}/magi-2%3A%3At1/content`)).toEqual({ kind: "content", id: "magi-2::t1" })
  expect(videoPath("https://amr-link.open-design.ai/v1/chat/completions")).toBeNull()
  expect(videoPath("https://amr-link.open-design.ai/v1/videos-understanding")).toBeNull()
})

test("sizes become the nearest ratio a built-in model offers", () => {
  expect(I.sizeOf("1920x1080")).toMatchObject({ ratio: "16:9" })
  expect(I.sizeOf("720P")).toEqual({ resolution: "720p" })
  expect(I.sizeOf("auto")).toEqual({ ratio: "adaptive" })
  expect(() => I.sizeOf("huge")).toThrow(/size must be/)
  expect(I.nearestRatio(I.sizeOf("1024x1792"), VIDEO_MODELS["magi-2"].ratios)).toBe("9:16")
  expect(I.nearestRatio(I.sizeOf("2560x1080"), VIDEO_MODELS["magi-2"].ratios)).toBe("21:9")
  expect(I.nearestRatio(I.sizeOf("auto"), VIDEO_MODELS["magi-2"].ratios)).toBe("")
  expect(I.nearestRatio(I.sizeOf("auto"), VIDEO_MODELS["wan-2.7"].ratios)).toBe("adaptive")
  expect(() => I.decodeId("magi-2::..")).toThrow()
  expect(I.decodeId("magi-2::vid::1")).toEqual({ model: "magi-2", task: "vid::1" })
})

test("the media catalog accepts video rows only and filters image and audio rows", () => {
  const rows = videoModels({ data: [
    { id: "magi-2", kind: "video_generations", display_name: "MAGI Two" },
    { id: "new-video", kind: "video" },
    { id: "seedream-5.0-flash", kind: "image_generations" },
    { id: "elevenlabs-v3", kind: "audio" },
  ] })
  expect(Object.keys(rows)).toEqual(["magi-2", "new-video"])
  expect(rows["magi-2"]).toMatchObject({ id: "magi-2", name: "MAGI Two", capabilities: { toolcall: false, output: { text: false, video: true } } })
  expect(rows["new-video"].name).toBe("new-video")
  expect(videoModels({ models: [{ id: "v2", modalities: { output: ["video"] } }] })["v2"]).toBeDefined()
  expect(Object.keys(videoModels({ models: [
    { model: "magi-2", kind: "video", capabilities: { max_input_images: 5 } },
    { model: "seedream-5.5", kind: "image", capabilities: {} },
  ] }))).toEqual(["magi-2"])
  expect(Object.keys(videoModels({ data: [
    { id: "chat-x", architecture: { output_modalities: ["text"] } },
    { id: "omni-x", architecture: { output_modalities: ["text", "video"] } },
    { id: "video-x", architecture: { output_modalities: ["video"] } },
  ] }))).toEqual(["video-x"])
})

test("video creation maps magpie fields to the unified async task API", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "vid_1" }, 202))
  const res = await submit(api.fetch)
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ id: "magi-2::vid_1", object: "video", status: "queued", model: "magi-2", seconds: "4" })
  expect(api.sent).toHaveLength(1)
  expect(api.sent[0].url).toBe(`${BASE}/videos/tasks`)
  expect(api.sent[0].headers.get("authorization")).toBe("Bearer sk-test")
  expect(api.sent[0].headers.get("idempotency-key")).toBe("fixed-key")
  expect(api.sent[0].body).toEqual({ model: "magi-2", prompt: "mist over a lake", duration: 4, ratio: "16:9" })
})

test("defaults and size conversions select valid resolution and ratio", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "t" }, 202))
  await submit(api.fetch, { model: "doubao-seedance-2-5-260628", prompt: "waves", size: "1080x1920", resolution: "1080P" })
  expect(api.sent[0].body).toEqual({ model: "doubao-seedance-2-5-260628", prompt: "waves", duration: 5, ratio: "9:16", resolution: "1080p" })
  await submit(api.fetch, { model: "doubao-seedance-2-5-flash-261115", prompt: "waves", size: "480p" })
  expect(api.sent[1].body).toMatchObject({ resolution: "480p" })
  await submit(api.fetch, { model: "magi-2", prompt: "waves", size: "1024x1792" })
  expect(api.sent[2].body).toEqual({ model: "magi-2", prompt: "waves", duration: 5, ratio: "9:16" })
  await submit(api.fetch, { model: "magi-2", prompt: "waves", size: "auto" })
  expect(api.sent[3].body).toEqual({ model: "magi-2", prompt: "waves", duration: 5 })
  await submit(api.fetch, { model: "new-video", prompt: "waves", size: "1024x1792", seconds: 8 })
  expect(api.sent[4].body).toEqual({ model: "new-video", prompt: "waves", duration: 8, ratio: "4:7" })
})

test("known model parameter errors stop before a paid submission", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "never" }, 202))
  const bad = [
    { model: "magi-2", prompt: "x", seconds: 6 },
    { model: "magi-2", prompt: "x", seconds: 0 },
    { model: "magi-2", prompt: "x", resolution: "720p" },
    { model: "magi-2", prompt: "x", ratio: "2:3" },
    { model: "magi-2", prompt: "x", size: "huge" },
    { model: "magi-2", prompt: "x", generate_audio: false },
    { model: "magi-2", prompt: "x", generate_audio: "maybe" },
    { model: "magi-2", prompt: "x", seconds: 4.5 },
    { model: "doubao-seedance-2-0-260128", prompt: "x", ratio: "4:3" },
    { model: "wan-2.7", prompt: "x", seconds: 1 },
    { prompt: "x" },
    { model: "magi-2" },
  ]
  for (const body of bad) expect((await submit(api.fetch, body)).status).toBe(400)
  expect(api.sent).toHaveLength(0)
  expect((await handleVideoFetch(pluginVideo, { method: "POST", body: "not-json" }, { key: "k", fetch: api.fetch })).status).toBe(400)
  expect((await handleVideoFetch(pluginVideo, { method: "GET" }, { key: "k", fetch: api.fetch })).status).toBe(405)
})

test("a request with any invalid image is refused before anything is uploaded or paid for", async () => {
  const api = fakeVideoApi(() => reply({ asset_id: "never", upload_url: "https://upload.example/never", task_id: "never" }, 202))
  const png = `data:image/png;base64,${Buffer.from("PNG").toString("base64")}`
  const bad = [
    { model: "wan-2.7", prompt: "x", input_reference: png, reference_images: ["asset_x"] },
    { model: "magi-2", prompt: "x", input_reference: png, reference_images: ["data:image/gif;base64,WA=="] },
    { model: "magi-2", prompt: "x", input_reference: png, generate_audio: false },
    { model: "magi-2", prompt: "x", input_reference: "asset_a", reference_images: [{ asset_id: "asset_b", role: "first_frame" }] },
    { model: "magi-2", prompt: "x", reference_images: [{ asset_id: "asset_a", role: "mask" }] },
    { model: "magi-2", prompt: "x", input_reference: png, last_frame: "asset_last", reference_images: [{ asset_id: "asset_b", role: "last_frame" }] },
    { model: "wan-2.7", prompt: "x", input_reference: png, last_frame: png },
    { model: "magi-2", prompt: "x", input_reference: png, reference_images: ["images/local.png"] },
  ]
  for (const body of bad) expect((await submit(api.fetch, body)).status).toBe(400)
  expect(api.sent).toHaveLength(0)
})

test("data images upload bytes and commit before task submission", async () => {
  const bytes = Buffer.from("PNG")
  const api = fakeVideoApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "asset_1", upload_url: "https://upload.example/one" }, 201)
    if (call.url === "https://upload.example/one") return reply("", 200)
    if (call.url.endsWith("/uploads/asset_1/commit")) return reply({ status: "committed" })
    return reply({ task_id: "vid_image" }, 202)
  })
  const res = await submit(api.fetch, { model: "magi-2", prompt: "animate", input_reference: `data:image/png;base64,${bytes.toString("base64")}` })
  expect(res.status).toBe(200)
  expect(api.sent.map((call) => [call.method, call.url.replace(BASE, ""), call.headers.get("authorization")])).toEqual([
    ["POST", "/uploads", "Bearer sk-test"],
    ["PUT", "https://upload.example/one", null],
    ["POST", "/uploads/asset_1/commit", "Bearer sk-test"],
    ["POST", "/videos/tasks", "Bearer sk-test"],
  ])
  expect(api.sent[0].body).toEqual({ mime_type: "image/png", size_bytes: 3 })
  expect(Buffer.from(api.sent[1].body).equals(bytes)).toBeTrue()
  expect(api.sent[1].headers.get("content-type")).toBe("image/png")
  expect(api.sent[3].body.images).toEqual([{ asset_id: "asset_1", role: "first_frame" }])
  expect(api.sent[3].headers.get("idempotency-key")).toBe("fixed-key")
})

test("image URLs are refused and never fetched; asset ids are reused without an upload", async () => {
  const api = fakeVideoApi(() => reply({ asset_id: "never", upload_url: "https://upload.example/never", task_id: "never" }, 202))
  const urls = [
    { reference_images: ["https://192.168.1.10/internal-cam.jpg"] },
    { input_reference: "http://127.0.0.1:8080/frame.png" },
    { input_reference: "HTTPS://images.example/first.png" },
    { reference_images: [{ image_url: { url: "https://169.254.169.254/latest/meta-data/" } }] },
    { reference_images: [{ url: "https://[fd00::1]/cam.jpg", role: "reference" }] },
    { reference_images: ["asset_ok", "https://100.64.0.1/frame.png"] },
  ]
  for (const images of urls) {
    const res = await submit(api.fetch, { model: "magi-2", prompt: "animate", ...images })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("URLs are not downloaded")
  }
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-test" }))
  globalThis.fetch = api.fetch
  const viaLoader = await loaded.fetch(pluginVideo, { method: "POST", body: JSON.stringify({ model: "magi-2", prompt: "x", reference_images: ["https://192.168.1.10/internal-cam.jpg"] }) })
  expect(viaLoader.status).toBe(400)
  expect(api.sent).toHaveLength(0)

  const assets = fakeVideoApi(() => reply({ task_id: "vid_asset" }, 202))
  await submit(assets.fetch, { model: "magi-2", prompt: "animate", input_reference: "asset_direct", reference_images: [{ asset_id: "asset_already", role: "reference" }] })
  expect(assets.sent).toHaveLength(1)
  expect(assets.sent[0].body.images).toEqual([{ asset_id: "asset_direct", role: "first_frame" }, { asset_id: "asset_already", role: "reference" }])
})

test("reference image roles and model-specific image limits are enforced", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "t" }, 202))
  expect((await submit(api.fetch, { model: "magi-2", prompt: "x", reference_images: Array.from({ length: 6 }, (_, i) => `asset_${i}`) })).status).toBe(400)
  expect((await submit(api.fetch, { model: "magi-2", prompt: "x", reference_images: Array.from({ length: 5 }, (_, i) => `asset_${i}`) })).status).toBe(200)
  expect(api.sent[0].body.images.map((image) => image.role)).toEqual(Array(5).fill("reference"))
  expect((await submit(api.fetch, { model: "wan-2.7", prompt: "x", reference_images: ["asset_1"] })).status).toBe(400)
  expect((await submit(api.fetch, { model: "wan-2.7", prompt: "x", input_reference: "asset_1" })).status).toBe(200)
  expect(api.sent[1].body.images).toEqual([{ asset_id: "asset_1", role: "first_frame" }])
  expect((await submit(api.fetch, { model: "doubao-seedance-2-5-260628", prompt: "x", input_reference: "asset_1", last_frame: "asset_last" })).status).toBe(400)
  expect((await submit(api.fetch, { model: "magi-2", prompt: "x", input_reference: "file:///secret.png" })).status).toBe(400)
  expect((await submit(api.fetch, { model: "magi-2", prompt: "x", input_reference: "data:image/gif;base64,WA==" })).status).toBe(400)
  expect(api.sent).toHaveLength(2)
})

test("multipart requests carry the first frame as a file", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-test" }))
  const api = fakeVideoApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: "asset_file", upload_url: "https://upload.example/file" }, 201)
    if (call.url === "https://upload.example/file") return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    return reply({ task_id: "vid_form" }, 202)
  })
  globalThis.fetch = api.fetch
  const form = new FormData()
  form.set("model", "magi-2")
  form.set("prompt", "animate")
  form.set("seconds", "4")
  form.set("input_reference", new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2])]), "first.png")
  const res = await loaded.fetch(new Request(pluginVideo, { method: "POST", body: form }))
  expect(await res.json()).toMatchObject({ id: "magi-2::vid_form", seconds: "4" })
  expect(api.sent[0].body).toEqual({ mime_type: "image/png", size_bytes: 6 })
  expect(api.sent.at(-1).body).toEqual({ model: "magi-2", prompt: "animate", duration: 4, images: [{ asset_id: "asset_file", role: "first_frame" }] })
})

test("task queries map upstream statuses and keep the model in the video id", async () => {
  const cases = [
    [{ status: "queued" }, "queued", 0],
    [{ status: "running", progress: 30 }, "in_progress", 30],
    [{ status: "processing" }, "in_progress", 0],
    [{ data: { status: "running", progress: 70 } }, "in_progress", 70],
    [{ status: "succeeded", duration: 4 }, "completed", 100],
  ]
  for (const [body, status, progress] of cases) {
    const api = fakeVideoApi(() => reply(body))
    const res = await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1`, { method: "GET" }, { key: "sk-test", fetch: api.fetch })
    expect(await res.json()).toMatchObject({ id: "magi-2::task_1", model: "magi-2", status, progress })
    expect(api.sent[0].url).toBe(`${BASE}/videos/tasks/task_1`)
  }
  const failed = fakeVideoApi(() => reply({ status: "failed", error: { code: "moderation", message: "refused" } }))
  expect(await (await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1`, {}, { key: "k", fetch: failed.fetch })).json()).toMatchObject({ status: "failed", error: { code: "moderation", message: "refused" } })
  const cancelled = fakeVideoApi(() => reply({ status: "cancelled" }))
  expect(await (await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1`, {}, { key: "k", fetch: cancelled.fetch })).json()).toMatchObject({ status: "failed", error: { code: "cancelled" } })
  expect((await handleVideoFetch(`${pluginVideo}/bad-id`, {}, { key: "k", fetch: failed.fetch })).status).toBe(404)
  expect((await handleVideoFetch(`${pluginVideo}/magi-2%3A%3A..`, {}, { key: "k", fetch: failed.fetch })).status).toBe(404)
})

test("video content is streamed only after success; unfinished and failed tasks are explicit", async () => {
  const api = fakeVideoApi((call) => call.url.endsWith("/content")
    ? new Response("MP4-BYTES", { headers: { "content-type": "video/mp4", "content-length": "99", "content-encoding": "gzip" } })
    : reply({ status: "succeeded" }))
  const res = await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1/content`, {}, { key: "sk-test", fetch: api.fetch })
  expect(res.status).toBe(200)
  expect(await res.text()).toBe("MP4-BYTES")
  expect(res.headers.get("content-length")).toBeNull()
  expect(res.headers.get("content-encoding")).toBeNull()
  expect(api.sent[1].headers.get("authorization")).toBe("Bearer sk-test")

  for (const [upstream, status] of [["running", 409], ["failed", 502], ["cancelled", 502]]) {
    const pending = fakeVideoApi(() => reply({ status: upstream }))
    expect((await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1/content`, {}, { key: "k", fetch: pending.fetch })).status).toBe(status)
    expect(pending.sent).toHaveLength(1)
  }
})

test("a redirected download keeps the key on amr-link", async () => {
  const api = fakeVideoApi((call) => {
    if (call.url.endsWith("/content")) return new Response(null, { status: 302, headers: { location: "https://cdn.example/video.mp4?sig=1" } })
    if (call.url.startsWith("https://cdn.example/")) return new Response("MP4", { headers: { "content-type": "video/mp4", "content-length": "3" } })
    return reply({ status: "succeeded" })
  })
  const res = await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1/content`, {}, { key: "sk-test", fetch: api.fetch })
  expect(await res.text()).toBe("MP4")
  expect(res.headers.get("content-length")).toBe("3")
  expect(api.sent.map((call) => [call.url, call.headers.get("authorization")])).toEqual([
    [`${BASE}/videos/tasks/task_1`, "Bearer sk-test"],
    [`${BASE}/videos/tasks/task_1/content`, "Bearer sk-test"],
    ["https://cdn.example/video.mp4?sig=1", null],
  ])
  expect(api.sent.slice(1).map((call) => call.redirect)).toEqual(["manual", "manual"])
  const insecure = fakeVideoApi((call) => call.url.endsWith("/content")
    ? new Response(null, { status: 302, headers: { location: "http://cdn.example/video.mp4" } })
    : reply({ status: "succeeded" }))
  expect((await handleVideoFetch(`${pluginVideo}/magi-2%3A%3Atask_1/content`, {}, { key: "sk-test", fetch: insecure.fetch })).status).toBe(502)
  expect(insecure.sent).toHaveLength(2)
  expect(insecure.sent[1].redirect).toBe("manual")
})

test("an authorized transport redirect keeps the key on amr-link", async () => {
  const sent = []
  const fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers)
    const url = String(input)
    sent.push({ url, headers, redirect: init.redirect })
    if (url === `${BASE}/videos/tasks`) {
      return new Response(null, { status: 302, headers: { location: `${BASE}/videos/tasks?via=1` } })
    }
    return reply({ task_id: "task_1", status: "queued" }, 201)
  }
  const send = I.transport({ key: "sk-test", fetch })
  const res = await send("POST", "/videos/tasks", { body: { model: "magi-2" }, label: "video task submission" })
  expect(res.status).toBe(201)
  expect(sent.map((call) => [call.url, call.headers.get("authorization"), call.redirect])).toEqual([
    [`${BASE}/videos/tasks`, "Bearer sk-test", "manual"],
    [`${BASE}/videos/tasks?via=1`, "Bearer sk-test", "manual"],
  ])
})

test("an authorized transport redirect drops the key off amr-link and refuses non-https", async () => {
  const sent = []
  const fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers)
    sent.push({ url: String(input), headers, redirect: init.redirect })
    if (String(input) === `${BASE}/videos/tasks`) {
      return new Response(null, { status: 302, headers: { location: "https://cdn.example/videos/tasks" } })
    }
    return reply({ task_id: "task_1", status: "queued" }, 201)
  }
  const send = I.transport({ key: "sk-test", fetch })
  const res = await send("POST", "/videos/tasks", { body: { model: "magi-2" }, label: "video task submission" })
  expect(res.status).toBe(201)
  expect(sent.map((call) => [call.url, call.headers.get("authorization"), call.redirect])).toEqual([
    [`${BASE}/videos/tasks`, "Bearer sk-test", "manual"],
    ["https://cdn.example/videos/tasks", null, "manual"],
  ])

  const insecure = []
  const insecureFetch = async (input, init = {}) => {
    insecure.push({ url: String(input), headers: new Headers(init.headers), redirect: init.redirect })
    return new Response(null, { status: 302, headers: { location: "http://cdn.example/videos/tasks" } })
  }
  const bad = I.transport({ key: "sk-test", fetch: insecureFetch })
  await expect(bad("POST", "/videos/tasks", { body: { model: "magi-2" }, label: "video task submission" })).rejects.toThrow(/redirected away from HTTPS/)
  expect(insecure).toHaveLength(1)
  expect(insecure[0].redirect).toBe("manual")
  expect(insecure[0].headers.get("authorization")).toBe("Bearer sk-test")
})

test("upstream 4xx answers pass through, 5xx become 502, and only 401 expires the sign-in", async () => {
  for (const [status, expected] of [[400, 400], [401, 401], [403, 403], [404, 404], [409, 409], [429, 429], [500, 502]]) {
    const api = fakeVideoApi(() => reply({ error: "video_concurrency_limit_exceeded" }, status))
    const res = await submit(api.fetch)
    expect(res.status).toBe(expected)
    expect(await res.json()).toMatchObject({ error: { message: expect.stringContaining("video_concurrency_limit_exceeded") } })
    expect(res.headers.get("x-magpie-sign-in")).toBe(status === 401 ? "expired" : null)
    expect(api.sent).toHaveLength(1)
  }
  const offline = fakeVideoApi(() => { throw new Error("socket lost") })
  const res = await submit(offline.fetch)
  expect(res.status).toBe(502)
  expect(offline.sent).toHaveLength(3)
  expect(await res.text()).not.toContain("sk-test")
})

test("a validation refusal names the fields Open Design rejected", async () => {
  const api = fakeVideoApi(() => reply({ error: "invalid_request", issues: [{ path: "model", message: "unknown or unavailable model" }] }, 400))
  const res = await submit(api.fetch)
  expect(res.status).toBe(400)
  expect((await res.json()).error.message).toBe("Open Design video task submission: HTTP 400: invalid_request (model: unknown or unavailable model)")
})

test("a lost or gateway-failed submission is sent again with the same key and body", async () => {
  const flaky = fakeVideoApi((_, index) => {
    if (index === 0) throw new Error("socket hang up")
    return reply({ task_id: "vid_retry" }, 202)
  })
  expect(await (await submit(flaky.fetch)).json()).toMatchObject({ id: "magi-2::vid_retry" })
  expect(flaky.sent.map((call) => call.headers.get("idempotency-key"))).toEqual(["fixed-key", "fixed-key"])
  expect(flaky.sent[1].body).toEqual(flaky.sent[0].body)

  const gateway = fakeVideoApi((_, index) => index === 0 ? reply("bad gateway", 503) : reply({ task_id: "vid_503" }, 202))
  expect(await (await submit(gateway.fetch)).json()).toMatchObject({ id: "magi-2::vid_503" })
  expect(gateway.sent).toHaveLength(2)

  const down = fakeVideoApi(() => reply({ error: "upstream_unavailable" }, 504))
  expect((await submit(down.fetch)).status).toBe(502)
  expect(down.sent).toHaveLength(3)

  const refused = fakeVideoApi(() => reply({ error: "insufficient_balance" }, 402))
  expect((await submit(refused.fetch)).status).toBe(402)
  expect(refused.sent).toHaveLength(1)
})

test("a caller-supplied idempotency key is reused", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-test" }))
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push(new Headers(init.headers).get("idempotency-key"))
    return reply({ task_id: "same-task" }, 202)
  }
  const body = JSON.stringify({ model: "magi-2", prompt: "x", seconds: 4 })
  await loaded.fetch(pluginVideo, { method: "POST", headers: { "Idempotency-Key": "retry-key" }, body })
  await loaded.fetch(pluginVideo, { method: "POST", headers: { "Idempotency-Key": "retry-key" }, body })
  await loaded.fetch(pluginVideo, { method: "POST", body })
  expect(sent.slice(0, 2)).toEqual(["retry-key", "retry-key"])
  expect(sent[2]).toMatch(/^[0-9a-f-]{36}$/)
})

test("cancelling stops a submission, even while it waits to retry", async () => {
  const controller = new AbortController()
  controller.abort()
  const never = fakeVideoApi(() => reply({ task_id: "never" }, 202))
  await expect(handleVideoFetch(pluginVideo, { ...request({ model: "magi-2", prompt: "x" }), signal: controller.signal }, { key: "k", fetch: never.fetch })).rejects.toThrow(/abort/i)
  expect(never.sent).toHaveLength(0)

  const waiting = new AbortController()
  const api = fakeVideoApi(() => {
    setTimeout(() => waiting.abort(), 5)
    return reply("", 503)
  })
  await expect(handleVideoFetch(pluginVideo, { ...request({ model: "magi-2", prompt: "x" }), signal: waiting.signal }, { key: "k", fetch: api.fetch, retryDelay: 10_000 })).rejects.toThrow(/abort/i)
  expect(api.sent).toHaveLength(1)
})

test("the loader serves videos and leaves ordinary chat signing unchanged", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const loaded = await hooks.auth.loader(async () => ({ access: "sk-test" }))
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), init })
    return reply({ task_id: "t" }, 202)
  }
  const res = await loaded.fetch(new Request(pluginVideo, { method: "POST", body: JSON.stringify({ model: "magi-2", prompt: "x", duration: 4 }) }))
  expect(await res.text()).toContain("magi-2::t")
  expect(sent).toHaveLength(1)
  await loaded.fetch("https://amr-link.open-design.ai/v1/messages", { method: "POST", headers: { authorization: "Bearer placeholder" }, body: "{}" })
  expect(sent).toHaveLength(2)
  expect(sent[1].init.headers.get("x-api-key")).toBe("sk-test")
  expect(sent[1].init.headers.get("authorization")).toBeNull()
  expect(sent[1].init.body).toBe("{}")
})

// #2008: Open Design's task API takes the roles first_frame, last_frame and
// reference, and MAGI-2 makes a video from a first and a last frame. magpie
// sends a last frame as last_frame, a data URL (remoteVideoBody).
test("MAGI-2 takes a last frame: uploaded and sent with role last_frame", async () => {
  const first = Buffer.from("FIRST")
  const last = Buffer.from("LAST")
  let n = 0
  const api = fakeVideoApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: `asset_${++n}`, upload_url: `https://upload.example/${n}` }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("", 200)
    if (call.url.includes("/commit")) return reply({ status: "committed" })
    return reply({ task_id: "vid_frames" }, 202)
  })
  const res = await submit(api.fetch, {
    model: "magi-2",
    prompt: "the cup turns to face the window",
    input_reference: `data:image/png;base64,${first.toString("base64")}`,
    last_frame: `data:image/png;base64,${last.toString("base64")}`,
  })
  expect(res.status).toBe(200)
  expect(Buffer.from(api.sent[1].body).equals(first)).toBeTrue()
  expect(Buffer.from(api.sent[4].body).equals(last)).toBeTrue()
  const task = api.sent.at(-1)
  expect(task.url).toBe(`${BASE}/videos/tasks`)
  expect(task.body.images).toEqual([{ asset_id: "asset_1", role: "first_frame" }, { asset_id: "asset_2", role: "last_frame" }])

  const alone = fakeVideoApi(() => reply({ task_id: "vid_last" }, 202))
  expect((await submit(alone.fetch, { model: "magi-2", prompt: "x", last_frame: "asset_last" })).status).toBe(200)
  expect((await submit(alone.fetch, { model: "magi-2", prompt: "x", reference_images: [{ asset_id: "asset_end", role: "last_frame" }] })).status).toBe(200)
  expect(alone.sent.map((call) => call.body.images)).toEqual([[{ asset_id: "asset_last", role: "last_frame" }], [{ asset_id: "asset_end", role: "last_frame" }]])
})

test("Seedance and Wan, which Open Design gives one first frame, refuse a last frame before anything is uploaded", async () => {
  const api = fakeVideoApi(() => reply({ asset_id: "never", upload_url: "https://upload.example/never", task_id: "never" }, 202))
  const png = `data:image/png;base64,${Buffer.from("PNG").toString("base64")}`
  for (const model of ["doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "doubao-seedance-2-0-260128", "wan-2.7"]) {
    const res = await submit(api.fetch, { model, prompt: "x", input_reference: png, last_frame: png })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("no last_frame")
  }
  const twice = await submit(api.fetch, { model: "magi-2", prompt: "x", last_frame: png, reference_images: [{ asset_id: "asset_b", role: "last_frame" }] })
  expect(twice.status).toBe(400)
  expect((await twice.json()).error.message).toContain("at most one last_frame")
  expect(api.sent).toHaveLength(0)
})


test("Seedance 2.6 videos upload in order, preserve mixed image roles, and default the task type", async () => {
  const uploads = ["video_a", "video_b"]
  const api = fakeVideoApi((call) => {
    if (call.url.endsWith("/uploads")) return reply({ asset_id: uploads.shift(), upload_url: `https://upload.example/${call.url.split("/").length}` }, 201)
    if (call.url.startsWith("https://upload.example/")) return reply("")
    if (call.url.endsWith("/commit")) return reply({})
    return reply({ task_id: "seedance26" }, 202)
  })
  const one = `data:video/x-custom;base64,${Buffer.from("VIDEO-A").toString("base64")}`
  const two = `data:video/whatever;base64,${Buffer.from("VIDEO-B").toString("base64")}`
  const res = await submit(api.fetch, {
    model: "doubao-seedance-2-6-261215",
    prompt: "make @Video 1 and @Video 2 flow",
    videos: [one, { asset_id: "video_existing" }, two],
    input_reference: "image_existing",
    resolution: "4k",
  })
  expect(res.status).toBe(200)
  expect(api.sent.map((call) => call.method)).toEqual(["POST", "PUT", "POST", "POST", "PUT", "POST", "POST"])
  expect(api.sent[0].body).toEqual({ mime_type: "video/x-custom", size_bytes: 7 })
  expect(api.sent[3].body).toEqual({ mime_type: "video/whatever", size_bytes: 7 })
  expect(api.sent.at(-1).body).toEqual({
    model: "doubao-seedance-2-6-261215",
    prompt: "make @Video 1 and @Video 2 flow",
    omni_reference_task_type: "reference",
    resolution: "4K",
    videos: [{ asset_id: "video_a" }, { asset_id: "video_existing" }, { asset_id: "video_b" }],
    images: [{ asset_id: "image_existing", role: "first_frame" }],
  })
})

test("video prompt tokens use a non-digit boundary and task types are validated before upload", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "never" }, 202))
  const data = { asset_id: "video_asset" }
  const unchanged = await submit(api.fetch, { model: "doubao-seedance-2-6-261215", prompt: "use @Video 1", videos: [data] })
  expect(unchanged.status).toBe(200)
  expect(api.sent.at(-1).body.prompt).toBe("use @Video 1")
  const appended = await submit(api.fetch, { model: "doubao-seedance-2-6-261215", prompt: "use @Video 10", videos: [data] })
  expect(appended.status).toBe(200)
  expect(api.sent.at(-1).body.prompt).toBe("use @Video 10 @Video 1")
  const before = api.sent.length
  expect((await submit(api.fetch, { model: "doubao-seedance-2-6-261215", prompt: "two clips", videos: [data, data] })).status).toBe(400)
  expect((await submit(api.fetch, { model: "doubao-seedance-2-6-261215", prompt: "@Video 1", videos: [data], omni_reference_task_type: "bad" })).status).toBe(400)
  expect(api.sent.length).toBe(before)
})

test("Seedance 2.6 without videos keeps unknown-model forwarding behavior", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "no-video" }, 202))
  for (const body of [
    { model: "doubao-seedance-2-6-261215", prompt: "plain" },
    { model: "doubao-seedance-2-6-261215", prompt: "two images", reference_images: ["a", "b"] },
    { model: "doubao-seedance-2-6-261215", prompt: "last", last_frame: "last" },
    { model: "doubao-seedance-2-6-261215", prompt: "short", seconds: 3 },
    { model: "doubao-seedance-2-6-261215", prompt: "odd resolution", resolution: "999p" },
  ]) expect((await submit(api.fetch, body)).status).toBe(200)
  expect(api.sent.map((call) => call.body)).toEqual([
    { model: "doubao-seedance-2-6-261215", prompt: "plain" },
    { model: "doubao-seedance-2-6-261215", prompt: "two images", images: [{ asset_id: "a", role: "reference" }, { asset_id: "b", role: "reference" }] },
    { model: "doubao-seedance-2-6-261215", prompt: "last", images: [{ asset_id: "last", role: "last_frame" }] },
    { model: "doubao-seedance-2-6-261215", prompt: "short", duration: 3 },
    { model: "doubao-seedance-2-6-261215", prompt: "odd resolution", resolution: "999p" },
  ])
})

test("video byte limits reject before any Open Design call", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "never" }, 202))
  const tooBig = `data:video/mp4;base64,${Buffer.alloc(8_000_001).toString("base64")}`
  expect((await submit(api.fetch, { model: "doubao-seedance-2-6-261215", prompt: "x", videos: [tooBig] })).status).toBe(400)
  expect(api.sent).toHaveLength(0)
})

test("all caller URL video shapes are refused before any upstream call", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "never" }, 202))
  const cases = [
    "https://example.test/a.mp4",
    "http://example.test/a.mp4",
    "https//example.test/a.mp4",
    "http:/example.test/a.mp4",
    "ftp://example.test/a.mp4",
    { url: "https://example.test/a.mp4" },
    { video_url: { url: "https://example.test/a.mp4" } },
    { type: "url", url: "https://example.test/a.mp4" },
    { media: { url: "http://localhost/a.mp4" } },
    { input: { url: "https://localhost/a.mp4" } },
  ]
  for (const video of cases) {
    const res = await submit(api.fetch, { model: "doubao-seedance-2-6-261215", prompt: "@Video 1", videos: [video] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe("reference video URLs are unsupported; send a data URL or asset_id")
  }
  expect(api.sent).toHaveLength(0)
})

test("video.mjs has no caller URL network client", async () => {
  const source = await Bun.file(new URL("./video.mjs", import.meta.url)).text()
  expect(source).not.toMatch(/node:(?:dns|net|tls|https)/)
  expect(source).not.toContain("fetchPinnedVideo")
  expect(source).not.toContain("addressAllowed")
})

test("video total decoded bytes are capped independently of the per-item cap", () => {
  const video = { bytes: Buffer.alloc(8_000_000), mime: "video/custom" }
  expect(() => I.planVideo({
    model: "doubao-seedance-2-6-261215",
    prompt: "@Video 1",
    videos: [video, video, { bytes: Buffer.from("x"), mime: "video/custom" }],
  })).toThrow(/total no more than 16000000/)
})

test("reference videos retain existing last-frame and reference-image roles", async () => {
  const api = fakeVideoApi(() => reply({ task_id: "mixed-roles" }, 202))
  const res = await submit(api.fetch, {
    model: "doubao-seedance-2-6-261215",
    prompt: "@Video 1",
    videos: [{ asset_id: "video_asset" }],
    last_frame: "last_asset",
    reference_images: ["reference_asset"],
  })
  expect(res.status).toBe(200)
  expect(api.sent[0].body.images).toEqual([
    { asset_id: "reference_asset", role: "reference" },
    { asset_id: "last_asset", role: "last_frame" },
  ])
})

test("other models ignore a videos field", async () => {
  const withVideos = fakeVideoApi(() => reply({ task_id: "plain" }, 202))
  const withoutVideos = fakeVideoApi(() => reply({ task_id: "plain" }, 202))
  const base = { model: "magi-2", prompt: "plain", seconds: 4 }
  expect((await submit(withVideos.fetch, { ...base, videos: [{ asset_id: "ignored" }] })).status).toBe(200)
  expect((await submit(withoutVideos.fetch, base)).status).toBe(200)
  expect(withVideos.sent[0].body).toEqual(withoutVideos.sent[0].body)
})

test("the host config keeps Seedance 2.6 video input metadata", async () => {
  const cfg = {}
  await (await OpenDesignAuthPlugin({})).config(cfg)
  expect(cfg.provider.opendesign.models["doubao-seedance-2-6-261215"].modalities.input).toEqual(["text", "image", "video"])
  expect(cfg.provider.opendesign.models["doubao-seedance-2-5-260628"].modalities.input).toEqual(["text", "image"])
})
