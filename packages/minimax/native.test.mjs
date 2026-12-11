// Magpie-native search, image and video: the search hook, the media models
// Magpie lists, and the OpenAI-shaped images/videos routes the plugin's
// fetch answers by calling MiniMax Code's real Matrix and web_search APIs.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin, MiniMaxCodeToolsPlugin, _internal } from "./index.mjs"
import { callMatrixTool } from "./connector-tools.mjs"
import {
  pagesFrom, mediaPath, handleMediaFetch, encodeVideoId, decodeVideoId, videoStatus,
  createSearchHook, mediaRef, _native,
} from "./native.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

const LIST = "/minimax-cloud/api/v1/connectors/connected-tools/list"
const CALL = "/minimax-cloud/api/v1/connectors/tools/call"
const SEARCH = "/mavis/api/v1/mcp/web_search"

const entry = (name, over = {}) => ({
  provider: "matrix",
  provider_tool_name: "mcp_" + name,
  runtime_tool_name: "connector__matrix__" + name,
  description: name + " tool",
  input_schema_json: JSON.stringify({ type: "object" }),
  ...over,
})
const catalog = (tools, over = {}) => ({ tools, partial: false, provider_failures: [], ...over })

function transport(script) {
  const sent = []
  const request = async (site, path, body, opts = {}) => {
    sent.push({ site, path, body, signal: opts.signal, timeoutMs: opts.timeoutMs, account: opts.account })
    const h = script[path]
    if (!h) throw new Error("no fake for " + path)
    if (Array.isArray(h)) {
      const next = h.shift()
      if (!next) throw new Error("no more fakes for " + path)
      return typeof next === "function" ? next({ site, body }) : next
    }
    return typeof h === "function" ? h({ site, body }) : h
  }
  return { request, sent }
}

// fakeFetch stands in for the upload POST and the video download
// (_native.fetch): no loopback server, and the upload host stays https.
async function withFakeFetch(handler, fn) {
  const previous = _native.fetch
  _native.fetch = async (input, init) => handler(new Request(input, init))
  try { return await fn() } finally { _native.fetch = previous }
}

test("pagesFrom reads MiniMax Code's organic results as Magpie search pages", () => {
  expect(pagesFrom({ organic: [{ title: "Source", url: "https://example.com", snippet: "hi", date: "2026" }] })).toEqual([
    { title: "Source", url: "https://example.com", text: "hi", age: "2026" },
  ])
  expect(pagesFrom({
    news: [{ title: "N", url: "https://n.example" }],
    organic: [{ title: "N", url: "https://n.example" }],
  })).toEqual([{ title: "N", url: "https://n.example", text: "", age: "" }])
})

test("each MiniMax Code site offers a search hook signed in as itself", async () => {
  const cn = await MiniMaxCodeAuthPlugin({ client: {} })
  const global = await MiniMaxCodeGlobalAuthPlugin({ client: {} })
  expect(Object.keys(cn.search)).toEqual(["minimax-code"])
  expect(cn.search["minimax-code"]).toMatchObject({ name: "MiniMax Code", auth: "minimax-code" })
  expect(Object.keys(global.search)).toEqual(["minimax-code-global"])
  expect(global.search["minimax-code-global"].auth).toBe("minimax-code-global")
})

test("the search hook posts web_search with the signed-in account and returns pages", async () => {
  const calls = []
  const hook = createSearchHook({ id: "minimax-code", name: "MiniMax Code" }, async (access, path, body, opts) => {
    calls.push({ access, path, body, timeoutMs: opts.timeoutMs })
    return { base_resp: { status_code: 0 }, organic: [{ title: "T " + body.query, url: "https://example.com/" + body.count, content: "ok" }] }
  })
  const pages = await hook["minimax-code"].execute(
    { query: "  MiniMax  ", count: 3 },
    { getAuth: async () => ({ access: "tok-1", type: "oauth" }) },
  )
  expect(pages).toEqual([{ title: "T MiniMax", url: "https://example.com/3", text: "ok", age: "" }])
  expect(calls[0]).toEqual({ access: "tok-1", path: SEARCH, body: { query: "MiniMax", count: 3 }, timeoutMs: 120000 })
})

