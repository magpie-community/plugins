import { afterEach, expect, test } from "bun:test"
import { OpenDesignAuthPlugin } from "./index.mjs"
import { resetImageCatalog } from "./image.mjs"

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
const PNG = Buffer.from(PNG_B64, "base64")
const DATA_PNG = `data:image/png;base64,${PNG_B64}`
const MEDIA = "https://amr-link.open-design.ai/api/v1/media"
const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  resetImageCatalog()
})

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

function recordingTransport() {
  const sent = []
  const fetch = async (url, init = {}) => {
    sent.push({ url: String(url), init, headers: new Headers(init.headers) })
    if (url === `${MEDIA}/uploads`) return json({ asset_id: "geo_asset", upload_url: "https://upload.example/geo" }, 201)
    if (url === "https://upload.example/geo") return json("")
    if (url === `${MEDIA}/uploads/geo_asset/commit`) return json({})
    if (url === `${MEDIA}/images/edits`) return json({ task_id: "t45_task" }, 202)
    if (url === `${MEDIA}/images/tasks/t45_task`) {
      return json({ status: "succeeded", created_at: 1770000000000, assets: [{ url: "https://cdn.example/geo.png" }] })
    }
    throw new Error(`unexpected upstream call ${url}`)
  }
  return { fetch, sent }
}

function submittedEdit(sent) {
  const call = sent.find(({ url }) => url === `${MEDIA}/images/edits`)
  return call ? JSON.parse(call.init.body) : undefined
}

async function publicEdit({ shape, size, model = "gpt-image-2" }) {
  const hooks = await OpenDesignAuthPlugin({})
  const bound = await hooks.auth.loader(async () => ({ access: "sk-test-geometry" }))
  const transport = recordingTransport()
  globalThis.fetch = transport.fetch
  const body = new FormData()
  body.set("model", model)
  body.set("prompt", "geo geometry")
  if (size !== undefined) body.set("size", size)
  body.append("image", new File([PNG], "geo.png", { type: "image/png" }))
  const request = shape === "multipart"
    ? { method: "POST", body }
    : {
        method: "POST",
        body: JSON.stringify({
          model,
          prompt: "geo geometry",
          ...(size !== undefined && { size }),
          image: DATA_PNG,
        }),
        headers: { "content-type": "application/json" },
      }
  const response = await bound.fetch(`${bound.baseURL}/images/edits`, request)
  return { response, transport }
}

test("edit geometry: profile JSON ingress sends complete output geometry and no size", async () => {
  for (const [size, expected] of [
    ["1024x1024", { aspect_ratio: "1:1", resolution: "1K" }],
    ["16:9", { aspect_ratio: "16:9", resolution: "2K" }],
    ["2K", { aspect_ratio: "1:1", resolution: "2K" }],
  ]) {
    const { response, transport } = await publicEdit({ shape: "json", size })
    const body = submittedEdit(transport.sent)
    expect([size, response.status]).toEqual([size, 200])
    expect([size, body?.output]).toEqual([size, expected])
    expect([size, body?.size]).toEqual([size, undefined])
  }
})

test("edit geometry: profile multipart ingress sends complete output geometry and no size", async () => {
  for (const [size, expected] of [
    ["1024x1024", { aspect_ratio: "1:1", resolution: "1K" }],
    ["16:9", { aspect_ratio: "16:9", resolution: "2K" }],
    ["2K", { aspect_ratio: "1:1", resolution: "2K" }],
  ]) {
    const { response, transport } = await publicEdit({ shape: "multipart", size })
    const body = submittedEdit(transport.sent)
    expect([size, response.status]).toEqual([size, 200])
    expect([size, body?.output]).toEqual([size, expected])
    expect([size, body?.size]).toEqual([size, undefined])
  }
})

test("edit geometry: omitted geometry sends neither output nor size in both ingress shapes", async () => {
  for (const shape of ["json", "multipart"]) {
    const { response, transport } = await publicEdit({ shape })
    const body = submittedEdit(transport.sent)
    expect([shape, response.status]).toEqual([shape, 200])
    expect([shape, body?.output, body?.size]).toEqual([shape, undefined, undefined])
  }
})

test("edit geometry: profile-less model keeps legacy tier size in both ingress shapes", async () => {
  for (const shape of ["json", "multipart"]) {
    const { response, transport } = await publicEdit({ shape, model: "seedream-5.0-flash", size: "2K" })
    const body = submittedEdit(transport.sent)
    expect([shape, response.status]).toEqual([shape, 200])
    expect([shape, body?.size]).toEqual([shape, "2K"])
    expect([shape, body?.output]).toEqual([shape, undefined])
  }
})

test("edit geometry: unsupported profile ratio refuses before upload in both ingress shapes", async () => {
  for (const shape of ["json", "multipart"]) {
    const { response, transport } = await publicEdit({ shape, size: "3:2" })
    expect([shape, response.status]).toEqual([shape, 400])
    expect([shape, transport.sent]).toEqual([shape, []])
  }
})

test("edit geometry: no successful public edit emits a partial output object", async () => {
  for (const shape of ["json", "multipart"]) {
    for (const size of [undefined, "1024x1024", "16:9", "2K"]) {
      const { response, transport } = await publicEdit({ shape, size })
      const body = submittedEdit(transport.sent)
      expect([shape, size, response.status]).toEqual([shape, size, 200])
      expect([shape, size, body?.output === undefined]).toEqual([shape, size, size === undefined])
      if (body?.output !== undefined) {
        expect([shape, size, body.output]).toEqual([shape, size, {
          aspect_ratio: body.output.aspect_ratio,
          resolution: body.output.resolution,
        }])
        expect([shape, size, body.output.aspect_ratio === undefined || body.output.resolution === undefined]).toEqual([shape, size, false])
      }
    }
  }
})
