import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import * as adapter from "./media.adapter.js"
import { applyMedia, connection, discoverMedia, mediaPaths, syncMedia } from "./media-sync.mjs"

const gateway = { baseURL: "http://127.0.0.1:3425/v1", key: "magpie-minimax-design" }
const catalogue = [
  { ref: "vendor/draw", type: "image", name: "Draw", images: true },
  { ref: "vendor/film", type: "video", name: "Film", images: true },
]

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "minimax-media-"))
  const paths = mediaPaths(home, "darwin")
  fs.mkdirSync(path.dirname(paths.control), { recursive: true })
  fs.writeFileSync(paths.control, JSON.stringify({ config: { customModels: {
    "user-custom-magpie": { magpieAgent: "minimax-design", baseUrl: gateway.baseURL, apiKey: gateway.key },
  } } }))
  return { home, paths, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test("native adapters use images and authenticated video polling", () => {
  const image = adapter.buildSubmit({ type: "image", model: "vendor/draw", prompt: "hello", params: { size: "1:1" },
    images: [{ dataUrl: "data:image/png;base64,AA==" }] })
  assert.equal(image.path, "/images/edits")
  assert.deepEqual(image.body.images, [{ image_url: "data:image/png;base64,AA==" }])
  assert.equal(adapter.parseSubmit({ body: { data: [{ b64_json: "AA==" }] } }, image).outputs[0].base64, "AA==")
  const video = adapter.buildSubmit({ type: "video", model: "vendor/film", prompt: "hello", params: { seconds: 6 },
    images: [{ dataUrl: "data:image/png;base64,AA==" }] })
  assert.equal(video.path, "/videos")
  assert.equal(video.body.seconds, "6")
  const submitted = adapter.parseSubmit({ body: { id: "video-task" } }, { ...video, type: "video" })
  assert.equal(submitted.taskId, "video-task")
  submitted.id = submitted.taskId
  assert.equal(adapter.parsePoll({ body: { status: "in_progress", progress: 50 } }, submitted).progress, 0.5)
  const done = adapter.parsePoll({ body: { status: "completed" } }, submitted)
  assert.equal(done.outputs[0].fetch.path, "/videos/video-task/content")
  assert.equal(done.outputs[0].fetch.response, undefined)
  assert.equal(adapter.parsePoll({ body: { status: "failed" } }, submitted).status, "failed")
})

test("generated protocol providers use the configured Magpie gateway with its assigned key", (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const write = (customModels) => fs.writeFileSync(paths.control, JSON.stringify({ config: { customModels } }))
  const managed = { magpieAgent: "minimax-design", providerName: "Magpie", baseUrl: "https://gateway.example/v1", apiKey: "fixture-key" }
  write({ "user-custom-magpie-anthropic": managed })
  assert.deepEqual(connection(paths), { baseURL: managed.baseUrl, key: managed.apiKey })
  write({ "user-custom-magpie": managed, "user-custom-magpie-anthropic": { ...managed, baseUrl: "https://different.example/v1" } })
  assert.throws(() => connection(paths), /disagree/)
  write({ "user-custom-magpie": { providerName: "Magpie", baseUrl: "https://restored.example/v1", apiKey: "user-key" } })
  assert.equal(connection(paths), null)
  const legacy = { providerName: "Magpie", baseUrl: managed.baseUrl, apiKey: managed.apiKey }
  paths.stash = path.join(path.dirname(paths.control), "test-stash.json")
  fs.writeFileSync(paths.stash, JSON.stringify({ [`plugin:minimax-design:${paths.agentControl}`]: JSON.stringify({
    had: { "config.customModels.user-custom-magpie-anthropic": "\u0000" }, value: managed.apiKey,
  }) }))
  write({ "user-custom-magpie-anthropic": legacy, "user-custom-magpie": { ...legacy, baseUrl: "https://mine.example/v1" } })
  assert.deepEqual(connection(paths), { baseURL: managed.baseUrl, key: managed.apiKey })
  fs.writeFileSync(paths.stash, "{}")
  assert.equal(connection(paths), null)
  write({ "user-custom-sibling": managed })
  assert.equal(connection(paths), null)
})

test("multi-hop media discovery uses source metadata and preserves the routed model ID", async (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const local = "image-models/rightimage/gemini-nano-banana-2.1"
  const routed = `studio-mini/remote-magpie/${local}`
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ data: [
    { id: routed, owned_by: "studio-mini", magpie_via: ["source", "relay", "local"], kind: "image",
      modalities: { input: ["image"] } },
  ] }) }))
  const providers = { "image-models/rightimage": { models: { "gemini-nano-banana-2.1": {
    supported_parameters: {
      aspect_ratio: { type: "enum", values: ["16:9"] },
      resolution: { type: "enum", values: ["2K"] },
    },
    capabilities: { maxReferences: 14 },
    media_request: { size: "aspect-resolution" },
  } } } }
  const catalogue = await discoverMedia(gateway, {}, providers)
  assert.equal(catalogue[0].route, local)
  assert.equal(catalogue[0].ref, routed)
  applyMedia(paths, gateway, catalogue)
  const config = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
  const [model] = config.models
  const folder = path.join(paths.store, "models", model.id)
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "spec.json"))).references.image.max, 14)
  const generated = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(folder, "adapter.js")).toString("base64")}`)
  const request = generated.buildSubmit({ type: "image", model: model.upstreamModel, prompt: "edit", images: [],
    params: { aspect_ratio: "16:9", resolution: "2K" } })
  assert.equal(request.body.model, routed)
  assert.equal(request.body.size, "16:9@2K")
})

test("source plugin GPT presets keep the remote ID and external H3 stays on its declared transport", async (t) => {
  const remote = "remote-magpie/image-models/rightimage/gpt-image-2.6-flare"
  const legacyRelay = "studio/office/old/image-models/rightimage/gpt-image-2.6-flare"
  const local = "rightimage/gpt-image-2.6-flare"
  const external = "external/minimax/MiniMax-H3"
  const providers = {
    "image-models/rightimage": { models: { "gpt-image-2.6-flare": {} } },
    external: { models: { "minimax/MiniMax-H3": { media_request: { video: "ark" } } } },
  }
  const data = [
    { id: remote, kind: "image" },
    { id: legacyRelay, owned_by: "studio", magpie_via: ["office", "studio"], kind: "image" },
    { id: local, kind: "image" },
    { id: external, owned_by: "external", magpie_via: ["local"], kind: "video" },
  ]
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const models = await discoverMedia(gateway, {}, providers)
  const source = remote.slice("remote-magpie/".length)
  assert.deepEqual(models.map((model) => model.route), [source, source, local, external])
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  applyMedia(paths, gateway, models)
  const config = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
  assert.equal(config.models.length, data.length)
  for (const entry of config.models) {
    const spec = JSON.parse(fs.readFileSync(path.join(paths.store, "models", entry.id, "spec.json")))
    if (entry.type === "video") assert.equal(spec.params.find(param => param.key === "aspect_ratio"), undefined)
    else assert.ok(spec.params.some(param => param.key === "resolution"))
    const generated = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(paths.store, "models", entry.id, "adapter.js")).toString("base64")}`)
    if (entry.type === "image") {
      const { body } = generated.buildSubmit({ type: entry.type, model: entry.upstreamModel, prompt: "hello", params: { aspect_ratio: "16:9", resolution: "2K" }, images: [] })
      assert.equal(body.size, "2048x1152")
      assert.equal(body.model, entry.upstreamModel)
      const refusal = generated.parseError({ status: 200, body: { error: { message: "balance", code: 1008 } } })
      assert.equal(refusal.kind, "rejected")
    } else {
      assert.equal(generated.parseError({ status: 200, body: { error: { message: "balance", code: 1008 } } }).kind, "rejected")
    }
  }
})