test("the search hook refuses an empty query and a missing sign-in", async () => {
  const hook = createSearchHook({ id: "minimax-code", name: "MiniMax Code" }, async () => { throw new Error("should not post") })
  expect(hook["minimax-code"].execute({ query: "  " }, { getAuth: async () => ({ access: "t" }) })).rejects.toThrow("query is required")
  expect(hook["minimax-code"].execute({ query: "q" }, { getAuth: async () => ({}) })).rejects.toThrow("not signed in")
})

test("mediaPath recognizes OpenAI images and videos routes under the chat base", () => {
  const base = "https://agent.minimax.cn/mavis/api/v1/llm/v1"
  expect(mediaPath(base + "/images/generations")).toEqual({ kind: "image.generations" })
  expect(mediaPath(base + "/images/edits")).toEqual({ kind: "image.edits" })
  expect(mediaPath(base + "/videos")).toEqual({ kind: "video.create" })
  expect(mediaPath(base + "/videos/" + encodeURIComponent("MiniMax-H3::t1"))).toEqual({ kind: "video.get", id: "MiniMax-H3::t1" })
  expect(mediaPath(base + "/videos/" + encodeURIComponent("MiniMax-H3::t1") + "/content")).toEqual({ kind: "video.content", id: "MiniMax-H3::t1" })
  expect(mediaPath(base + "/messages")).toBeNull()
  expect(mediaPath("https://example.com/videos-understand")).toBeNull()
})

test("handleMediaFetch leaves a chat request to the plugin's ordinary fetch", async () => {
  expect(await handleMediaFetch("https://agent.minimax.cn/mavis/api/v1/llm/v1/messages", { method: "POST", body: "{}" }, { request: async () => { throw new Error("no") }, siteId: "minimax-code" })).toBeNull()
})

test("an images/generations request calls generate_image then get_asset_url", async () => {
  const t = transport({
    [LIST]: catalog([entry("generate_image"), entry("get_asset_url")]),
    [CALL]: [
      { result_json: JSON.stringify({ success_items: [{ node_id: "n1", file_name: "a.png" }] }) },
      { result_json: JSON.stringify({ code: 0, download_url: "https://cdn.example/a.png" }) },
    ],
  })
  const res = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/generations",
    { method: "POST", body: JSON.stringify({ model: "MiniMax-Image", prompt: "a cat", n: 1, quality: "high" }) },
    { request: t.request, siteId: "minimax-code" },
  )
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.data).toEqual([{ url: "https://cdn.example/a.png" }])
  const calls = t.sent.filter((s) => s.path === CALL)
  expect(JSON.parse(calls[0].body.arguments_json)).toEqual({ requests: [{ prompt: "a cat", n: 1, area: "4K" }] })
  expect(JSON.parse(calls[1].body.arguments_json)).toEqual({ node_id: "n1" })
  expect(calls[0].body.runtime_tool_name).toBe("connector__matrix__generate_image")
  expect(calls[1].body.runtime_tool_name).toBe("connector__matrix__get_asset_url")
})

test("image edits without a reference image are refused; http and ftp URLs are refused", async () => {
  const missing = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/edits",
    { method: "POST", body: JSON.stringify({ prompt: "edit" }) },
    { request: async () => { throw new Error("no") }, siteId: "minimax-code" },
  )
  expect(missing.status).toBe(400)
  expect((await missing.json()).error.message).toContain("reference image")

  const ftp = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/generations",
    { method: "POST", body: JSON.stringify({ prompt: "edit", image: "ftp://files.example/a.png" }) },
    { request: async () => { throw new Error("no") }, siteId: "minimax-code" },
  )
  expect(ftp.status).toBe(400)
  expect((await ftp.json()).error.message).toContain("HTTPS URL")

  const http = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/generations",
    { method: "POST", body: JSON.stringify({ prompt: "edit", image: "http://cdn.example/a.png" }) },
    { request: async () => { throw new Error("no") }, siteId: "minimax-code" },
  )
  expect(http.status).toBe(400)
})

