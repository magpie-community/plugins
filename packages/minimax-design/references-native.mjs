import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { once } from "node:events"
import { spawn, execFileSync } from "node:child_process"
import { mediaPaths } from "./media-sync.mjs"

const binary = process.env.MAGPIE_BIN
if (!binary) throw new Error("Set MAGPIE_BIN for native gateway reference validation.")
const sourcePlugin = process.env.IMAGE_MODELS_PLUGIN
if (!sourcePlugin) throw new Error("Set IMAGE_MODELS_PLUGIN for the tested image source plugin.")
const root = fs.mkdtempSync(path.join(os.tmpdir(), "design-reference-gateway-"))
const paths = mediaPaths(root, "darwin")
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
const bananaBytes = Array.from({ length: 14 }, (_, index) => Buffer.concat([png, Buffer.from([index])]))
const referenceBytes = bananaBytes.slice(0, 4)
const bananaImages = bananaBytes.map(bytes => ({ dataUrl: `data:image/png;base64,${bytes.toString("base64")}` }))
const calls = []
const failures = []
const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    response.setHeader("content-type", "application/json")
    if (request.method === "GET") {
      // Both providers share the fixture base ending in /v1. 12AI appends its own /v1.
      if (request.url === "/v1/v1/task/twelve") {
        response.end(JSON.stringify({ status: "completed", outputs: [`http://127.0.0.1:${fixture.address().port}/twelve.png`] }))
        return
      }
      if (request.url === "/v1/tasks/gpt") {
        response.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${fixture.address().port}/image.png` }] }))
        return
      }
      if (request.url === "/v1/tasks/gemini") {
        response.end(JSON.stringify({ candidates: [{ content: { parts: [
          { text: `http://127.0.0.1:${fixture.address().port}/image.png` },
        ] } }] }))
        return
      }
      if (["/image.png", "/twelve.png"].includes(request.url)) {
        assert.equal(request.headers.authorization, request.url === "/twelve.png" ? "Bearer fixture-only" : undefined)
        response.setHeader("content-type", "image/png")
        response.end(png)
        return
      }
      response.end(JSON.stringify({ data: [{ id: "gemini-nano-banana-2.1" }, { id: "gpt-image-2.6-flare" },
        { id: "gemini-nano-banana-3" }, { id: "gemini-nano-banana-4", capabilities: { maxReferences: 5 } },
        { id: "gemini-3-pro-image-count" }, { id: "gemini-4-neon" }] }))
      return
    }
    if (request.url === "/v1beta/models/gemini-nano-banana-3:generateContent") {
      const body = JSON.parse(bytes)
      assert.equal(body.generationConfig.imageConfig.imageSize, "4K")
      assert.equal(body.generationConfig.imageConfig.aspectRatio, "16:9")
      const [prompt, ...parts] = body.contents[0].parts
      assert.equal(body.async, true)
      assert.deepEqual(parts.map(part => Buffer.from(part.inline_data.data, "base64")), prompt.text === "edit" ? bananaBytes : [])
      response.end(JSON.stringify({ task_id: "gemini" }))
    } else if (request.url === "/v1/v1/task/submit") {
      const { model, input } = JSON.parse(bytes)
      assert.equal(model, "gemini-nano-banana-3")
      assert.equal(input.image_size, "8K")
      assert.equal(input.aspect_ratio, "16:9")
      assert.equal(input.n, 1)
      assert.deepEqual(input.images ?? [], input.prompt === "edit" ? bananaImages.map(image => image.dataUrl) : [])
      response.end(JSON.stringify({ id: "twelve" }))
    } else if (request.url === "/v1/images/edits") {
      const body = JSON.parse(bytes)
      assert.equal(body.model, "future-openai-image")
      assert.equal(body.async, true)
      assert.equal(body.quality, "high")
      assert.equal(body.output_format, "webp")
      assert.deepEqual(body.images, referenceBytes.map((bytes) => `data:image/png;base64,${bytes.toString("base64")}`))
      response.end(JSON.stringify({ task_id: "gpt" }))
    } else if (request.url === "/v1beta/models/future-native-image:generateContent") {
      const body = JSON.parse(bytes)
      const parts = body.contents[0].parts
      assert.equal(parts.length, 5)
      for (const [index, part] of parts.slice(1).entries()) {
        assert.equal(part.inline_data.mime_type, "image/png")
        assert.deepEqual(Buffer.from(part.inline_data.data, "base64"), referenceBytes[index])
      }
      assert.equal(body.async, true)
      assert.equal(body.generationConfig.imageConfig.aspectRatio, "16:9")
      assert.equal(body.generationConfig.imageConfig.imageSize, "2K")
      response.end(JSON.stringify({ task_id: "gemini" }))
    } else throw new Error(`Unexpected upstream route: ${request.url}`)
    calls.push(request.url)
  } catch (error) {
    console.error(error.message)
    failures.push(error)
    response.writeHead(500).end(JSON.stringify({ error: { message: error.message } }))
  }
})
await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve))
const reservation = http.createServer()
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve))
const port = reservation.address().port
await new Promise((resolve) => reservation.close(resolve))
const config = path.join(root, ".config/magpie")
fs.mkdirSync(config, { recursive: true })
const upstream = `http://127.0.0.1:${fixture.address().port}`
fs.writeFileSync(path.join(config, "providers.json"), JSON.stringify({ providers: [{
  id: "rightimage", name: "Reference fixture", key: "fixture-only", chat: `${upstream}/v1`,
  gemini: `${upstream}/v1beta`, baseAPI: "chat", models: ["gemini-nano-banana-2.1", "gpt-image-2.6-flare"],
}] }))
fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({
  modelAPIs: { "rightimage/gemini-nano-banana-2.1": "gemini" },
  modelImages: { "rightimage/gemini-nano-banana-2.1": true },
}))
fs.writeFileSync(path.join(config, "plugins.json"), JSON.stringify({ plugins: [{
  spec: fileURLToPath(new URL(".", import.meta.url)), options: { imageRoutes: {
    "rightimage/gemini-nano-banana-2.1": "image-models/rightimage/future-native-image",
    "rightimage/gpt-image-2.6-flare": "image-models/rightimage/future-openai-image",
  } },
}, {
  spec: sourcePlugin, options: { baseURL: `${upstream}/v1`,
    models: {
      "future-native-image": { name: "Future native", mode: "gemini",
        capabilities: { generate: true, edit: true, maxReferences: 6, aspectRatios: ["1:1", "16:9"], resolutions: ["1K", "2K"] } },
      "future-openai-image": { name: "Future standard", mode: "openai",
        capabilities: { generate: true, edit: true, maxReferences: 6,
          qualities: ["low", "high"], outputFormats: ["png", "webp"] } },
    } },
}] }))
fs.mkdirSync(path.dirname(paths.control), { recursive: true })
fs.writeFileSync(paths.control, JSON.stringify({ config: { customModels: {
  "user-custom-magpie": { magpieAgent: "minimax-design", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "magpie-minimax-design" },
} } }))
fs.writeFileSync(path.join(config, "plugin-auth.json"), JSON.stringify({
  "image-models/rightimage": { type: "api", key: "fixture-only" },
  "image-models/twelveai": { type: "api", key: "fixture-only" },
}))
const log = fs.openSync(path.join(root, "gateway.log"), "w")
const processHandle = spawn(binary, ["serve"], {
  env: { ...process.env, HOME: root, T3CODE_HOME: path.join(root, ".t3"), XDG_CONFIG_HOME: path.join(root, ".config"),
    MAGPIE_BUN: process.env.MAGPIE_BUN ?? execFileSync("which", ["bun"], { encoding: "utf8" }).trim(),
    MAGPIE_ADDR: `127.0.0.1:${port}`, NO_PROXY: "localhost,127.0.0.1,::1" },
  stdio: ["ignore", log, log],
})
const gateway = { baseURL: `http://127.0.0.1:${port}/v1`, key: "magpie-minimax-design" }
try {
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    if (processHandle.exitCode !== null || processHandle.signalCode !== null) throw new Error(`Gateway exited; see ${root}/gateway.log`)
    try {
      const response = await fetch(`${gateway.baseURL}/models`, {
        headers: { "X-Magpie-Drawers": "1" }, signal: AbortSignal.timeout(1000),
      })
      if (response.ok && (await response.json()).data.some((model) =>
        model.id === "image-models/rightimage/gemini-nano-banana-2.1")) { ready = true; break }
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED" && error.name !== "TimeoutError") throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(ready, `Gateway not ready; see ${root}/gateway.log`)
  let store
  for (let attempt = 0; attempt < 100; attempt++) {
    const file = path.join(paths.store, "config.json")
    if (fs.existsSync(file)) {
      store = JSON.parse(fs.readFileSync(file))
      const model = store.models.find((entry) => entry.upstreamModel === "rightimage/gemini-nano-banana-2.1")
      if (model && JSON.parse(fs.readFileSync(path.join(paths.store, "models", model.id, "spec.json"))).references.image?.max === 6) break
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const migrated = store?.models.filter((model) => model.upstreamModel.startsWith("rightimage/"))
  assert.equal(migrated?.length, 2, `Shared plugin config was not synchronized; see ${root}/gateway.log`)
  for (const model of migrated) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(paths.store, "models", model.id, "spec.json"))).references.image.max, 6)
    const adapter = await import(`file://${paths.store}/models/${model.id}/adapter.js`)
    const request = { type: "image", model: model.upstreamModel, prompt: "reference fixture",
      params: model.upstreamModel.includes("gemini") ? { aspect_ratio: "16:9", resolution: "2K" } :
        { quality: "high", output_format: "webp" },
      images: referenceBytes.map((bytes) => ({
        mime: "image/png", base64: bytes.toString("base64"), dataUrl: `data:image/png;base64,${bytes.toString("base64")}`,
      })) }
    const call = adapter.buildSubmit(request)
    const response = await fetch(call.path.startsWith("http") ? call.path : `${gateway.baseURL}${call.path}`, {
      method: call.method, headers: { "content-type": "application/json", authorization: `Bearer ${gateway.key}` },
      body: JSON.stringify(call.body), signal: AbortSignal.timeout(20000),
    })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.equal(adapter.parseSubmit({ body }, request).outputs.length, 1)
  }
  const fresh = store.models.filter(model => model.upstreamModel.endsWith("/gemini-nano-banana-4"))
  assert.equal(fresh.length, 2)
  for (const model of fresh) {
    const spec = JSON.parse(fs.readFileSync(path.join(paths.store, "models", model.id, "spec.json")))
    assert.equal(spec.references.image.max, 5)
    assert.ok(spec.params.find(p => p.key === "resolution").enum.includes("4K"))
  }
  assert.ok(!store.models.some(m => /(?:-image-count|gemini-4-neon)$/.test(m.upstreamModel)))
  console.log("PASS: new image models and live limits cross the plugin host without static Design profiles")
  const bananas = store.models.filter(model => model.upstreamModel.endsWith("/gemini-nano-banana-3"))
  assert.equal(bananas.length, 2)
  for (const model of bananas) {
    const adapter = await import(`file://${paths.store}/models/${model.id}/adapter.js`)
    const spec = JSON.parse(fs.readFileSync(path.join(paths.store, "models", model.id, "spec.json")))
    assert.equal(spec.references.image.max, 14)
    for (const edit of [false, true]) {
      const job = { type: "image", model: model.upstreamModel, prompt: edit ? "edit" : "create",
        params: { aspect_ratio: "16:9", resolution: model.upstreamModel.includes("twelveai") ? "8K" : "4K" },
        images: edit ? bananaImages : [] }
      if (edit) assert.throws(() => adapter.buildSubmit({ ...job, images: [...bananaImages, bananaImages[0]] }), /参考图数量.*14/)
      const call = adapter.buildSubmit(job)
      assert.equal(call.body.n, 1)
      const result = await fetch(gateway.baseURL + call.path, { method: call.method, body: JSON.stringify(call.body),
        headers: { "content-type": "application/json", authorization: `Bearer ${gateway.key}` }, signal: AbortSignal.timeout(20000) })
      const body = await result.json()
      assert.equal(result.status, 200, JSON.stringify(body))
      assert.equal(adapter.parseSubmit({ body }, job).outputs[0].base64, png.toString("base64"))
    }
  }
  assert.deepEqual(failures, [])
  assert.equal(calls.length, 6)
  console.log("PASS: both Nano Banana 3 providers forward 14 ordered images, reject 15 before submission and return one output")
  console.log("PASS: persisted plugin options and shared source capabilities synchronize automatically")
  console.log("PASS: real Magpie forwards four exact images through renamed models using both source protocols")
  console.log("PASS: declared quality and output format reach the source through the existing gateway")
  console.log(`Fixture evidence: ${root}`)
} finally {
  if (processHandle.exitCode === null && processHandle.signalCode === null) {
    const exited = once(processHandle, "exit")
    processHandle.kill("SIGTERM")
    await exited
  }
  fs.closeSync(log)
  await new Promise((resolve) => fixture.close(resolve))
}