test("incomplete relay history still identifies known H3, speech and declared source routes", async (t) => {
  const routes = ["minimax-code/MiniMax-H3", "mlx-audio-tools/mlx-community/Ming-3.0-tts-0.5B-8bit", "vendor/nested/image"]
  const histories = [["office"], ["studio", "office"], []]
  const data = histories.flatMap((relays) => routes.map((route, i) => ({
    id: [...relays, route].join("/"), owned_by: relays[0], magpie_via: relays.map((_, n) => `node-${n}`),
    kind: ["video", "model", "image"][i],
  })))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const options = { mediaParameters: {}, mediaRequests: {} }
  for (const { id, kind } of data) {
    if (kind === "video") options.mediaParameters[id] = { seconds: { type: "enum", values: [6] } }
    if (kind === "model") options.mediaParameters[id] = { instructions: { type: "string", default: "calm" } }
    if (kind === "image") options.mediaRequests[id] = { outputs_per_task: 3 }
  }
  const models = await discoverMedia(gateway, options, { vendor: { models: { "nested/image": {} } } })
  assert.deepEqual(models.map((model) => model.route), [...routes, ...routes, ...routes])
  assert.deepEqual(models.map((model) => model.ref), data.map((model) => model.id))
  const { mediaCapability } = await import("./media-capabilities.mjs")
  for (const start of [0, 3, 6]) {
    assert.equal(mediaCapability(models[start]).transport, "minimax-video")
    assert.equal(mediaCapability(models[start + 1]).ming, true)
    assert.equal(mediaCapability(models[start + 2]).outputsPerTask, 3)
    assert.deepEqual(mediaCapability(models[start]).params.find(p => p.key === "duration").enum, ["6"])
  }
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  applyMedia(paths, gateway, models)
  for (const entry of JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models) {
    const file = path.join(paths.store, "models", entry.id, "adapter.js")
    const generated = await import(`data:text/javascript;base64,${fs.readFileSync(file).toString("base64")}`)
    const params = entry.type === "video" ? { duration: "6" } : {}
    const { body } = generated.buildSubmit({ type: entry.type, model: entry.upstreamModel, prompt: "hello", params, images: [] })
    assert.ok(data.some(({ id }) => id === body.model))
    if (entry.type === "video") assert.equal(body.seconds, "6")
    if (entry.type === "speech") assert.equal(body.instructions, "calm")
    if (entry.type === "image") assert.equal(body.n, 3)
  }
})

test("one-hop relay options preserve source metadata without via history", async (t) => {
  const id = "office/vendor/nested/image"
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id, owned_by: "office", kind: "image" }] }))
  const options = { mediaRequests: { [id]: { outputs_per_task: 3 } } }
  const providers = { vendor: { models: { "nested/image": { media_request: { size: "aspect-resolution" },
    supported_parameters: { aspect_ratio: { type: "enum", values: ["16:9"] }, resolution: { type: "enum", values: ["2K"] } } } } } }
  const [model] = await discoverMedia(gateway, options, providers)
  assert.equal(model.route, "vendor/nested/image")
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  applyMedia(paths, gateway, [model])
  const [entry] = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models
  const file = path.join(paths.store, "models", entry.id, "adapter.js")
  const generated = await import(`data:text/javascript;base64,${fs.readFileSync(file).toString("base64")}`)
  const { body } = generated.buildSubmit({ type: "image", model: entry.upstreamModel, prompt: "hello", images: [],
    params: { aspect_ratio: "16:9", resolution: "2K" } })
  assert.deepEqual([body.model, body.size, body.n], [id, "16:9@2K", 3])
})