test("POST /videos submits a Hailuo or H3 task and encodes model with the task id", async () => {
  const t = transport({
    [LIST]: catalog([entry("submit_video_generation")]),
    [CALL]: { result_json: JSON.stringify({ task_id: "task-9" }) },
  })
  const res = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/videos",
    { method: "POST", body: JSON.stringify({ model: "MiniMax-Hailuo-2.3", prompt: "a wave", seconds: "10" }) },
    { request: t.request, siteId: "minimax-code" },
  )
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body).toMatchObject({ id: "MiniMax-Hailuo-2.3::task-9", object: "video", status: "queued", model: "MiniMax-Hailuo-2.3", seconds: "10" })
  expect(JSON.parse(t.sent[1].body.arguments_json)).toEqual({
    model: "MiniMax-Hailuo-2.3", prompt: "a wave", duration: 10, resolution: "768P",
  })
})

test("GET /videos/{id} maps MiniMax query status to OpenAI's", async () => {
  const t = transport({
    [LIST]: catalog([entry("query_video_generation")]),
    [CALL]: { result_json: JSON.stringify({ status: "running", progress: 40 }) },
  })
  const res = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/videos/" + encodeURIComponent("MiniMax-H3::task-9"),
    { method: "GET" },
    { request: t.request, siteId: "minimax-code" },
  )
  expect(await res.json()).toMatchObject({ id: "MiniMax-H3::task-9", status: "in_progress", progress: 40, model: "MiniMax-H3" })
  expect(JSON.parse(t.sent[1].body.arguments_json)).toEqual({ model: "MiniMax-H3", task_id: "task-9" })
})

