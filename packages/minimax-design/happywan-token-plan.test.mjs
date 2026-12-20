import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { buildSubmit, parseSubmit, buildPoll, parsePoll, parseError } from "./examples/happywan-token-plan/adapter.js"

const spec = JSON.parse(readFileSync(new URL("./examples/happywan-token-plan/spec.json", import.meta.url), "utf8"))
const MiB = 1024 ** 2
const video = { mime: "video/mp4", size: 100 * MiB, url: "https://files.invalid/clip.mp4" }
const audio = { mime: "audio/wav", size: 15 * MiB, dataUrl: "audio-inline" }
const request = { type: "video", model: "happywan", prompt: "图1 视频1 音频1", params: {} }

test("HappyWan sends mixed references in input.media and keeps audio output independent", () => {
  const images = [{ size: 20 * MiB, dataUrl: "image-inline" }, { size: 20 * MiB + 1, url: "https://files.invalid/photo.png" }]
  const call = buildSubmit({ ...request, images, videos: [video], audios: [audio], params: { generate_audio: false, duration: "2" } })
  assert.equal(call.headers["X-DashScope-Async"], "enable")
  assert.deepEqual(call.body.input.media, [
    { type: "reference_image", url: images[0].dataUrl }, { type: "reference_image", url: images[1].url },
    { type: "reference_video", url: video.url }, { type: "reference_audio", url: audio.dataUrl },
  ])
  assert.deepEqual(call.body.parameters, { reference_task_type: "reference", ratio: "adaptive", duration: 2, audio: false, watermark: false })
})

test("HappyWan matches Design's 100 MiB upload limit and rejects oversized mixed inputs before submission", () => {
  assert.equal(spec.references.maxMB, 100)
  assert.equal(buildSubmit({ ...request, videos: [video] }).body.input.media[0].url, video.url)
  assert.throws(() => buildSubmit({ ...request, videos: [video, { ...video, size: 100 * MiB + 1 }], audios: [audio] }), /100 MiB/)
  assert.throws(() => buildSubmit({ ...request, audios: [{ ...audio, size: 15 * MiB + 1 }] }), /15 MB/)
  assert.throws(() => buildSubmit({ ...request, images: [{ size: 30 * MiB + 1 }] }), /30 MB/)
})

test("HappyWan separates text, edit and extend parameters", () => {
  assert.equal(buildSubmit(request).body.parameters.reference_task_type, "auto")
  const edit = { ...request, videos: [video], params: { reference_task_type: "edit" } }
  assert.equal(buildSubmit(edit).body.parameters.duration, -1)
  assert.throws(() => buildSubmit({ ...edit, audios: [audio] }), /一段视频/)
  assert.throws(() => buildSubmit({ ...edit, params: { ...edit.params, duration: "2" } }), /时长/)
  const extend = { ...edit, params: { reference_task_type: "extend", duration: "45" } }
  assert.equal(buildSubmit(extend).body.parameters.duration, 45)
  assert.throws(() => buildSubmit({ ...extend, params: { ...extend.params, aspect_ratio: "1:1" } }), /比例/)
})

test("HappyWan polls the returned task and only accepts successful HTTPS results", () => {
  const { taskId } = parseSubmit({ body: { output: { task_id: "job-1" } } })
  assert.deepEqual(buildPoll({ id: taskId }), { method: "GET", path: "/api/v1/tasks/job-1" })
  const poll = (task_status, video_url) => parsePoll({ body: { output: { task_status, video_url } } })
  assert.equal(poll("RUNNING").status, "running")
  assert.equal(poll("FAILED", video.url).status, "failed")
  assert.equal(poll("SUCCEEDED").status, "failed")
  assert.equal(poll("SUCCEEDED", "http://files.invalid/output.mp4").status, "failed")
  assert.deepEqual(poll("SUCCEEDED", video.url), { status: "done", outputs: [{ url: video.url }] })
  const failure = parseError({ status: 403, body: { code: "Denied", message: "private input" } })
  assert.equal(failure.kind, "unauthorized")
  assert.doesNotMatch(failure.message, /private input/)
})