test("partial gateway request mappings preserve source batch size", async (t) => {
  const data = [{ id: "studio/image", kind: "image", media_request: { size: "pixels" } }]
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const [model] = await discoverMedia(gateway, { mediaRequests: { "studio/image": { outputs_per_task: 1 } } }, { studio: { models: {
    image: { media_request: { outputs_per_task: 3, size: "aspect-resolution" } },
  } } })
  assert.deepEqual(model.mediaRequest, { outputs_per_task: 3, size: "pixels" })
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  applyMedia(paths, gateway, [model])
  const [entry] = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models
  assert.equal(entry.outputsPerTask, 3)
  const file = path.join(paths.store, "models", entry.id, "adapter.js")
  const generated = await import(`data:text/javascript;base64,${fs.readFileSync(file).toString("base64")}`)
  assert.equal(generated.buildSubmit({ type: "image", model: model.ref, prompt: "", params: {}, images: [] }).body.n, 3)
})

test("HTTP 200 submit refusals preserve the provider code and quota category", () => {
  for (const type of ["image", "video", "speech"]) {
    assert.deepEqual(adapter.parseSubmit({ status: 200, body: { error: { message: "quota", code: 2068 } } }, { type }),
      { error: "quota", code: "2068", kind: "noQuota" })
  }
})

test("media errors retain provider codes and distinguish quota, credentials and retry", () => {
  for (const [status, body, kind, code] of [
    [429, { error: { message: "quota", type: "insufficient_quota" } }, "noQuota", "insufficient_quota"],
    [503, { error: { message: "busy" } }, "retry", undefined],
    [429, { error: { message: "rate", code: "rate_limit_exceeded" } }, "retry", "rate_limit_exceeded"],
    [401, { error: { message: "unauthorized" } }, "unauthorized", undefined],
    [400, { detail: { message: "invalid", code: 4001 } }, "rejected", "4001"],
  ]) {
    const result = adapter.parseError({ status, body })
    assert.equal(result.kind, kind)
    assert.equal(result.code, code)
    assert.equal(result.message, body.error?.message ?? body.detail.message)
  }
  assert.deepEqual(adapter.parsePoll({ body: { status: "failed", error: { code: "task_failed", message: "Failed" } } }, {}),
    { status: "failed", message: "Failed", code: "task_failed" })
})

test("incremental sync preserves user models, enabled state and timestamps", () => {
  const { paths, cleanup } = sandbox()
  try {
    applyMedia(paths, gateway, catalogue)
    const initial = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    const first = initial.models.find((entry) => entry.type === "image")
    const created = first.createdAt
    applyMedia(paths, gateway, catalogue.map((entry) => ({ ...entry, name: entry.name + " updated" })))
    const updated = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    assert.equal(updated.models.find((entry) => entry.id === first.id).enabled, true)
    assert.equal(updated.models.find((entry) => entry.id === first.id).createdAt, created)
    const store = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    store.models = [{ id: "custom-000000000000000000000000", name: "User", type: "image", provider: "provider-user",
      upstreamModel: "user/model", enabled: false, spec: { kind: "own" }, adapter: { kind: "own" }, createdAt: 1, updatedAt: 1 }, ...store.models]
    store.providers.push({ id: "provider-user", name: "User" })
    store.models.find((entry) => entry.id === first.id).enabled = false
    fs.writeFileSync(path.join(paths.store, "config.json"), JSON.stringify(store))
    applyMedia(paths, gateway, [catalogue[0]])
    const shrunk = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    assert.equal(shrunk.models.find((entry) => entry.id === first.id).enabled, false)
    assert.equal(shrunk.models.find((entry) => entry.name === "User").enabled, false)
    assert.equal(shrunk.providers.find((entry) => entry.id === "provider-user").name, "User")
    fs.writeFileSync(paths.control, JSON.stringify({}))
    applyMedia(paths, null, [])
    const removed = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    assert.equal(removed.models.length, 1)
    assert.equal(removed.providers.length, 1)
  } finally { cleanup() }
})

test("SD video labels preserve provider, relay, picker ID and the exact Magpie request route", async (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const data = [
    { id: "xiaoyunque/Seedance_2.5", magpie_label: "Seedance 2.5 · 小云雀" },
    { id: "remote-magpie/xiaoyunque/Seedance_2.5_draft", magpie_label: "Seedance 2.5 Draft · 小云雀 · Mac mini" },
    { id: "volcengine-ark/doubao-seedance-2-5-flash-261115", magpie_label: "doubao-seedance-2-5-flash · 火山方舟 Ark" },
    { id: "xiaoyunque/wan3.0", magpie_label: "Wan 3.0 · 小云雀" },
  ].map(row => ({ ...row, kind: "video" }))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const config = path.join(paths.store, "config.json")
  await syncMedia(paths)
  const saved = JSON.parse(fs.readFileSync(config))
  assert.deepEqual(saved.models.map(m => m.name), ["豆包视频 SD 2.5 · 小云雀", "豆包视频 SD 2.5 Draft · 小云雀 · Mac mini",
    "豆包视频 SD 2.5 Flash · 火山方舟 Ark", "Wan 3.0 · 小云雀"])
  assert.equal(saved.models[3].upstreamModel, data[3].id)
  for (const [index, entry] of saved.models.slice(0, 3).entries()) {
    assert.equal(entry.upstreamModel, `magpie-video/${entry.id}`)
    const source = fs.readFileSync(path.join(paths.store, "models", entry.id, "adapter.js"))
    const generated = await import(`data:text/javascript;base64,${source.toString("base64")}`)
    const req = generated.buildSubmit({ type: "video", model: entry.upstreamModel, prompt: "test", params: {}, images: [] })
    assert.equal(req.body.model, data[index].id)
  }
  saved.models[0].enabled = false
  fs.writeFileSync(config, JSON.stringify(saved))
  await syncMedia(paths)
  assert.deepEqual(JSON.parse(fs.readFileSync(config)).models, saved.models)
})