test("GET /videos/{id}/content downloads the asset URL after a succeeded query", async () => {
  const asked = []
  await withFakeFetch((req) => {
    asked.push(req.url)
    // as if the CDN had gzipped it: fetch has already decoded the body.
    // Its cookies and request ids are MiniMax's, not the caller's.
    return new Response("MP4", {
      headers: {
        "content-type": "video/mp4", "content-encoding": "gzip", "content-length": "99",
        "set-cookie": "cdn=1", "x-oss-request-id": "r1", "access-control-allow-origin": "*",
        "content-disposition": "attachment; filename=\"v.mp4\"",
      },
    })
  }, async () => {
    const t = transport({
      [LIST]: catalog([entry("query_video_generation"), entry("get_asset_url")]),
      [CALL]: [
        { result_json: JSON.stringify({ status: "succeeded", node_id: "n-v" }) },
        { result_json: JSON.stringify({ download_url: "https://cdn.example/v.mp4" }) },
      ],
    })
    const res = await handleMediaFetch(
      "https://agent.minimax.cn/mavis/api/v1/llm/v1/videos/" + encodeURIComponent("MiniMax-H3-Max::t") + "/content",
      { method: "GET" },
      { request: t.request, siteId: "minimax-code" },
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("video/mp4")
    expect(res.headers.get("content-encoding")).toBeNull()
    expect(res.headers.get("content-length")).toBeNull()
    for (const h of ["set-cookie", "x-oss-request-id", "access-control-allow-origin"]) expect(res.headers.get(h)).toBeNull()
    expect(res.headers.get("content-disposition")).toBe("attachment; filename=\"v.mp4\"")
    expect(await res.text()).toBe("MP4")
  })
  expect(asked).toEqual(["https://cdn.example/v.mp4"])
})

test("a video whose asset URL isn't HTTPS is not fetched; one the CDN calls octet-stream is video/mp4", async () => {
  const asked = []
  await withFakeFetch((req) => {
    asked.push(req.url)
    return new Response("MP4", { headers: { "content-type": "application/octet-stream" } })
  }, async () => {
    const content = (url) => {
      const t = transport({
        [LIST]: catalog([entry("query_video_generation"), entry("get_asset_url")]),
        [CALL]: [
          { result_json: JSON.stringify({ status: "succeeded", node_id: "n-v" }) },
          { result_json: JSON.stringify({ download_url: url }) },
        ],
      })
      return handleMediaFetch(
        "https://agent.minimax.cn/mavis/api/v1/llm/v1/videos/" + encodeURIComponent("MiniMax-H3::t") + "/content",
        { method: "GET" },
        { request: t.request, siteId: "minimax-code" },
      )
    }
    const plain = await content("http://cdn.example/v.mp4")
    expect(plain.status).toBe(502)
    expect((await plain.json()).error.message).toContain("not HTTPS")
    const ok = await content("https://cdn.example/v.mp4")
    expect(ok.headers.get("content-type")).toBe("video/mp4")
  })
  expect(asked).toEqual(["https://cdn.example/v.mp4"])
})

test("video id encoding keeps the model for a later query", () => {
  expect(decodeVideoId(encodeVideoId("MiniMax-H3", "abc-1"))).toEqual({ model: "MiniMax-H3", task: "abc-1" })
  expect(() => decodeVideoId("not-one")).toThrow("not a MiniMax Code video id")
})

test("videoStatus maps MiniMax's words to OpenAI's", () => {
  expect(videoStatus({ status: "succeeded" })).toEqual({ openai: "completed", progress: 100 })
  expect(videoStatus({ status: "queued" })).toEqual({ openai: "queued", progress: 0 })
  expect(videoStatus({ status: "failed", progress: 12 })).toEqual({ openai: "failed", progress: 12 })
})

test("the loader fetch answers /images/generations without calling the chat API", async () => {
  let f
  try {
    f = fakeMiniMax()
    f.route("POST " + LIST, () => json(catalog([entry("generate_image"), entry("get_asset_url")])))
    f.route("POST " + CALL, (r) => {
      const name = r.json.runtime_tool_name
      if (name.endsWith("generate_image")) return json({ result_json: JSON.stringify({ success_items: [{ node_id: "n2", file_name: "b.png" }] }) })
      if (name.endsWith("get_asset_url")) return json({ result_json: JSON.stringify({ download_url: "https://cdn.example/b.png" }) })
      return json({ error: "unexpected " + name }, 500)
    })
    const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
    const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000 }
    const out = await hooks.auth.loader(async () => auth)
    const res = await out.fetch(f.origin + "/mavis/api/v1/llm/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "a tree" }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(await res.json()).toMatchObject({ data: [{ url: "https://cdn.example/b.png" }] })
    expect(f.seen.some((s) => s.path === "/mavis/api/v1/llm/v1/messages")).toBe(false)
  } finally {
    f?.close()
  }
})

test("the named tools are still exported beside the native hooks", async () => {
  const tools = await MiniMaxCodeToolsPlugin({ client: {}, directory: "/tmp" })
  expect(tools.tool.web_search).toBeDefined()
  expect(tools.tool.generate_image).toBeDefined()
  expect(tools.tool.submit_video_generation).toBeDefined()
  expect(tools.tool.query_video_generation).toBeDefined()
})

test("callMatrixTool routes a short name through the live catalog", async () => {
  const t = transport({
    [LIST]: catalog([entry("get_asset_url")]),
    [CALL]: { result_json: JSON.stringify({ download_url: "https://cdn.example/x" }) },
  })
  const out = await callMatrixTool(t.request, "minimax-code", "get_asset_url", { node_id: "n" })
  expect(out).toEqual({ download_url: "https://cdn.example/x" })
})

test("duration and resolution follow each video model's limits", () => {
  expect(_native.durationOf("8", 6, "MiniMax-H3")).toBe(8)
  expect(_native.durationOf("2", 6, "MiniMax-H3")).toBe(4)
  expect(_native.durationOf("7", 6, "MiniMax-Hailuo-2.3")).toBe(6)
  expect(_native.durationOf("11", 6, "MiniMax-Hailuo-2.3")).toBe(10)
  expect(_native.resolutionOf("1920x1080", "768P", "MiniMax-Hailuo-2.3")).toBe("1080P")
  expect(_native.resolutionOf("1920x1080", "2K", "MiniMax-H3")).toBe("2K")
  expect(_native.aspectFromSize("1280x720")).toBe("16:9")
  expect(_native.areaFromSize("1024x1024")).toBe("1K")
  expect(_native.areaFromSize("1920x1080")).toBe("2K")
  expect(_native.areaFromSize("3840x2160")).toBe("4K")
  expect(_native.areaOf({ size: "1024x1024" })).toBe("1K")
  expect(_native.areaOf({ size: "1024x1024", quality: "high" })).toBe("4K")
})


const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
const UPLOAD_SCHEMA = JSON.stringify({
  type: "object",
  additionalProperties: false,
  properties: { filename: { type: "string" }, mime_type: { type: "string" } },
  required: ["filename", "mime_type"],
})

// magpieEditsBody is the multipart body draw.go builds for a plugin
// drawer that is not Codex or SenseNova: text fields, then image file
// part(s) named image (or image[] when there are several), optional mask.
function magpieEditsBody({ model = "MiniMax-Image", prompt, n = 1, size, quality, images, mask }) {
  const boundary = "----MagpieFormBoundary7MA4YWxkTrZu0gW"
  const chunks = []
  const field = (name, value) => {
    if (value == null || value === "") return
    chunks.push(Buffer.from("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + name + "\"\r\n\r\n" + value + "\r\n"))
  }
  field("model", model)
  field("prompt", prompt)
  field("n", String(n))
  field("size", size)
  field("quality", quality)
  const pics = images.map((img) => ({ ...img, field: images.length > 1 ? "image[]" : "image" }))
  if (mask) pics.push({ ...mask, field: "mask" })
  pics.forEach((img, i) => {
    const ext = img.mime === "image/jpeg" ? ".jpg" : img.mime === "image/webp" ? ".webp" : ".png"
    chunks.push(Buffer.from(
      "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + img.field + "\"; filename=\"image" + i + ext + "\"\r\nContent-Type: " + img.mime + "\r\n\r\n",
    ))
    chunks.push(img.bytes)
    chunks.push(Buffer.from("\r\n"))
  })
  chunks.push(Buffer.from("--" + boundary + "--\r\n"))
  return { body: Buffer.concat(chunks), headers: { "content-type": "multipart/form-data; boundary=" + boundary } }
}

test("an images/edits multipart body is uploaded through upload_temp_url, then generate_image", async () => {
  const posted = []
  await withFakeFetch(async (req) => {
    expect(req.url).toBe("https://upload.example/put")
    const form = await req.formData()
    posted.push({ policy: form.get("policy"), file: form.get("file") })
    return new Response("ok")
  }, async () => {
    const t = transport({
      [LIST]: catalog([
        entry("upload_temp_url", { input_schema_json: UPLOAD_SCHEMA }),
        entry("generate_image"),
        entry("get_asset_url"),
      ]),
      [CALL]: (r) => {
        const name = r.body.runtime_tool_name
        const args = JSON.parse(r.body.arguments_json)
        if (name.endsWith("upload_temp_url")) {
          expect(args).toEqual({ filename: "image0.png", mime_type: "image/png" })
          return {
            result_json: JSON.stringify({
              upload_host: "https://upload.example/put",
              temp_url: "https://temp.example/a.png",
              fields: { policy: "sig" },
              file_field_name: "file",
            }),
          }
        }
        if (name.endsWith("generate_image")) {
          expect(args).toEqual({
            requests: [{
              prompt: "make it night",
              n: 1,
              aspect_ratio: "1:1",
              area: "1K",
              reference_images: [{ url: "https://temp.example/a.png", mime_type: "image/png" }],
            }],
          })
          return { result_json: JSON.stringify({ success_items: [{ node_id: "n-edit", file_name: "out.png" }] }) }
        }
        if (name.endsWith("get_asset_url")) return { result_json: JSON.stringify({ download_url: "https://cdn.example/out.png" }) }
        throw new Error("unexpected " + name)
      },
    })
    const form = await magpieEditsBody({
      prompt: "make it night",
      n: 1,
      size: "1024x1024",
      images: [{ bytes: PNG, mime: "image/png" }],
    })
    const res = await handleMediaFetch(
      "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/edits",
      { method: "POST", body: form.body, headers: form.headers },
      { request: t.request, siteId: "minimax-code" },
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ data: [{ url: "https://cdn.example/out.png" }] })
    expect(posted).toHaveLength(1)
    expect(posted[0].policy).toBe("sig")
    expect(posted[0].file).toBeInstanceOf(Blob)
    expect(Buffer.from(await posted[0].file.arrayBuffer()).equals(PNG)).toBe(true)
  })
})

