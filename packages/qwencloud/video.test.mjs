import { test, expect } from "bun:test"
import { videoPath, videoModels, handleVideoFetch } from "./src/video.mjs"

test("videoPath routes the three OpenAI video paths", () => {
  expect(videoPath("http://x/v1/videos")).toEqual({ kind: "create" })
  expect(videoPath("http://x/v1/videos/abc123")).toEqual({ kind: "get", id: "abc123" })
  expect(videoPath("http://x/v1/videos/abc123/content")).toEqual({ kind: "content", id: "abc123" })
  expect(videoPath("http://x/v1/chat/completions")).toBe(null)
})

test("videoModels marks each model with a video output", () => {
  const m = videoModels()
  expect(m["wan3.0-video"]).toBeTruthy()
  expect(m["wan3.0-video"].modalities.output).toEqual(["video"])
  expect(m["wan3.0-video"].tool_call).toBe(false)
})

test("create posts the prompt to the video-synthesis endpoint and answers an id", async () => {
  let seen
  const impl = async (url, init) => {
    seen = { url: String(url), body: JSON.parse(init.body), async: new Headers(init.headers).get("x-dashscope-async") }
    return { ok: true, status: 200, json: async () => ({ output: { task_id: "t-1", task_status: "PENDING" } }) }
  }
  const res = await handleVideoFetch("http://x/v1/videos", { method: "POST", body: JSON.stringify({ model: "qwencloud-plus/wan3.0-video", prompt: "a cat" }) }, { key: "sk-1", fetchImpl: impl })
  const out = await res.json()
  expect(seen.url).toContain("/api/v1/services/aigc/video-generation/video-synthesis")
  expect(seen.body.model).toBe("wan3.0-video")
  expect(seen.body.input.prompt).toBe("a cat")
  expect(seen.async).toBe("enable")
  expect(out.id).toBe("wan3.0-video::t-1")
  expect(out.status).toBe("queued")
})

test("get polls the task and reports progress and the finished video", async () => {
  let calls = 0
  const impl = async (url) => {
    calls++
    const running = { output: { task_id: "t-1", task_status: "RUNNING" } }
    const done = { output: { task_id: "t-1", task_status: "SUCCEEDED", video_url: "https://oss.example/v.mp4" } }
    return { ok: true, status: 200, json: async () => (calls === 1 ? running : done) }
  }
  const first = await (await handleVideoFetch("http://x/v1/videos/wan3.0-video::t-1", { method: "GET" }, { key: "k", fetchImpl: impl })).json()
  expect(first.status).toBe("in_progress")
  const second = await (await handleVideoFetch("http://x/v1/videos/wan3.0-video::t-1", { method: "GET" }, { key: "k", fetchImpl: impl })).json()
  expect(second.status).toBe("completed")
  expect(second.url).toBe("https://oss.example/v.mp4")
  expect(second.id).toBe("wan3.0-video::t-1")
})

test("content streams the finished video", async () => {
  const video = new Uint8Array([0, 1, 2, 3])
  const impl = async (url) => {
    if (String(url).includes("/api/v1/tasks/")) return { ok: true, status: 200, json: async () => ({ output: { task_status: "SUCCEEDED", video_url: "https://oss.example/v.mp4" } }) }
    return { ok: true, status: 200, headers: new Headers({ "content-type": "video/mp4" }), arrayBuffer: async () => video.buffer }
  }
  const res = await handleVideoFetch("http://x/v1/videos/wan3.0-video::t-1/content", { method: "GET" }, { key: "k", fetchImpl: impl })
  expect(res.headers.get("content-type")).toBe("video/mp4")
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(video)
})

test("a failed task reports the reason", async () => {
  const impl = async () => ({ ok: true, status: 200, json: async () => ({ output: { task_status: "FAILED", code: "DataInspectionFailed", message: "refused" } }) })
  const out = await (await handleVideoFetch("http://x/v1/videos/wan3.0-video::t-1", { method: "GET" }, { key: "k", fetchImpl: impl })).json()
  expect(out.status).toBe("failed")
  expect(out.error.message).toContain("refused")
})
test("the catalogue covers the HappyHorse models, and the image ones take a picture", () => {
  const m = videoModels()
  expect(Object.keys(m).sort()).toEqual(["happyhorse-1.1-i2v", "happyhorse-1.1-r2v", "happyhorse-1.1-t2v", "wan3.0-video"])
  expect(m["happyhorse-1.1-i2v"].modalities.output).toEqual(["video"])
})

test("create passes an image URL to an image-driven model", async () => {
  let body
  const impl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ output: { task_id: "t-9" } }) } }
  await handleVideoFetch("http://x/v1/videos", { method: "POST", body: JSON.stringify({ model: "qwencloud-plus/happyhorse-1.1-i2v", prompt: "wave", image_url: "https://oss.example/a.png" }) }, { key: "k", fetchImpl: impl })
  expect(body.input.img_url).toBe("https://oss.example/a.png")
})

test("a thrown fetch is answered as a 502, not left unhandled", async () => {
  const impl = async () => { throw new Error("network down") }
  const res = await handleVideoFetch("http://x/v1/videos", { method: "POST", body: JSON.stringify({ model: "wan3.0-video", prompt: "x" }) }, { key: "k", fetchImpl: impl })
  expect(res.status).toBe(502)
  const out = await res.json()
  expect(out.error.message).toContain("network down")
})

test("a non-numeric seconds value is not forwarded as NaN", async () => {
  let body
  const impl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ output: { task_id: "t" } }) } }
  await handleVideoFetch("http://x/v1/videos", { method: "POST", body: JSON.stringify({ model: "wan3.0-video", prompt: "x", seconds: "soon" }) }, { key: "k", fetchImpl: impl })
  expect(body.parameters?.duration).toBeUndefined()
})

test("content reports an unreadable task instead of an empty file", async () => {
  const impl = async () => ({ ok: false, status: 500, json: async () => null })
  const res = await handleVideoFetch("http://x/v1/videos/wan3.0-video::t/content", { method: "GET" }, { key: "k", fetchImpl: impl })
  expect(res.status).toBe(500)
})