test("Volcengine Agent Plan Seed models sync reference limits and controls", async (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const data = [
    { id: "volcengine/doubao-seedream-5.5", kind: "image", magpie_label: "doubao-seedream-5.5",
      modalities: { input: ["text"], output: ["image"] } },
    { id: "volcengine/doubao-seedance-2.5", kind: "video", magpie_label: "doubao-seedance-2.5",
      modalities: { input: ["text", "image"], output: ["video"] } },
  ]
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  await syncMedia(paths)
  const saved = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
  const spec = (id) => JSON.parse(fs.readFileSync(path.join(paths.store, "models", id, "spec.json")))
  const image = spec(saved.models.find((model) => model.type === "image").id)
  assert.deepEqual(image.references.image, { min: 0, max: 10 })
  for (const key of ["aspect_ratio", "resolution", "background", "output_format", "watermark"]) {
    assert.ok(image.params.some((parameter) => parameter.key === key), key)
  }
  const video = spec(saved.models.find((model) => model.type === "video").id)
  assert.deepEqual(video.references.image, { min: 0, max: 16 })
  assert.deepEqual(video.references.audio, { min: 0, max: 10 })
  for (const key of ["aspect_ratio", "resolution", "duration", "generate_audio", "seed", "image_mode"]) {
    assert.ok(video.params.some((parameter) => parameter.key === key), key)
  }
})

test("Volcengine Agent Plan routes replace empty projections cached before their profiles existed", async (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const ref = "volcengine/doubao-seedream-5.5"
  const data = [{ id: ref, kind: "image", magpie_label: ref, modalities: { input: ["text"], output: ["image"] } }]
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const digest = (value) => createHash("sha256").update(value).digest("hex").slice(0, 24)
  const cache = path.join(path.dirname(paths.state), "plugin-capabilities.json")
  await syncMedia(paths)
  const stale = digest(JSON.stringify([gateway.baseURL, gateway.key, "image", ref, ref, ref,
    undefined, false, true, undefined, undefined]))
  fs.writeFileSync(cache, JSON.stringify({ [stale]: { source: "unknown", transport: "generic", params: [],
    references: { min: 0, max: 0 }, modes: [], defaultMode: "首帧" } }))
  await syncMedia(paths)
  const [model] = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models
  const spec = JSON.parse(fs.readFileSync(path.join(paths.store, "models", model.id, "spec.json")))
  assert.deepEqual(spec.references.image, { min: 0, max: 10 })
  assert.ok(spec.params.some((parameter) => parameter.key === "resolution"))
  assert.ok(!fs.existsSync(cache) || !fs.readFileSync(cache, "utf8").includes(stale))
})

test("an empty plugin catalogue keeps the last controls only for the same gateway and listed route", async (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const id = "xiaoyunque/Seedance_2.5"
  const row = { id, kind: "video" }
  const data = [row]
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const providers = { xiaoyunque: { models: { "Seedance_2.5": {
    supported_parameters: { input_references: { type: "range", min: 0, max: 30 } },
    media_request: { reference_modes: ["reference"] }, capabilities: { video_total_limit: 10, supports_seed: true },
  } } } }
  const sync = async (source, endpoint = gateway, options = {}) => applyMedia(paths, endpoint, await discoverMedia(endpoint, options, source))
  await sync(providers)
  const [model] = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models
  const file = path.join(paths.store, "models", model.id, "spec.json")
  const spec = () => JSON.parse(fs.readFileSync(file))
  const before = spec()
  assert.equal(before.references.video.max, 10)
  await sync({})
  assert.deepEqual(spec(), before)
  await sync({ xiaoyunque: { models: {} } })
  assert.deepEqual(spec(), before)
  const cache = path.join(path.dirname(paths.state), "plugin-capabilities.json")
  assert.ok(!fs.readFileSync(cache, "utf8").includes(gateway.key))
  providers.xiaoyunque.models["Seedance_2.5"].capabilities.video_total_limit = 2
  await sync(providers)
  await sync({})
  assert.equal(spec().references.video.max, 2)
  row.capabilities = { maxReferences: 0 }
  await sync({})
  assert.deepEqual(spec().references, {})
  delete row.capabilities
  for (const args of [
    [{}, { ...gateway, baseURL: "http://localhost:9000/v1" }],
    [{}, { ...gateway, key: "other-account" }],
    [{ xiaoyunque: { models: { other: {} } } }],
    [{}, gateway, { mediaRequests: { [id]: { reference_modes: [] } } }],
  ]) {
    await sync(providers)
    await sync(...args)
    assert.equal(spec().references.video, undefined)
  }
  await sync(providers)
  applyMedia(paths, null, [])
  assert.equal(fs.existsSync(cache), false)
  await sync(providers)
  data.length = 0
  await sync({})
  assert.equal(fs.existsSync(file), false)
  data.push(row)
  await sync({})
  assert.equal(spec().references.video, undefined)
})