test("a video data: input_reference is uploaded; an https URL is passed through", async () => {
  const posted = []
  await withFakeFetch(async (req) => {
    expect(req.url).toBe("https://upload.example/put")
    posted.push(await req.formData())
    return new Response("ok")
  }, async () => {
    const t = transport({
      [LIST]: catalog([
        entry("upload_temp_url", { input_schema_json: UPLOAD_SCHEMA }),
        entry("submit_video_generation"),
      ]),
      [CALL]: (r) => {
        const name = r.body.runtime_tool_name
        const args = JSON.parse(r.body.arguments_json)
        if (name.endsWith("upload_temp_url")) {
          return {
            result_json: JSON.stringify({
              upload_host: "https://upload.example/put",
              temp_url: "https://temp.example/frame.png",
              fields: {},
            }),
          }
        }
        if (name.endsWith("submit_video_generation")) {
          expect(args.input_image).toEqual({ url: "https://temp.example/frame.png", mime_type: "image/png" })
          expect(args.reference_type).toBe("first_frame")
          return { result_json: JSON.stringify({ task_id: "task-data" }) }
        }
        throw new Error("unexpected " + name)
      },
    })
    const res = await handleMediaFetch(
      "https://agent.minimax.cn/mavis/api/v1/llm/v1/videos",
      {
        method: "POST",
        body: JSON.stringify({
          model: "MiniMax-H3",
          prompt: "a wave from this frame",
          input_reference: "data:image/png;base64," + PNG.toString("base64"),
        }),
      },
      { request: t.request, siteId: "minimax-code" },
    )
    expect(res.status).toBe(200)
    expect((await res.json()).id).toBe("MiniMax-H3::task-data")
    expect(posted).toHaveLength(1)
  })

  const t2 = transport({
    [LIST]: catalog([entry("submit_video_generation")]),
    [CALL]: { result_json: JSON.stringify({ task_id: "task-https" }) },
  })
  const kept = await handleMediaFetch(
    "https://agent.minimax.cn/mavis/api/v1/llm/v1/videos",
    {
      method: "POST",
      body: JSON.stringify({
        model: "MiniMax-H3",
        prompt: "a wave",
        input_reference: "https://cdn.example/frame.png",
      }),
    },
    { request: t2.request, siteId: "minimax-code" },
  )
  expect(kept.status).toBe(200)
  expect(JSON.parse(t2.sent.filter((s) => s.path === CALL)[0].body.arguments_json)).toMatchObject({
    input_image: { url: "https://cdn.example/frame.png" },
    reference_type: "first_frame",
  })
})

test("get_asset_url is asked again while the URL still has /visible/", async () => {
  const previous = { visibleWaitMs: _native.visibleWaitMs, visibleStepMs: _native.visibleStepMs, sleep: _native.sleep }
  const sleeps = []
  _native.visibleWaitMs = 5000
  _native.visibleStepMs = 1000
  _native.sleep = async (ms) => { sleeps.push(ms) }
  try {
    const t = transport({
      [LIST]: catalog([entry("generate_image"), entry("get_asset_url")]),
      [CALL]: [
        { result_json: JSON.stringify({ success_items: [{ node_id: "n-w", file_name: "w.png" }] }) },
        { result_json: JSON.stringify({ download_url: "https://cdn.example/visible/w.png" }) },
        { result_json: JSON.stringify({ download_url: "https://cdn.example/original/w.png" }) },
      ],
    })
    const res = await handleMediaFetch(
      "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/generations",
      { method: "POST", body: JSON.stringify({ prompt: "a cat" }) },
      { request: t.request, siteId: "minimax-code" },
    )
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual([{ url: "https://cdn.example/original/w.png" }])
    expect(t.sent.filter((s) => s.path === CALL && s.body.runtime_tool_name.endsWith("get_asset_url"))).toHaveLength(2)
    expect(sleeps).toEqual([1000])
  } finally {
    Object.assign(_native, previous)
  }
})