test("busy store fails without changing files; discovery failure preserves the catalogue", async () => {
  const { paths, cleanup } = sandbox()
  try {
    applyMedia(paths, gateway, catalogue)
    const before = fs.readFileSync(path.join(paths.store, "config.json"), "utf8")
    fs.mkdirSync(path.join(paths.store, "config.json.lock"))
    assert.throws(() => applyMedia(paths, gateway, []), { code: "EEXIST" })
    fs.rmdirSync(path.join(paths.store, "config.json.lock"))
    assert.equal(fs.readFileSync(path.join(paths.store, "config.json"), "utf8"), before)
    const original = globalThis.fetch
    globalThis.fetch = async () => { throw new Error("offline") }
    try { await assert.rejects(syncMedia(paths), /offline/) }
    finally { globalThis.fetch = original }
    assert.equal(fs.readFileSync(path.join(paths.store, "config.json"), "utf8"), before)
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [
      { id: "vendor/draw", kind: "image", display_name: "Draw", modalities: { input: ["text", "image"] } },
      { id: "vendor/draw", kind: "image" }, { id: "vendor/text", kind: "text" },
    ] }) })
    try {
      assert.equal((await discoverMedia(gateway)).length, 1)
      const result = await syncMedia(paths)
      assert.equal(result.models, 1)
    } finally { globalThis.fetch = original }
    assert.equal(connection(paths).key, gateway.key)
  } finally { cleanup() }
})

test("a media lock left by a killed host is taken over, a live one is not", () => {
  const { paths, cleanup } = sandbox()
  try {
    const lock = path.join(paths.store, "config.json.lock")
    const pid = Number(String(execFileSync(process.execPath, ["-e", "console.log(process.pid)"])).trim())
    fs.mkdirSync(lock, { recursive: true })
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid, since: Date.now() }))
    assert.equal(applyMedia(paths, gateway, catalogue).models, 2)
    assert.equal(fs.existsSync(lock), false)
    fs.mkdirSync(lock, { recursive: true })
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: process.pid, since: Date.now() }))
    assert.throws(() => applyMedia(paths, gateway, []), { code: "EEXIST" })
  } finally { cleanup() }
})

test("Windows 0.1.0 stash records carry over to the shared data entry", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "minimax-media-legacy-"))
  try {
    const appData = path.join(home, "AppData", "Roaming")
    const paths = mediaPaths(home, "win32", appData)
    const legacyControl = path.join(appData, "@hilo", "desktop", "hub-config.json")
    assert.equal(paths.legacyAgentControl, legacyControl)
    // 0.1.0 wrote an unmarked connector and Magpie stashed it under the APPDATA path.
    fs.mkdirSync(path.dirname(legacyControl), { recursive: true })
    fs.writeFileSync(legacyControl, JSON.stringify({ config: { customModels: {
      "user-custom-magpie": { providerName: "Magpie", baseUrl: gateway.baseURL, apiKey: gateway.key },
    } } }))
    fs.mkdirSync(path.dirname(paths.stash), { recursive: true })
    const record = JSON.stringify({ had: { "config.customModels.user-custom-magpie": "\u0000" }, value: gateway.key })
    fs.writeFileSync(paths.stash, JSON.stringify({ [`plugin:minimax-design:${legacyControl}`]: record }))
    assert.deepEqual(connection(paths), { baseURL: gateway.baseURL, key: gateway.key })
    const stash = JSON.parse(fs.readFileSync(paths.stash, "utf8"))
    assert.equal(stash[`plugin:minimax-design:${paths.agentControl}`], record)
    assert.equal(stash[`plugin:minimax-design:${legacyControl}`], record)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test("unsupported stores and provider limits fail without truncation", () => {
  const { paths, cleanup } = sandbox()
  try {
    fs.mkdirSync(paths.store, { recursive: true })
    fs.writeFileSync(path.join(paths.store, "config.json"), JSON.stringify({ version: 2 }))
    assert.throws(() => applyMedia(paths, gateway, catalogue), /Unsupported/)
    fs.writeFileSync(path.join(paths.store, "config.json"), JSON.stringify({ version: 1, providers: [], models: [] }))
    assert.throws(() => applyMedia(paths, gateway, Array.from({ length: 201 }, (_, index) =>
      ({ ref: `vendor/${index}`, type: "image", name: `Image ${index}` }))), /limit would be exceeded.*201\/200.*Free 1 model/)
    const full = Array.from({ length: 200 }, (_, index) => ({ ref: `vendor/${index}`, type: "image", name: `Image ${index}` }))
    assert.equal(applyMedia(paths, gateway, full).remainingSlots, 0)
    fs.writeFileSync(path.join(paths.store, "config.json"), JSON.stringify({ version: 1, providers: [], models: [] }))
    assert.doesNotThrow(() => applyMedia(paths, gateway, catalogue))
  } finally { cleanup() }
})

test("provider allowlists keep dynamic discovery within capacity without hiding other providers", async t => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const prefix = "image-models/wavespeed"
  const ids = Array.from({ length: 48 }, (_, i) => `vendor/${i}`)
  const data = [...ids.map(id => `${prefix}/${id}`), `remote-magpie/${prefix}/vendor/9`,
    ...Array.from({ length: 158 }, (_, i) => `other/${i}`)].map(id => ({ id, kind: "image" }))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const all = await discoverMedia(gateway)
  assert.equal(all.length, 207)
  assert.throws(() => applyMedia(paths, gateway, all), /207\/200/)
  const options = { mediaModelAllowlist: { [prefix]: ids.slice(0, 8) } }
  const selected = await discoverMedia(gateway, options)
  assert.deepEqual(selected.map(m => m.ref), [...data.slice(0, 8), ...data.slice(48)].map(m => m.id))
  assert.equal(applyMedia(paths, gateway, selected).remainingSlots, 33)
  for (const invalid of [[], { [prefix]: [] }, { [prefix]: "all" }, { [prefix]: [false] }]) {
    await assert.rejects(discoverMedia(gateway, { mediaModelAllowlist: invalid }), /mediaModelAllowlist/)
  }
})