test("a 401 on the media path is renewed and the second ask succeeds", async () => {
  let f
  try {
    f = fakeMiniMax()
    let lists = 0
    f.route("POST /oauth2/token", () => json({ access_token: "tok-2", refresh_token: "r2", expires_in: 3600 }))
    f.route("POST " + LIST, (r) => {
      lists++
      if (r.headers.get("authorization") === "Bearer tok") return json({ error: "expired" }, 401)
      return json(catalog([entry("generate_image"), entry("get_asset_url")]))
    })
    f.route("POST " + CALL, (r) => {
      const name = r.json.runtime_tool_name
      if (name.endsWith("generate_image")) return json({ result_json: JSON.stringify({ success_items: [{ node_id: "n2", file_name: "b.png" }] }) })
      if (name.endsWith("get_asset_url")) return json({ result_json: JSON.stringify({ download_url: "https://cdn.example/b.png" }) })
      return json({ error: "unexpected " + name }, 500)
    })
    const hooks = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => true } } })
    const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000 }
    const out = await hooks.auth.loader(async () => auth)
    const res = await out.fetch(f.origin + "/mavis/api/v1/llm/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "a tree" }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
    expect(await res.json()).toMatchObject({ data: [{ url: "https://cdn.example/b.png" }] })
    expect(lists).toBe(3) // failed list, then generate_image list + get_asset_url list
    const tokens = f.seen.filter((s) => s.path === LIST || s.path === CALL).map((s) => s.headers.get("authorization"))
    expect(tokens[0]).toBe("Bearer tok")
    expect(tokens.slice(1).every((h) => h === "Bearer tok-2")).toBe(true)
  } finally {
    f?.close()
  }
})

test("the search hook carries a numeric status when the API refuses the account", async () => {
  let f
  try {
    f = fakeMiniMax()
    f.route("POST " + SEARCH, () => json({ error: "slow down" }, 429))
    const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
    const err = await hooks.search["minimax-code"].execute(
      { query: "MiniMax" },
      { getAuth: async () => ({ access: "tok-1", type: "oauth" }) },
    ).catch((e) => e)
    expect(err.status).toBe(429)
    expect(err.message).toContain("HTTP 429")
  } finally {
    f?.close()
  }
})

test("mediaRef accepts https and data: only", () => {
  expect(mediaRef("https://cdn.example/a.png")).toEqual({ url: "https://cdn.example/a.png" })
  expect(mediaRef("data:image/png;base64,xx")).toEqual({ url: "data:image/png;base64,xx" })
  expect(() => mediaRef("http://cdn.example/a.png")).toThrow("HTTPS URL")
  expect(() => mediaRef("ftp://files.example/a.png")).toThrow("HTTPS URL")
  expect(() => mediaRef("/tmp/a.png")).toThrow("HTTPS URL")
})