test("pausing a source covers future routes and mapped targets and preserves disabled switches", async t => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const data = ["remote-magpie/photos/old", "remote-magpie/studio/mapped", "legacy/mapped", "remote-magpie-other/image"].map(id => ({ id, kind: "image" }))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const options = { imageRoutes: { "legacy/mapped": "remote-magpie/studio/mapped" } }
  const config = path.join(paths.store, "config.json")
  const read = () => JSON.parse(fs.readFileSync(config))
  await syncMedia(paths, options)
  const before = read()
  before.models[0].enabled = false
  fs.writeFileSync(config, JSON.stringify(before))
  data.push({ id: "remote-magpie/new/model", kind: "video" })
  await syncMedia(paths, { ...options, pausedMediaProviders: ["remote-magpie"] })
  assert.deepEqual(read().models.map(m => m.upstreamModel), ["remote-magpie-other/image"])
  await syncMedia(paths, options)
  assert.deepEqual(read().models.map(m => m.enabled), [false, true, true, true])
  for (const invalid of ["remote-magpie", [""], ["broken/"]]) {
    await assert.rejects(discoverMedia(gateway, { pausedMediaProviders: invalid }), /pausedMediaProviders/)
  }
})

test("a withdrawn mapped target does not block unrelated models or redirect the old ID", async t => {
  const data = [{ id: "old/image", kind: "image" }, { id: "other/image", kind: "image" }]
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const options = { imageRoutes: { "old/image": "image-models/rightimage/image" } }
  const provider = { models: {}, mediaCatalogRefreshed: true }
  const rows = await discoverMedia(gateway, options, { "image-models/rightimage": provider })
  assert.deepEqual(rows.map(m => m.ref), ["other/image"])
  data.push({ id: "image-models/rightimage/image", kind: "image" })
  assert.equal((await discoverMedia(gateway, options))[0].requestModel, data[2].id)
})

test("automatic sync defers overflow, preserves existing and unmanaged entries and fills freed slots", async t => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const file = path.join(paths.store, "config.json")
  fs.mkdirSync(paths.store, { recursive: true })
  const other = { id: "mine", enabled: true, provider: "mine" }
  fs.writeFileSync(file, JSON.stringify({ version: 1, providers: [{ id: "mine" }], models: [other] }))
  const data = Array.from({ length: 198 }, (_, i) => ({ id: `vendor/${i}`, kind: "image" }))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  assert.equal((await syncMedia(paths)).remainingSlots, 1)
  const read = () => JSON.parse(fs.readFileSync(file)).models
  const original = read()
  original.at(-1).enabled = false
  fs.writeFileSync(file, JSON.stringify({ version: 1, providers: JSON.parse(fs.readFileSync(file)).providers, models: original }))
  data.unshift({ id: "remote-magpie/a/relay", kind: "image" }, { id: "local/new", kind: "image" }, { id: "local/next", kind: "video" })
  const result = await syncMedia(paths)
  assert.equal(result.remainingSlots, 0)
  assert.deepEqual(result.deferred, ["remote-magpie/a/relay", "local/next"])
  assert.equal(read().length, 200)
  assert.deepEqual(read()[0], other)
  const current = read()
  assert.ok(original.every(m => current.some(n => n.id === m.id && n.enabled === m.enabled)))
  data.splice(3, 2)
  assert.equal((await syncMedia(paths)).deferred.length, 0)
  assert.ok(read().some(m => m.upstreamModel === "remote-magpie/a/relay"))
  assert.equal(read().length, 200)
})

test("invalid catalogue IDs are rejected at discovery", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: "bad\u0000id", kind: "image" }] }) })
  try { await assert.rejects(discoverMedia(gateway), /invalid model ID/) }
  finally { globalThis.fetch = original }
})

test("an unmanaged model directory is never overwritten", () => {
  const { paths, cleanup } = sandbox()
  try {
    applyMedia(paths, gateway, catalogue)
    const store = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    const folder = path.join(paths.store, "models", store.models[0].id)
    const before = fs.readFileSync(path.join(folder, "adapter.js"), "utf8")
    fs.rmSync(paths.state)
    fs.writeFileSync(path.join(paths.store, "config.json"), JSON.stringify({ version: 1, providers: [], models: [] }))
    assert.throws(() => applyMedia(paths, gateway, catalogue), /unmanaged media model directory/)
    assert.equal(fs.readFileSync(path.join(folder, "adapter.js"), "utf8"), before)
  } finally { cleanup() }
})

test("explicit source routes preserve existing Design IDs and switches without duplicate models", async () => {
  const { paths, cleanup } = sandbox()
  const original = globalThis.fetch
  const legacy = "existing-provider/old-model"
  const replacement = "other-provider/new-model"
  const options = { imageRoutes: { [legacy]: replacement },
    mediaParameters: { [replacement]: { input_references: { type: "range", min: 0, max: 4 } } } }
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: legacy, kind: "image", display_name: "General Image 2.1", modalities: { input: ["text"] } },
    { id: replacement, kind: "image", modalities: { input: ["text", "image"] } },
  ] }) })
  try {
    assert.equal((await discoverMedia(gateway)).length, 2)
    applyMedia(paths, gateway, [{ ref: legacy, name: "General Image 2.1", type: "image", images: false }])
    const config = path.join(paths.store, "config.json")
    const previous = JSON.parse(fs.readFileSync(config))
    previous.models[0].enabled = false
    fs.writeFileSync(config, JSON.stringify(previous))
    const models = await discoverMedia(gateway, options)
    assert.equal(models.length, 1)
    assert.equal(models[0].requestModel, replacement)
    applyMedia(paths, gateway, models)
    const updated = JSON.parse(fs.readFileSync(config))
    assert.equal(updated.models[0].id, previous.models[0].id)
    assert.equal(updated.models[0].enabled, false)
    assert.equal(updated.models[0].name, "General Image 2.1")
    const folder = path.join(paths.store, "models", updated.models[0].id)
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "spec.json"))).references.image.max, 4)
    assert.ok(fs.readFileSync(path.join(folder, "adapter.js"), "utf8").includes(replacement))
    await assert.rejects(discoverMedia(gateway, { imageRoutes: { [legacy]: "missing/model" } }), /unavailable/)
    await assert.rejects(discoverMedia(gateway, { imageRoutes: [] }), /imageRoutes/)
    await assert.rejects(discoverMedia(gateway, { imageRoutes: { [legacy]: replacement, [replacement]: "another/model" } }), /imageRoutes/)
    await assert.rejects(discoverMedia(gateway, { mediaParameters: [] }), /mediaParameters/)
  } finally { globalThis.fetch = original; cleanup() }
})