test("an images/edits body with a mask part is refused with a 400, and nothing is uploaded or generated", async () => {
  const t = transport({
    [LIST]: catalog([
      entry("upload_temp_url", { input_schema_json: UPLOAD_SCHEMA }),
      entry("generate_image"),
      entry("get_asset_url"),
    ]),
    [CALL]: (r) => { throw new Error("unexpected " + r.body.runtime_tool_name) },
  })
  let uploads = 0
  await withFakeFetch(() => { uploads++; return new Response("ok") }, async () => {
    const form = magpieEditsBody({
      prompt: "paint the masked part red",
      images: [{ bytes: PNG, mime: "image/png" }],
      mask: { bytes: PNG, mime: "image/png" },
    })
    const res = await handleMediaFetch(
      "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/edits",
      { method: "POST", body: form.body, headers: form.headers },
      { request: t.request, siteId: "minimax-code" },
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("does not support mask edits")
  })
  expect(uploads).toBe(0)
  expect(t.sent.filter((s) => s.path === CALL)).toHaveLength(0)
})

test("an upload host that isn't https is refused, loopback included", async () => {
  for (const host of ["http://127.0.0.1:9/put", "http://localhost/put", "http://[::1]/put", "http://upload.example/put"]) {
    let uploads = 0
    const t = transport({
      [LIST]: catalog([entry("upload_temp_url", { input_schema_json: UPLOAD_SCHEMA }), entry("generate_image")]),
      [CALL]: (r) => {
        if (r.body.runtime_tool_name.endsWith("upload_temp_url"))
          return { result_json: JSON.stringify({ upload_host: host, temp_url: "https://temp.example/a.png", fields: {} }) }
        throw new Error("unexpected " + r.body.runtime_tool_name)
      },
    })
    await withFakeFetch(() => { uploads++; return new Response("ok") }, async () => {
      const form = magpieEditsBody({ prompt: "x", images: [{ bytes: PNG, mime: "image/png" }] })
      const res = await handleMediaFetch(
        "https://agent.minimax.cn/mavis/api/v1/llm/v1/images/edits",
        { method: "POST", body: form.body, headers: form.headers },
        { request: t.request, siteId: "minimax-code" },
      )
      expect(res.status).not.toBe(200)
      expect((await res.json()).error.message).toContain("not HTTPS")
    })
    expect(uploads).toBe(0)
  }
})

test("a 401 on get_asset_url after generate_image renews and repeats only get_asset_url", async () => {
  let f
  try {
    f = fakeMiniMax()
    let generates = 0
    let assetAsks = 0
    f.route("POST /oauth2/token", () => json({ access_token: "tok-2", refresh_token: "r2", expires_in: 3600 }))
    f.route("POST " + LIST, () => json(catalog([entry("generate_image"), entry("get_asset_url")])))
    f.route("POST " + CALL, (r) => {
      const name = r.json.runtime_tool_name
      if (name.endsWith("generate_image")) {
        generates++
        return json({ result_json: JSON.stringify({ success_items: [{ node_id: "n2", file_name: "b.png" }] }) })
      }
      if (name.endsWith("get_asset_url")) {
        assetAsks++
        // the token expired while the generation ran
        if (r.headers.get("authorization") === "Bearer tok") return json({ error: "expired" }, 401)
        return json({ result_json: JSON.stringify({ download_url: "https://cdn.example/b.png" }) })
      }
      return json({ error: "unexpected " + name }, 500)
    })
    const hooks = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => true } } })
    const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000 }
    const out = await hooks.auth.loader(async () => auth)
    const res = await out.fetch(f.origin + "/mavis/api/v1/llm/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "a tree" }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
    expect(await res.json()).toMatchObject({ data: [{ url: "https://cdn.example/b.png" }] })
    expect(generates).toBe(1)
    expect(assetAsks).toBe(2)
    expect(f.seen.filter((s) => s.path === "/oauth2/token")).toHaveLength(1)
  } finally {
    f?.close()
  }
})

test("a refusal inside base_resp carries the HTTP status it means", async () => {
  const { parseToolEnvelope } = _internal
  const site = _internal.SITES["minimax-code"]
  const parse = (env) => parseToolEnvelope(new Response(JSON.stringify(env)), site, new AbortController().signal).catch((e) => e)
  expect((await parse({ base_resp: { status_code: 1002, status_msg: "rate limit" } })).status).toBe(429)
  expect((await parse({ base_resp: { status_code: 2056, status_msg: "usage limit exceeded" } })).status).toBe(429)
  expect((await parse({ base_resp: { status_code: 1008, status_msg: "insufficient balance" } })).status).toBe(402)
  expect((await parse({ code: 1039, message: "token limit" })).status).toBe(429)
  const other = await parse({ base_resp: { status_code: 2013, status_msg: "invalid params" } })
  expect(other.message).toContain("invalid params")
  expect(other.status).toBeUndefined()
})

test("the search hook rests the account on a base_resp rate limit", async () => {
  let f
  try {
    f = fakeMiniMax()
    f.route("POST " + SEARCH, () => json({ base_resp: { status_code: 1002, status_msg: "rate limit" } }))
    const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
    const err = await hooks.search["minimax-code"].execute(
      { query: "MiniMax" },
      { getAuth: async () => ({ access: "tok-1", type: "oauth" }) },
    ).catch((e) => e)
    expect(err.status).toBe(429)
  } finally {
    f?.close()
  }
})