test("new models use edit endpoints and explicit reference schemas before manual supplements", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: "new-source/未来 image Pro", kind: "image", supported_endpoint_types: ["image-edit"],
      supported_parameters: { input_references: { type: "range", min: 0, max: 6 } } },
    { id: "new-source/future-video", kind: "video",
      supported_parameters: { input_references: { type: "range", min: 0, max: 1 } } },
  ] }) })
  try {
    const models = await discoverMedia(gateway, { mediaParameters: {
      "new-source/未来 image Pro": { input_references: { type: "range", min: 0, max: 4 } },
    } })
    assert.equal(models[0].images, true)
    assert.equal(models[0].ref, "new-source/未来 image Pro")
    assert.equal(models[0].parameters.input_references.max, 6)
    const { mediaCapability } = await import("./media-capabilities.mjs")
    assert.equal(mediaCapability(models[1]).references.max, 1)
  } finally { globalThis.fetch = original }
})

test("shared provider capabilities fill catalogue gaps without overriding explicit gateway limits", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: "other/provider/new-image", kind: "image", modalities: { input: ["text"] } },
    { id: "other/provider/disabled", kind: "image",
      supported_parameters: { input_references: { type: "range", min: 0, max: 0 } } },
    { id: "other/provider/video", kind: "video", modalities: { input: ["text"] } },
  ] }) })
  const providers = { "other/provider": { models: {
    "new-image": { modalities: { input: ["text", "image"] }, capabilities: { edit: true, maxReferences: 6 } },
    disabled: { capabilities: { edit: true, maxReferences: 8 } },
    video: { capabilities: { maxReferences: 1 } },
    hidden: { capabilities: { edit: true, maxReferences: 8 } },
  } } }
  try {
    const models = await discoverMedia({ ...gateway, baseURL: "https://another-gateway.example/v1" }, {
      mediaParameters: { "other/provider/disabled": { input_references: { type: "range", min: 0, max: 9 } } },
    }, providers)
    assert.equal(models.length, 3)
    assert.equal(models[0].images, true)
    assert.equal(models[0].parameters.input_references.max, 6)
    assert.equal(models[0].parameterSource, "plugin-config")
    assert.equal(models[1].parameters.input_references.max, 0)
    const { mediaCapability } = await import("./media-capabilities.mjs")
    assert.equal(mediaCapability(models[2]).references.max, 1)
  } finally { globalThis.fetch = original }
})

test("gateway reference restrictions remain in effect alongside a broader parameter schema", async t => {
  const id = "image-models/rightimage/gemini-nano-banana-3"
  const supported_parameters = { input_references: { type: "range", min: 0, max: 14 } }
  const data = [{ maxReferences: 0 }, { edit: false }, { input: { image: false } }, { maxReferences: 14, image_total_limit: 2 }]
    .map((capabilities, index) => ({ kind: "image", id: "remote-magpie/".repeat(index) + id, capabilities, supported_parameters }))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const models = await discoverMedia(gateway)
  assert.deepEqual(models.map(m => m.parameters.input_references.max), [0, 0, 0, 2])
})

test("a populated nested provider expires cached parameters for withdrawn models", async t => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const provider = "image-models/rightimage"
  const name = "gemini-nano-banana-3"
  const data = ["", "remote-magpie/"].map(prefix => ({ id: `${prefix}${provider}/${name}`, kind: "image" }))
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }))
  const sync = async models => {
    await syncMedia(paths, {}, { "image-models": { models: { unrelated: {} } }, [provider]: { models } })
    const store = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json")))
    return store.models.map(m => JSON.parse(fs.readFileSync(path.join(paths.store, "models", m.id, "spec.json"))).references.image.max)
  }
  assert.deepEqual(await sync({ [name]: { capabilities: { maxReferences: 2 } } }), [2, 2])
  assert.deepEqual(await sync({}), [2, 2])
  assert.deepEqual(await sync({ other: {} }), [14, 14])
  assert.deepEqual(await sync({}), [14, 14])
})

test("gateway capability arrays and zero limits override local parameter declarations", async (t) => {
  const supported_parameters = { input_references: { type: "range", min: 0, max: 5 },
    aspect_ratio: { type: "enum", values: ["4:3"] }, quality: { type: "enum", values: ["high"] } }
  const providers = { studio: { models: { draw: { supported_parameters }, video: { supported_parameters } } } }
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { id: "studio/draw", kind: "image", capabilities: { maxReferences: 0, aspectRatios: ["1:1"], outputFormats: ["jpeg"] },
      supported_parameters: { output_format: { type: "enum", values: ["png"] } } },
    { id: "studio/video", kind: "video", capabilities: { image_total_limit: 0 } },
  ] }))
  const [draw, video] = await discoverMedia(gateway, {}, providers)
  assert.equal(draw.parameters.input_references.max, 0)
  assert.equal(video.parameters.input_references.max, 0)
  assert.deepEqual(draw.parameters.aspect_ratio.values, ["1:1"])
  assert.deepEqual(draw.parameters.output_format.values, ["png"])
  assert.deepEqual(draw.parameters.quality.values, ["high"])
  assert.equal(supported_parameters.input_references.max, 5)
})

test("explicit ratio and resolution survive bundled pixels and sync the full catalogue", async (t) => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const ratio = { type: "enum", values: ["4:3"], default: "4:3" }
  const resolution = { type: "enum", values: ["1K"], default: "1K" }
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { id: "codex/gpt-image-2", kind: "image", media_request: { size: "aspect-resolution" },
      supported_parameters: { aspect_ratio: ratio, resolution } },
    { id: "bailian-token-plan/happywan", kind: "video" },
  ] }))
  const models = await discoverMedia(gateway)
  assert.equal(applyMedia(paths, gateway, models).models, 2)
  const [entry] = JSON.parse(fs.readFileSync(path.join(paths.store, "config.json"))).models
  const folder = path.join(paths.store, "models", entry.id)
  const spec = JSON.parse(fs.readFileSync(path.join(folder, "spec.json")))
  assert.deepEqual(spec.params.find(p => p.key === "aspect_ratio").enum, ["自动", "4:3"])
  assert.deepEqual(spec.params.find(p => p.key === "resolution").enum, ["自动", "1K"])
  const generated = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(folder, "adapter.js")).toString("base64")}`)
  const job = { model: entry.upstreamModel, type: "image", prompt: "test", params: {}, images: [] }
  assert.equal(generated.buildSubmit(job).body.size, "4:3@1K")
  assert.throws(() => generated.buildSubmit({ ...job, params: { aspect_ratio: "16:9" } }), /不支持参数/)
})

test("gateway capability arrays work without a local plugin and explicit parameters win", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: "portable/standalone", kind: "image",
    capabilities: { aspectRatios: ["1:1"], resolutions: ["2K"], qualities: ["high"], backgrounds: ["auto"],
      outputFormats: ["png"], input: { image: true }, maxReferences: 7 },
    media_request: { size: "aspect-resolution" }, supported_parameters: { quality: { type: "enum", values: ["low"] } } }] }))
  const [model] = await discoverMedia(gateway)
  const { mediaCapability } = await import("./media-capabilities.mjs")
  const capability = mediaCapability(model)
  assert.equal(capability.references.max, 7)
  assert.deepEqual(capability.params.map((p) => p.key), ["aspect_ratio", "resolution", "quality", "output_format"])
  assert.deepEqual(capability.params[2].enum, ["自动", "low"])
})

test("discovery retains native constraints while gateway declarations take precedence", async () => {
  const original = globalThis.fetch
  const parameter_config = { dimensions: [{ key: "resolution", default_value: "2K" }] }
  globalThis.fetch = async () => Response.json({ data: [
    { id: "portable/image", kind: "image", capabilities: { total_limit: 4 } },
  ] })
  try {
    const [model] = await discoverMedia(gateway, {}, { portable: { models: {
      image: { capabilities: { total_limit: 9, parameter_config } },
    } } })
    assert.equal(model.sourceCapabilities.total_limit, 4)
    assert.deepEqual(model.sourceCapabilities.parameter_config, parameter_config)
  } finally { globalThis.fetch = original }
})

test("unchanged catalogues skip ownership writes and withdrawn routes still commit cleanup", t => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  applyMedia(paths, gateway, catalogue)
  const original = fs.renameSync
  const writes = []
  t.mock.method(fs, "renameSync", (from, to) => {
    writes.push(to)
    return original(from, to)
  })
  applyMedia(paths, gateway, catalogue)
  assert.deepEqual(writes, [])
  applyMedia(paths, gateway, catalogue.slice(1))
  assert.equal(JSON.parse(fs.readFileSync(paths.state)).ids.length, 1)
  assert.equal(writes.at(-1), paths.state)
})

test("disabled switches survive empty catalogues only on the same connection", t => {
  const { paths, cleanup } = sandbox()
  t.after(cleanup)
  const file = path.join(paths.store, "config.json")
  const read = () => JSON.parse(fs.readFileSync(file))
  applyMedia(paths, gateway, catalogue)
  const config = read()
  config.models[0].enabled = false
  fs.writeFileSync(file, JSON.stringify(config))
  applyMedia(paths, gateway, [])
  assert.deepEqual(read().models, [])
  applyMedia(paths, gateway, catalogue)
  assert.equal(read().models[0].enabled, false)
  applyMedia(paths, gateway, [])
  applyMedia(paths, { ...gateway, key: "other" }, catalogue)
  assert.equal(read().models[0].enabled, true)
  applyMedia(paths, null, [])
  assert.equal(fs.existsSync(paths.state), false)
})

test("max-only declarations retain required HappyHorse images and exclude misclassified Seed Audio", async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const data = ["i2v", "r2v"].map((id, i) => ({ kind: "video", id: `bailian-token-plan/happyhorse-1.1-${id}`,
    capabilities: { maxReferences: i ? 9 : 1 } }))
  for (const prefix of ["", "remote-magpie/"]) data.push({ kind: "video", id: `${prefix}volcengine-ark/doubao-seed-audio-1-5-261128` })
  globalThis.fetch = async () => Response.json({ data })
  assert.deepEqual((await discoverMedia(gateway)).map(m => m.parameters.input_references.min), [1, 1])
  data[0].supported_parameters = { input_references: { type: "range", min: 0, max: 1 } }
  assert.equal((await discoverMedia(gateway))[0].parameters.input_references.min, 0)
  delete data[0].supported_parameters
  data[0].capabilities = { maxReferences: 0 }
  data[1].capabilities = { image_total_limit: 0 }
  const models = await discoverMedia(gateway)
  const { mediaCapability } = await import("./media-capabilities.mjs")
  for (const row of models) assert.deepEqual(mediaCapability(row).references, { min: 0, max: 0 })
})
