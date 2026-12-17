import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"
import { mediaCapability, mediaSpec } from "./media-capabilities.mjs"
import { discoverMedia } from "./media-sync.mjs"

const source = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
const image = { dataUrl: "data:image/png;base64,AA==" }

async function configured(ref, type, extra = {}) {
  const model = { ref, type, images: true, ...extra }
  const capability = mediaCapability(model)
  const generated = source.replace("const capability = null", () => `const capability = ${JSON.stringify(capability)}`)
  const adapter = await import(`data:text/javascript;base64,${Buffer.from(generated).toString("base64")}`)
  return { capability, adapter, submit: (params = {}, images = [], request = {}) => adapter.buildSubmit({ type, model: ref, prompt: "test",
    params: Object.fromEntries(Object.entries(params).map(([key, value]) => {
      if (key === "ratio") return ["aspect_ratio", value]
      if (key === "seconds") return ["duration", String(value)]
      if (key === "referenceMode") return ["image_mode", { "首帧": "first-last-frame", "首尾帧": "first-last-frame", "主体参考": "reference" }[value] ?? value]
      return [key, value]
    })), images, ...request }) }
}

test("Codex and 12AI presets preserve edit layers and reject invalid image formats", async () => {
  for (const route of ["codex/gpt-image-2", "remote-magpie/image-models/twelveai/gpt-image-2.6-flare"]) {
    const { submit } = await configured(route, "image", { images: false })
    const layer = { dataUrl: "data:image/png;base64,AQ==" }
    const edit = submit({ aspect_ratio: "16:9", resolution: "2K", quality: "high", edit_layer: "mask" }, [image, layer])
    assert.equal(edit.path, "/images/edits")
    assert.equal(edit.body.size, "2048x1152")
    assert.deepEqual(edit.body.images, [{ image_url: image.dataUrl }])
    assert.deepEqual(edit.body.mask, { image_url: layer.dataUrl })
    assert.throws(() => submit({ edit_layer: "markup" }, [image]), /原图/)
  }
  const { submit } = await configured("image-models/twelveai/gpt-image-2.6-sunburst", "image")
  assert.throws(() => submit({ output_format: "gif" }, [image]), /GIF/)
  for (const format of ["gif", "jpeg", "webp"]) assert.throws(() => submit({ output_format: format, background: "transparent" }), /PNG/)
  assert.equal(submit({ output_format: "png", background: "transparent" }).body.background, "transparent")
  assert.equal(submit({ output_format: "gif" }).body.output_format, "gif")
  const right = await configured("image-models/rightimage/gpt-image-2", "image", { parameters: { background: { type: "enum", values: ["auto"] } } })
  assert.ok(!right.capability.params.some((parameter) => parameter.key === "background"))
})

test("a mask or markup uses its own slot while original counts and total limits still apply", async () => {
  const ref = "image-models/twelveai/gpt-image-2.6-flare"
  const layer = { dataUrl: "data:image/png;base64,AQ==" }
  const options = { parameters: { input_references: { type: "range", min: 0, max: 1 } } }
  const { capability, submit } = await configured(ref, "image", options)
  assert.deepEqual(mediaSpec(capability).references.image, { min: 0, max: 2 })
  assert.equal(submit({}, [image]).body.images.length, 1)
  assert.throws(() => submit({}, [image, image]), /数量/)
  for (const edit_layer of ["mask", "markup"]) {
    const { body } = submit({ edit_layer }, [image, layer])
    assert.deepEqual(body.images, [{ image_url: image.dataUrl }])
    assert.deepEqual(body[edit_layer], { image_url: layer.dataUrl })
    assert.throws(() => submit({ edit_layer }, [layer]), /原图/)
    assert.throws(() => submit({ edit_layer }, [image, image, layer]), /数量/)
  }
  const required = await configured(ref, "image", { parameters: { input_references: { type: "range", min: 2, max: 2 } } })
  assert.throws(() => required.submit({ edit_layer: "mask" }, [image, layer]), /数量/)
  assert.equal(required.submit({ edit_layer: "mask" }, [image, image, layer]).body.images.length, 2)
  const limited = await configured(ref, "image", { ...options, sourceCapabilities: { total_limit: 1 } })
  assert.equal(mediaSpec(limited.capability).references.image.max, 1)
  assert.ok(!limited.capability.params.some(p => p.key === "edit_layer"))
  const full = await configured(ref, "image")
  assert.equal(mediaSpec(full.capability).references.image.max, 16)
  assert.equal(full.submit({ edit_layer: "mask" }, Array(16).fill(image)).body.images.length, 15)
  assert.throws(() => full.submit({ edit_layer: "mask" }, Array(17).fill(image)), /数量/)
})

test("WaveSpeed validates the edit endpoint selected by reference input", async (t) => {
  const ref = "remote-magpie/image-models/wavespeed/vendor/draw"
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: ref, kind: "image" }] }))
  const [model] = await discoverMedia({ baseURL: "http://localhost" }, {}, { "image-models/wavespeed": { models: {
    "vendor/draw": { media_request: { size: "aspect-resolution" }, capabilities: { editModel: "vendor/edit",
      maxReferences: 5, resolutions: ["2K"], aspectRatios: ["1:1", "3:2"] } },
    "vendor/edit": { capabilities: { resolutions: [], aspectRatios: ["1:1"], mask: true, omitAspectRatioWithMask: true } },
  } } })
  const { submit } = await configured(ref, "image", model)
  assert.equal(submit({ resolution: "2K", aspect_ratio: "3:2" }).body.size, "3:2@2K")
  assert.throws(() => submit({ resolution: "2K" }, [image]), /编辑模式/)
  assert.throws(() => submit({ aspect_ratio: "3:2" }, [image]), /编辑模式/)
  assert.throws(() => submit({ aspect_ratio: "1:1", edit_layer: "mask" }, [image, image]), /蒙版/)
})

test("explicit dimensions replace legacy pixel presets and explicit pixels replace combined tiers", async () => {
  for (const ref of ["rightimage/gpt-image-2", "qwen-cn/qwen-image-3.0-pro"]) {
    const { submit, capability } = await configured(ref, "image", {
      mediaRequest: { size: "aspect-resolution" }, parameters: {
        aspect_ratio: { type: "enum", values: ["4:3"], default: "4:3" },
        resolution: { type: "enum", values: ["1K"], default: "1K" },
      },
    })
    assert.equal(capability.pixelSizes, undefined)
    assert.equal(submit().body.size, "4:3@1K")
  }
  const pixels = await configured("image-models/twelveai/gemini-3.1-flash-image", "image", {
    parameters: { size: { type: "enum", values: ["1024x1024"], default: "1024x1024" } },
  })
  assert.equal(pixels.submit().body.size, "1024x1024")
})

test("image routes distinguish plugin sizes from Magpie tiers and explicit counts", async () => {
  for (const ref of ["image-models/rightimage/gemini-3-pro-image-preview", "remote-magpie/image-models/twelveai/gemini-3.1-flash-image"]) {
    const { submit } = await configured(ref, "image")
    assert.equal(submit({ aspect_ratio: "16:9", resolution: "4K" }, Array(14).fill(image)).body.size, "16:9@4K")
  }
  for (const ref of ["remote-magpie/ai-studio/gemini-3-pro-image", "volcengine-ark/doubao-seedream-5-5-261028", "remote-magpie/openrouter/bytedance-seed/seedream-5-5"]) {
    const { submit } = await configured(ref, "image", { imageOnly: true })
    const { body } = submit({ aspect_ratio: "16:9", resolution: "2K" }, [image])
    assert.equal(body.size, "16:9")
    assert.equal(body.resolution, "2K")
    assert.equal(body.model, ref)
  }
  const seedream = await configured("volcengine-ark/doubao-seedream-5-5-261028", "image")
  const half = seedream.submit({ resolution: "1.5K", aspect_ratio: "16:9", watermark: false }).body
  assert.equal(half.size, "2048x1152")
  assert.equal(half.resolution, undefined)
  assert.equal(half.watermark, false)
  const wide = seedream.submit({ resolution: "4K", aspect_ratio: "16:9" }).body
  assert.equal(wide.size, "3840x2160")
  assert.equal(wide.resolution, undefined)
  assert.equal(seedream.submit({ resolution: "4K", aspect_ratio: "9:16" }).body.size, "2160x3840")
  assert.throws(() => seedream.submit({ resolution: "4K", aspect_ratio: "1:1" }), /4K 尺寸/)
  assert.throws(() => seedream.submit({ resolution: "4K" }), /4K 尺寸/)
  const pro = await configured("volcengine-ark/doubao-seedream-5-0-pro-260628", "image")
  assert.throws(() => pro.submit({ resolution: "4K", aspect_ratio: "16:9" }), /不支持参数/)
  const lite = await configured("ai-studio/gemini-3.1-flash-lite-image", "image")
  assert.throws(() => lite.submit({ resolution: "4K" }), /不支持参数/)
  const batch = await configured("example/image", "image", { parameters: { n: { type: "range", min: 3, max: 3 } } })
  assert.equal(batch.submit().body.n, 3)
  const zero = await configured("codex/gpt-image-2", "image", { parameters: { input_references: { type: "range", min: 0, max: 0 } } })
  assert.throws(() => zero.submit({}, [image]), /数量/)
})

test("Ark generations respect per-model duration, resolution and media limits", async () => {
  const ark = await configured("volcengine-ark/doubao-seedance-2-5-260628", "video")
  const audio = { dataUrl: "data:audio/wav;base64,AA==" }
  const { body } = ark.submit({ duration: "10", seed: 0, watermark: false, generate_audio: false, resolution: "4k",
    reference_video_url: "asset://clip" }, [image], { audios: Array(10).fill(audio) })
  assert.equal(body.seconds, "10")
  assert.equal(body.seed, 0)
  assert.equal(body.watermark, false)
  assert.equal(body.generate_audio, false)
  assert.equal(body.content.length, 11)
  assert.deepEqual(body.reference_images, [image.dataUrl])
  assert.throws(() => ark.submit({ image_mode: "first-last-frame" }, [image], { audios: [audio] }), /混用/)
  assert.equal(ark.submit({ duration: "30" }, Array(16).fill(image)).body.seconds, "30")
  const flash = await configured("volcengine-ark/doubao-seedance-2-5-flash-261115", "video")
  assert.throws(() => flash.submit({ resolution: "1080p" }), /不支持参数/)
  assert.throws(() => flash.submit({}, Array(11).fill(image)), /数量/)
  const mini = await configured("volcengine-ark/doubao-seedance-2-0-mini-260615", "video")
  assert.throws(() => mini.submit({ duration: "16" }), /不支持参数/)
  assert.throws(() => mini.submit({}, [], { audios: [audio] }), /搭配/)
  assert.equal(mini.submit({ duration: "-1" }).body.seconds, "-1")
  const sound = await configured("volcengine-ark/doubao-seed-audio-1-5-261128", "video")
  assert.equal(sound.capability.ark, undefined)
})

test("Volcengine Agent Plan Seed models share the verified Ark profiles", async () => {
  const routes = [
    ["volcengine/doubao-seedream-5.5", "volcengine-ark/doubao-seedream-5-5-261028", "image"],
    ["volcengine/doubao-seedream-5-0-pro", "volcengine-ark/doubao-seedream-5-0-pro-260628", "image"],
    ["volcengine/doubao-seedream-5-0-flash", "volcengine-ark/doubao-seedream-5-0-flash-260915", "image"],
    ["volcengine/doubao-seedance-2.5", "volcengine-ark/doubao-seedance-2-5-260628", "video"],
    ["volcengine/doubao-seedance-2.5-flash", "volcengine-ark/doubao-seedance-2-5-flash-261115", "video"],
    ["volcengine/doubao-seedance-2.0", "volcengine-ark/doubao-seedance-2-0-260128", "video"],
    ["volcengine/doubao-seedance-2.0-fast", "volcengine-ark/doubao-seedance-2-0-fast-260128", "video"],
    ["volcengine/doubao-seedance-2.0-mini", "volcengine-ark/doubao-seedance-2-0-mini-260615", "video"],
  ]
  for (const [plan, ark, type] of routes) {
    assert.deepEqual(mediaCapability({ ref: plan, type, images: true }), mediaCapability({ ref: ark, type, images: true }))
  }
  const seedream = await configured("volcengine/doubao-seedream-5.5", "image")
  const imageSpec = mediaSpec(seedream.capability)
  assert.deepEqual(imageSpec.references.image, { min: 0, max: 10 })
  assert.deepEqual(imageSpec.params.find((parameter) => parameter.key === "resolution").enum, ["自动", "1K", "1.5K", "2K", "4K"])
  assert.ok(imageSpec.params.some((parameter) => parameter.key === "watermark"))
  const edit = seedream.submit({ resolution: "1.5K", aspect_ratio: "16:9", background: "transparent", output_format: "png", watermark: false }, [image])
  assert.equal(edit.path, "/images/edits")
  assert.deepEqual(edit.body.images, [{ image_url: image.dataUrl }])
  assert.equal(edit.body.size, "2048x1152")
  assert.equal(edit.body.background, "transparent")
  assert.equal(edit.body.output_format, "png")
  assert.equal(edit.body.watermark, false)
  const wide = seedream.submit({ resolution: "4K", aspect_ratio: "16:9" }, [image])
  assert.equal(wide.body.size, "3840x2160")
  assert.equal(wide.body.resolution, undefined)
  const proSpec = mediaSpec((await configured("volcengine/doubao-seedream-5-0-pro", "image")).capability)
  assert.deepEqual(proSpec.params.find((parameter) => parameter.key === "resolution").enum, ["自动", "1K", "1.5K", "2K"])
  const seedance = await configured("volcengine/doubao-seedance-2.5", "video")
  const audio = { dataUrl: "data:audio/wav;base64,AA==" }
  const { body } = seedance.submit({ duration: "10", resolution: "1080p", generate_audio: true, watermark: false }, [image], { audios: [audio] })
  assert.equal(body.seconds, "10")
  assert.equal(body.resolution, "1080p")
  assert.equal(body.generate_audio, true)
  assert.deepEqual(body.content, [{ type: "audio_url", audio_url: { url: audio.dataUrl }, role: "reference_audio" }])
  assert.deepEqual(body.reference_images, [image.dataUrl])
  assert.deepEqual(mediaSpec(seedance.capability).references.audio, { min: 0, max: 10 })
  const flash = await configured("volcengine/doubao-seedance-2.5-flash", "video")
  assert.throws(() => flash.submit({ resolution: "1080p" }), /不支持参数/)
})

test("HappyWan sends supported Token Plan fields and leaves smart duration to Bailian", async () => {
  const model = "bailian-token-plan/happywan"
  const { capability, submit } = await configured(model, "video", { images: false })
  const spec = mediaSpec(capability)
  assert.deepEqual(spec.prompt, { use: "required", maxLength: 25000 })
  assert.equal(spec.references.image.max, 10)
  const defaults = Object.fromEntries(spec.params.filter(p => p.default !== undefined).map(p => [p.key, p.default]))
  assert.equal(defaults.duration, "自动")
  assert.deepEqual(submit(defaults).body, { model, prompt: "test", audio: true })
  for (let i = 2; i <= 45; i++) assert.equal(submit({ duration: String(i) }).body.seconds, String(i))
  for (const duration of ["-1", "1", "46", "2.5"]) assert.throws(() => submit({ duration }), /不支持参数/)
  for (const output_format of ["mp4", "mov"]) {
    const { body } = submit({ duration: "45", aspect_ratio: "21:9", resolution: "1080P", output_format, generate_audio: false, watermark: false })
    assert.deepEqual(body, { model, prompt: "test", ratio: "21:9", resolution: "1080P", output_format, seconds: "45", audio: false, watermark: false })
  }
  assert.throws(() => submit({ seed: 0 }), /不支持参数/)
  assert.throws(() => submit({ output_format: "gif" }), /不支持参数/)
  assert.throws(() => submit({}, [image], { prompt: " " }), /提示词/)
  assert.equal(submit({}, [], { prompt: "图".repeat(25000) }).body.prompt.length, 25000)
  assert.throws(() => submit({}, [], { prompt: "图".repeat(25001) }), /长度/)
  for (const kind of ["audios", "videos"]) assert.throws(() => submit({}, [], { [kind]: [{}] }), /参考媒体/)
})

test("explicit frame mode requires an image while automatic text-to-video stays available", async () => {
  for (const ref of ["bailian-token-plan/happywan", "xiaoyunque/Seedance_2.5"]) {
    const { submit } = await configured(ref, "video", { mediaRequest: { reference_modes: ["first-last-frame", "reference"] } })
    assert.throws(() => submit({ image_mode: "first-last-frame" }), /首帧|首尾帧/)
    assert.equal(submit({ image_mode: "自动" }).body.prompt, "test")
    assert.equal(submit({ image_mode: "first-last-frame" }, [image]).body.input_reference, image.dataUrl)
  }
})

test("HappyWan caps vendor and manual reference limits at the DashScope gateway limit", async (t) => {
  const ref = "bailian-token-plan/happywan"
  const remote = `remote-magpie/${ref}`
  const full = { input_references: { type: "range", min: 0, max: 50 } }
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { id: ref, kind: "video", supported_parameters: full }, { id: remote, kind: "video" },
  ] }))
  const rows = await discoverMedia({ baseURL: "http://localhost" }, { mediaParameters: { [remote]: full } })
  for (const row of rows) {
    const { capability, submit } = await configured(row.ref, "video", row)
    assert.equal(capability.sourceReferences.max, 50)
    assert.equal(mediaSpec(capability).references.image.max, 10)
    assert.equal(submit({}, Array(10).fill(image)).body.reference_images.length, 10)
    assert.throws(() => submit({}, Array(11).fill(image)), /数量/)
  }
  const narrow = await configured(ref, "video", { parameters: { input_references: { type: "range", min: 0, max: 3 } } })
  assert.equal(narrow.capability.references.max, 3)
  assert.throws(() => mediaCapability({ type: "video", ref, parameters: { input_references: { type: "range", min: 11, max: 50 } } }), /exceed/)
})

test("HappyWan keeps first, last, ordered frames and subject references distinct", async () => {
  const { submit } = await configured("bailian-token-plan/happywan", "video")
  const last = { dataUrl: "data:image/png;base64,AQ==" }
  assert.equal(submit({}, [image]).body.input_reference, image.dataUrl)
  const tail = submit({ image_mode: "last-frame" }, [last]).body
  assert.equal(tail.input_reference, undefined)
  assert.equal(tail.last_frame, last.dataUrl)
  assert.equal(tail.reference_task_type, undefined)
  const frames = submit({ image_mode: "first-last-frame" }, [image, last]).body
  assert.equal(frames.input_reference, image.dataUrl)
  assert.equal(frames.last_frame, last.dataUrl)
  assert.equal(frames.reference_images, undefined)
  const subject = submit({ image_mode: "reference" }, [image]).body
  assert.equal(subject.reference_task_type, "reference")
  assert.deepEqual(subject.reference_images, [image.dataUrl])
  assert.equal(submit({}, Array(10).fill(image)).body.reference_images.length, 10)
  assert.throws(() => submit({}, Array(11).fill(image)), /数量/)
  assert.throws(() => submit({ image_mode: "last-frame" }, [image, last]), /尾帧模式/)
  assert.throws(() => submit({ image_mode: "first-last-frame" }, Array(3).fill(image)), /首尾帧/)
  assert.throws(() => submit({ image_mode: "reference" }), /主体参考/)
})

test("Bailian and WorkBuddy choose their own reference and audio fields", async () => {
  const horse = "bailian-token-plan/happyhorse-1.1-"
  const t2v = await configured(horse + "t2v", "video")
  assert.throws(() => t2v.submit({}, [image]), /数量/)
  assert.equal(t2v.submit({ aspect_ratio: "4:5" }).body.ratio, "4:5")
  const i2v = await configured(horse + "i2v", "video")
  assert.throws(() => i2v.submit(), /数量/)
  assert.throws(() => i2v.submit({ aspect_ratio: "16:9" }, [image]), /不支持参数/)
  assert.equal(i2v.submit({}, [image]).body.input_reference, image.dataUrl)
  const r2v = await configured(horse + "r2v", "video")
  assert.throws(() => r2v.submit(), /数量/)
  assert.deepEqual(r2v.submit({}, [image]).body.reference_images, [image.dataUrl])
  assert.throws(() => r2v.submit({}, Array(10).fill(image)), /数量/)
  const wan = await configured("bailian-token-plan/wan3.0-video", "video")
  assert.equal(wan.submit({ duration: "30", generate_audio: false, seed: 0 }).body.audio, false)
  const kling = await configured("remote-magpie/workbuddy/kling-video-v3", "video")
  const { body } = kling.submit({ aspect_ratio: "9:16", duration: "3", generate_audio: false, negative_prompt: "blur" })
  assert.equal(body.aspect_ratio, "9:16")
  assert.equal(body.enable_audio, false)
  assert.equal(body.negative_prompt, "blur")
  assert.throws(() => kling.submit({ aspect_ratio: "9:16" }, [image]), /自动/)
  const h3 = await configured("remote-magpie/workbuddy/minimax-video-h3", "video")
  assert.throws(() => h3.submit({ generate_audio: false }), /不支持参数/)
})

test("Xiaoyunque counts alone enable mixed references without enabling edit or extend", async () => {
  const { submit, capability } = await configured("xiaoyunque/seedance2.0_vision", "video", {
    sourceCapabilities: { video_total_limit: 3, audio_total_limit: 3, creation_mode_config: { modes: [] } },
    mediaRequest: { reference_modes: ["first-last-frame", "reference"] },
  })
  const videos = Array(3).fill({ dataUrl: "data:video/mp4;base64,AA==" })
  const audios = Array(3).fill({ dataUrl: "data:audio/wav;base64,AQ==" })
  assert.equal(mediaSpec(capability).references.audio.max, 3)
  const { body } = submit({}, [image], { videos, audios })
  assert.equal(body.reference_videos.length, 3)
  assert.equal(body.reference_audios.length, 3)
  assert.deepEqual(body.reference_images, [image.dataUrl])
  assert.throws(() => submit({}, [], { videos: [...videos, videos[0]] }), /最多/)
  assert.throws(() => submit({ task_type: "edit" }, [], { videos: [videos[0]] }), /不支持参数/)
})

test("Xiaoyunque applies enabled creation policies and counts mixed references", async () => {
  const video = { dataUrl: "data:video/mp4;base64,AQ==" }
  const audio = { dataUrl: "data:audio/wav;base64,Ag==" }
  const options = { mediaRequest: { reference_modes: ["first-last-frame", "reference"] },
    parameters: { seconds: { type: "range", min: 4, max: 30, default: 10 }, aspect_ratio: { type: "enum", values: ["adaptive", "16:9"], default: "adaptive" } },
    sourceCapabilities: { video_total_limit: 2, audio_total_limit: 1, total_limit: 3,
      parameter_config: { dimensions: [{ key: "seed", option_list: [{ value: "fixed" }] }] },
      creation_mode_config: { modes: [{ key: "reference_generation" }, { key: "first_last_frame" },
        { key: "video_edit", ratio_policy: { value_mode: "smart" }, duration_policy: "smart_disabled" },
        { key: "video_extend", ratio_policy: { value_mode: "smart" } }] } } }
  const { submit } = await configured("xiaoyunque/Seedance_2.5", "video", options)
  const mixed = submit({ seed: 0 }, [image], { videos: [video], audios: [audio] }).body
  assert.deepEqual(mixed.reference_images, [image.dataUrl])
  assert.deepEqual(mixed.reference_videos, [video.dataUrl])
  assert.deepEqual(mixed.reference_audios, [audio.dataUrl])
  assert.equal(mixed.seed, 0)
  assert.throws(() => submit({}, [image], { videos: [video, video], audios: [audio] }), /总数/)
  assert.throws(() => submit({ task_type: "edit" }), /一条/)
  const edit = submit({ task_type: "edit", duration: "10" }, [], { videos: [video] }).body
  assert.equal(edit.seconds, undefined)
  assert.equal(edit.size, undefined)
  assert.equal(edit.task_type, "edit")
  assert.throws(() => submit({ task_type: "edit", duration: "15" }, [], { videos: [video] }), /时长/)
  assert.equal(submit({ task_type: "extend", duration: "15" }, [], { videos: [video] }).body.seconds, "15")
  options.sourceCapabilities.supports_seed = false
  options.sourceCapabilities.creation_mode_config.modes[2].enabled = false
  const draft = await configured("xiaoyunque/Seedance_2.5_draft", "video", options)
  assert.throws(() => draft.submit({ seed: 1 }), /不支持参数/)
  assert.throws(() => draft.submit({ task_type: "edit" }, [], { videos: [video] }), /不支持参数/)
  assert.throws(() => draft.submit({ draft_task_id: " example " }), /确认/)
})

test("API-key H3 media uses the native gateway mappings", async () => {
  const highspeed = await configured("minimax/MiniMax-H3-Highspeed", "video")
  assert.equal(highspeed.submit({ resolution: "768P" }).body.resolution, "768P")
  assert.throws(() => highspeed.submit({ resolution: "2K" }), /不支持参数/)
  const h3 = await configured("minimax-cn/MiniMax-H3", "video")
  assert.equal(h3.submit({ resolution: "2K" }).body.resolution, "2K")
  assert.equal(h3.submit({ resolution: "2K" }).body.size, undefined)
  const lite = await configured("minimax/MiniMax-H3-Lite", "video")
  const tail = lite.submit({ image_mode: "last-frame", resolution: "480P" }, [image]).body
  assert.equal(tail.resolution, "480P")
  assert.equal(tail.input_reference, undefined)
  assert.equal(tail.last_frame, image.dataUrl)
  const max = await configured("minimax/MiniMax-H3-Max", "video")
  assert.deepEqual(max.submit({ prompt_expansion_mode: "quality" }, [image, image, image]).body.extra,
    { prompt_expansion_mode: "quality" })
  assert.throws(() => max.submit({ prompt_expansion_mode: "balance" }), /不支持参数/)
  const h3Image = await configured("minimax/MiniMax-H3-Image-Highspeed", "image")
  assert.equal(h3Image.submit({ resolution: "2K" }).body.size, "2K")
  const request = h3Image.submit({ ratio: "16:9", resolution: "4K", output_format: "webp" }, Array(16).fill(image))
  const [width, height] = request.body.size.split("x").map(Number)
  assert.equal(width / height, 16 / 9)
  assert.ok(width * height > 16000000 && width * height < 20000000)
  assert.equal(request.body.output_format, "webp")
  assert.equal(request.body.images.length, 16)
  const legacy = await configured("minimax/image-01", "image")
  assert.deepEqual(legacy.submit({ seed: 0, prompt_optimizer: false, aigc_watermark: true }).body, {
    model: "minimax/image-01", prompt: "test", seed: 0, prompt_optimizer: false, aigc_watermark: true, n: 1, response_format: "b64_json",
  })
  const relay = await configured("remote-magpie/minimax/image-01", "image")
  assert.throws(() => relay.submit({ seed: 0 }), /不支持参数/)
})

test("declared image batches and complexity reach Magpie and retain output MIME", async () => {
  const { capability, adapter, submit } = await configured("vendor/image", "image", {
    mediaRequest: { outputs_per_task: 2 },
    parameters: { complexity: { type: "enum", values: ["low", "high"], description: "Inference complexity" } },
  })
  assert.equal(mediaSpec(capability).params[0].description, "Inference complexity")
  assert.equal(submit({ complexity: "high" }).body.complexity, "high")
  assert.equal(submit().body.n, 2)
  const inline = { b64_json: "AA==", mime_type: "image/webp" }
  const response = adapter.parseSubmit({ body: { data: [inline, { url: "https://fixture.invalid/image" }] } }, { type: "image" })
  assert.deepEqual(response.outputs[0], { base64: "AA==", mime: "image/webp" })
  assert.match(adapter.parseSubmit({ body: { data: [inline] } }, { type: "image" }).error, /2 were expected/)
})

test("Ark declarations use the video gateway for promptless and multimodal requests", async () => {
  const { capability, submit } = await configured("ark/seedance", "video", {
    mediaRequest: { video: "ark", prompt: "optional", reference_modes: ["reference"] },
    parameters: {
      seconds: { type: "enum", values: [-1, 5, 10] },
      watermark: { type: "boolean" }, seed: { type: "range", min: -1, max: 10, default: 0 },
      input_references: { type: "range", min: 0, max: 9 },
      input_audios: { type: "range", min: 0, max: 3 },
      reference_video_url: { type: "string" },
    },
  })
  assert.deepEqual(mediaSpec(capability).prompt, { use: "optional" })
  assert.deepEqual(mediaSpec(capability).references.audio, { min: 0, max: 3 })
  const audio = { dataUrl: "data:audio/wav;base64,AA==" }
  const request = submit({ duration: "-1", watermark: false, reference_video_url: "asset://video-id" },
    [image], { prompt: "", audios: [audio] })
  assert.deepEqual(request.body, {
    model: "ark/seedance", prompt: "", seconds: "-1", seed: 0, watermark: false,
    reference_images: [image.dataUrl],
    content: [
      { type: "audio_url", audio_url: { url: audio.dataUrl }, role: "reference_audio" },
      { type: "video_url", video_url: { url: "asset://video-id" }, role: "reference_video" },
    ],
  })
  assert.throws(() => submit({}, [], { prompt: "" }), /提示词或提供/)
  assert.throws(() => submit({ reference_video_url: "file:///video.mp4" }), /公网/)
  assert.throws(() => submit({}, [], { audios: Array(4).fill(audio) }), /参考音频数量/)
})

test("known image settings use gateway fields, automatic omits overrides and supports sixteen references", async () => {
  const { submit, capability } = await configured("minimax-code/MiniMax-Image", "image")
  assert.equal(mediaSpec(capability).references.image.max, 16)
  const defaults = submit({ ratio: "自动", resolution: "自动" })
  assert.equal(defaults.body.size, undefined)
  assert.equal(defaults.body.quality, undefined)
  const edit = submit({ ratio: "16:9", resolution: "2K" }, Array(16).fill(image))
  assert.equal(edit.body.size, "16:9")
  assert.equal(edit.body.quality, "medium")
  assert.equal(edit.body.images.length, 16)
  assert.throws(() => submit({}, Array(17).fill(image)), /数量/)
  assert.throws(() => submit({ resolution: "8K" }), /不支持参数/)
})

test("source reference budgets remain intact while Design applies its own limit", async () => {
  for (const type of ["image", "video"]) {
    const parameters = { input_references: { type: "range", min: 0, max: 30 } }
    const { capability, submit } = await configured(`unrelated/${type}-model`, type, {
      parameters,
      ...(type === "video" ? { mediaRequest: { reference_modes: ["reference"] } } : {}),
    })
    assert.deepEqual(capability.sourceReferences, { min: 0, max: 30 })
    assert.deepEqual(parameters.input_references, { type: "range", min: 0, max: 30 })
    assert.deepEqual(mediaSpec(capability).references.image, { min: 0, max: 16 })
    const request = submit({}, Array(16).fill(image))
    assert.equal((request.body.images ?? request.body.reference_images).length, 16)
    assert.throws(() => submit({}, Array(17).fill(image)), /数量/)
  }
  assert.throws(() => mediaCapability({ ref: "unrelated/edit", type: "image",
    parameters: { input_references: { type: "range", min: 17, max: 30 } } }), /reference requirements/)
})

test("Hailuo exposes only legal duration-resolution pairs and rejects stale parameters", async () => {
  const { submit, capability } = await configured("minimax-code/MiniMax-Hailuo-2.3", "video")
  assert.deepEqual(capability.params[0].enum, ["自动", "768P", "1080P"])
  assert.equal(submit({ resolution: "1080P", duration: "6" }).body.size, "1080P")
  assert.equal(submit({ resolution: "1080P", duration: "6" }).body.seconds, "6")
  assert.throws(() => submit({ resolution: "1080P", duration: "10" }), /只支持 6/)
  assert.throws(() => submit({ preset: "1080P · 6秒" }), /不支持参数/)
  assert.throws(() => submit({}, [image, image]), /数量/)
})

test("H3 automatically selects first frame or subjects, Max selects ordered frames", async () => {
  const h3 = await configured("minimax-code/MiniMax-H3", "video")
  assert.equal(h3.submit({}, [image]).body.input_reference, image.dataUrl)
  assert.equal(h3.submit({}, [image, image]).body.reference_images.length, 2)
  assert.equal(h3.submit({ referenceMode: "首尾帧" }, [image, image]).body.last_frame, image.dataUrl)
  assert.equal(h3.submit({ referenceMode: "首尾帧" }, [image]).body.input_reference, image.dataUrl)
  assert.throws(() => h3.submit({ referenceMode: "主体参考" }), /需要参考图/)
  assert.throws(() => h3.submit({ ratio: "16:9" }, [image]), /自动沿用/)
  assert.equal(h3.submit({ seconds: 4, resolution: "2K" }).body.size, "2K")
  assert.throws(() => h3.submit({ seconds: 3 }), /不支持参数/)
  assert.throws(() => h3.submit({ seconds: 6.5 }), /不支持参数/)
  const max = await configured("minimax-code/MiniMax-H3-Max", "video")
  assert.equal(max.submit({}, [image, image]).body.last_frame, image.dataUrl)
  assert.throws(() => max.submit({ referenceMode: "主体参考" }, [image]), /不支持参数/)
})

test("Grok uses pixel size transport and guards duration and reference combinations", async () => {
  const original = await configured("grok/grok-imagine-video", "video")
  assert.equal(original.submit({ ratio: "9:16", resolution: "720p" }).body.size, "720x1280")
  assert.equal(original.submit({}, [image, image]).body.reference_images.length, 2)
  assert.throws(() => original.submit({ seconds: 11 }, [image, image]), /最多支持 10/)
  assert.throws(() => original.submit({ resolution: "1080p" }), /不支持参数/)
  const newer = await configured("remote-magpie/grok/grok-imagine-video-1.5", "video", { owner: "remote-magpie" })
  assert.equal(newer.submit({ ratio: "16:9", resolution: "1080p", seconds: 15 }).body.size, "1920x1080")
  assert.throws(() => newer.submit({ resolution: "1080p", ratio: "16:9" }, [image, image]), /最高支持 720p/)
  assert.throws(() => newer.submit({ resolution: "720p" }, [image]), /同时选择比例/)
  assert.throws(() => newer.submit({}, Array(15).fill(image)), /数量/)
})

test("discovery modalities win over vendor references and aliases do not inherit guessed profiles", async () => {
  const qwen = await configured("qwen-cn/qwen-image-3.0-pro", "image", { images: false })
  assert.equal(qwen.submit({ aspect_ratio: "16:9" }).body.size, "1664x928")
  assert.throws(() => qwen.submit({ size: "16:9" }), /不支持参数/)
  assert.throws(() => qwen.submit({}, [image]), /数量/)
  const unknown = await configured("remote-magpie/auto/gpt-image-2", "image", { owner: "remote-magpie" })
  assert.equal(unknown.capability.source, "unknown")
  assert.equal(unknown.submit().body.size, undefined)
  const gemini = await configured("rightimage/gemini-nano-banana-2.1", "image")
  assert.equal(gemini.capability.params.length, 0)
  assert.throws(() => gemini.submit({ size: "2048x1152" }), /不支持参数/)
})

test("Magpie parameter enums and limits override verified defaults", async () => {
  const { capability, submit } = await configured("minimax-code/MiniMax-Image", "image", {
    parameters: { aspect_ratio: { type: "enum", values: ["1:1"] }, resolution: { type: "enum", values: ["2K"] },
      input_references: { type: "range", min: 0, max: 3 } },
  })
  assert.equal(capability.source, "magpie")
  assert.throws(() => submit({ ratio: "16:9" }), /不支持参数/)
  assert.equal(submit({ resolution: "2K" }).body.quality, "medium")
  assert.throws(() => submit({}, Array(4).fill(image)), /数量/)
  const custom = await configured("custom/video", "video", { parameters: { seconds: { type: "enum", values: [4, 8] } } })
  assert.equal(custom.submit({ seconds: 8 }).body.seconds, "8")
  assert.throws(() => custom.submit({ seconds: 6 }), /不支持参数/)
  assert.throws(() => mediaCapability({ ref: "custom/image", type: "image", parameters: { size: { type: "enum", values: [] } } }), /schema/)
  const automatic = await configured("grok/grok-imagine-video", "video", {
    parameters: { aspect_ratio: { type: "enum", values: ["auto", "16:9"] } },
  })
  assert.equal(automatic.submit({ ratio: "auto", resolution: "720p" }).body.size, "1280x720")
  assert.throws(() => mediaCapability({ ref: "grok/grok-imagine-video", type: "video",
    parameters: { aspect_ratio: { type: "enum", values: ["0:0"] } } }), /aspect ratio/)
})

test("OpenRouter discovery uses only gateway metadata and projects only faithful options", async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls++
    assert.equal(url, "http://127.0.0.1:8000/v1/models")
    assert.equal(options.headers.Authorization, "Bearer fixture-key")
    return Response.json({ data: [{ id: "openrouter/bytedance-seed/seedream-5-5", kind: "image",
      modalities: { input: ["text", "image"], output: ["image"] }, supported_parameters: {
      aspect_ratio: { type: "enum", values: ["16:9", "4:5", "1:1", "auto"] },
      resolution: { type: "enum", values: ["1K", "1.5K", "2K"] }, input_references: { type: "range", min: 0, max: 6 },
    } }] })
  }
  try {
    const [model] = await discoverMedia({ baseURL: "http://127.0.0.1:8000/v1", key: "fixture-key" })
    const capability = mediaCapability(model)
    assert.equal(capability.references.max, 6)
    assert.equal(capability.source, "magpie")
    assert.deepEqual(capability.params.map((parameter) => parameter.key), ["aspect_ratio", "resolution"])
    assert.deepEqual(capability.params[1].enum, ["自动", "2K"])
    assert.equal(calls, 1)
  } finally { globalThis.fetch = original }
})

test("OpenRouter metadata preserves source limits above the bridge budget", () => {
  const model = { ref: "openrouter/unrelated/image", type: "image",
    parameters: { input_references: { type: "range", min: 0, max: 24 } } }
  const capability = mediaCapability(model)
  assert.equal(capability.sourceReferences.max, 24)
  assert.equal(capability.references.max, 16)
})

test("OpenRouter chat image routes expose ratios without ineffective pixel resolution presets", async () => {
  for (const upstream of ["google/gemini-3-pro-image-preview", "openai/gpt-5-image", "vendor/new-image"]) {
    const { capability, submit } = await configured(`openrouter/${upstream}`, "image", {
      owner: "openrouter", parameters: { aspect_ratio: { type: "enum", values: ["16:9", "1:1"] },
        resolution: { type: "enum", values: ["2K"] } },
    })
    assert.deepEqual(capability.params[0].enum, ["自动", "16:9", "1:1"])
    assert.equal(submit({ aspect_ratio: "16:9" }).body.size, "16:9")
    assert.throws(() => submit({ aspect_ratio: "16:9", resolution: "2K" }), /不支持参数/)
  }
})

test("video count metadata cannot promise reference modes the adapter cannot submit", async () => {
  const parameters = { input_references: { type: "range", min: 0, max: 4 } }
  const unknown = await configured("custom/video", "video", { parameters })
  assert.deepEqual(mediaSpec(unknown.capability).references.image, { min: 0, max: 1 })
  assert.equal(unknown.submit({}, [image]).body.input_reference, image.dataUrl)
  assert.throws(() => unknown.submit({}, [image, image]), /数量/)
  const known = await configured("minimax-code/MiniMax-H3-Max", "video", { images: false, parameters })
  assert.equal(known.capability.references.max, 2)
  assert.equal(known.submit({}, [image, image]).body.last_frame, image.dataUrl)
  assert.throws(() => mediaCapability({ ref: "custom/video", type: "video", images: true,
    parameters: { input_references: { type: "range", min: 2, max: 4 } } }), /verified gateway mapping/)
})

test("explicit source video modes enable portable references without model-name profiles", async () => {
  const { capability, submit } = await configured("another-vendor/future-video", "video", {
    mediaRequest: { reference_modes: ["first-last-frame", "reference"], frame_ratio: "auto" },
    parameters: { input_references: { type: "range", min: 0, max: 12 },
      seconds: { type: "range", min: 4, max: 30 },
      resolution: { type: "enum", values: ["480p", "720p", "1080p", "4k"] } },
  })
  assert.equal(capability.references.max, 12)
  assert.equal(submit({ duration: "30", resolution: "4k" }, Array(12).fill(image)).body.reference_images.length, 12)
  const frames = submit({ image_mode: "first-last-frame" }, [image, image])
  assert.equal(frames.body.last_frame, image.dataUrl)
  assert.throws(() => submit({ aspect_ratio: "16:9", image_mode: "first-last-frame" }, [image]), /不支持参数|自动沿用/)
  const unavailable = await configured("different/video", "video", {
    mediaRequest: { reference_modes: [] },
    parameters: { input_references: { type: "range", min: 0, max: 0 } },
  })
  assert.equal(unavailable.capability.references.max, 0)
  assert.throws(() => submit({}, Array(13).fill(image)), /数量/)
  assert.throws(() => mediaCapability({ ref: "bad/video", type: "video",
    mediaRequest: { reference_modes: ["video-edit"] } }), /mapping/)
})

test("source effort labels remain separate from resolution and use the verified quality field", async () => {
  const { capability, submit } = await configured("portable/new-image", "image", {
    mediaRequest: { size: "aspect-resolution" },
    parameters: {
      resolution: { type: "enum", values: ["1K", "2K", "4K"] },
      quality: { type: "enum", values: ["low", "medium", "high", "xhigh", "max"], title: "推理强度" },
    },
  })
  assert.equal(capability.params.find((parameter) => parameter.key === "quality").title, "推理强度")
  assert.equal(submit({ resolution: "4K", quality: "max" }).body.size, "auto@4K")
  assert.equal(submit({ resolution: "4K", quality: "max" }).body.quality, "max")
  assert.equal(submit().body.quality, undefined)
})

test("declared defaults configure native controls and automatic requests without model-name matching", async () => {
  const { capability, submit } = await configured("new-source/renamed-image", "image", {
    mediaRequest: { size: "aspect-resolution" },
    parameters: {
      aspect_ratio: { type: "enum", values: ["16:9", "1:1"], default: "16:9" },
      resolution: { type: "enum", values: ["1K", "2K"], default: "2K" },
      quality: { type: "enum", values: ["low", "high"], default: "low" },
    },
  })
  assert.equal(capability.params.find((parameter) => parameter.key === "resolution").default, "2K")
  assert.equal(submit().body.size, "16:9@2K")
  assert.equal(submit({ aspect_ratio: "自动", resolution: "自动" }).body.size, "16:9@2K")
  assert.equal(submit({ resolution: "1K", quality: "high" }).body.quality, "high")
  assert.throws(() => mediaCapability({ ref: "new/image", type: "image", parameters: {
    quality: { type: "enum", values: ["low"], default: "high" },
  } }), /default/)
  const video = await configured("new-source/renamed-video", "video", {
    mediaRequest: { reference_modes: ["first-last-frame", "reference"], frame_ratio: "auto" },
    parameters: {
      aspect_ratio: { type: "enum", values: ["adaptive", "16:9"], default: "adaptive" },
      seconds: { type: "range", min: 4, max: 30, step: 2, default: 10 },
      input_references: { type: "range", min: 0, max: 6 },
    },
  })
  assert.equal(video.capability.params.find((parameter) => parameter.key === "duration").default, "10")
  assert.equal(video.submit().body.size, "adaptive")
  assert.equal(video.submit().body.seconds, "10")
  assert.equal(video.submit({}, [image]).body.size, undefined)
  assert.throws(() => video.submit({ duration: "5" }), /不支持参数/)
  const adaptive = await configured("renamed/adaptive-image", "image", {
    mediaRequest: { size: "aspect-resolution" },
    parameters: {
      aspect_ratio: { type: "enum", values: ["adaptive", "16:9"], default: "adaptive" },
      resolution: { type: "enum", values: ["1.5K", "2K"], default: "2K" },
    },
  })
  assert.equal(adaptive.submit().body.size, "auto@2K")
  const framed = await configured("renamed/framed-video", "video", {
    mediaRequest: { reference_modes: ["first-last-frame"], frame_ratio: "auto" },
    parameters: { aspect_ratio: { type: "enum", values: ["16:9"], default: "16:9" },
      input_references: { type: "range", min: 0, max: 2 } },
  })
  assert.equal(framed.capability.params.find((parameter) => parameter.key === "aspect_ratio").default, "自动")
  assert.equal(framed.submit().body.size, "16:9")
  assert.equal(framed.submit({}, [image]).body.size, undefined)
  assert.throws(() => framed.submit({ aspect_ratio: "16:9" }, [image]), /自动沿用/)
})

test("native source conditions and combinations reject invalid requests inside Design", async () => {
  const sourceCapabilities = { parameter_config: {
    dimensions: [
      { key: "resolution", default_value: "2K" },
      { key: "effort", active_when_any: [{ resolution: ["2K"] }] },
    ],
    need_available_combinations: true,
    combination_dimension_keys: ["resolution", "effort"],
    available_combinations: [
      { option_values: { resolution: "1k", effort: "low" } },
      { option_values: { resolution: "2k", effort: "high" } },
      { option_values: { resolution: "2k", effort: "low" }, disabled: true },
    ],
  } }
  const { submit } = await configured("arbitrary/image", "image", {
    sourceCapabilities, mediaRequest: { size: "aspect-resolution" },
    parameters: {
      resolution: { type: "enum", values: ["1K", "2K"], default: "2K" },
      quality: { type: "enum", values: ["low", "high"] },
    },
  })
  assert.equal(submit({ quality: "high" }).body.size, "auto@2K")
  assert.throws(() => submit({ resolution: "1K", quality: "high" }), /不适用/)
  assert.throws(() => submit({ resolution: "2K", quality: "low" }), /组合/)
  assert.equal(submit({ resolution: "1K" }).body.size, "auto@1K")
  const ratios = await configured("arbitrary/conditional-ratio", "image", {
    sourceCapabilities: { parameter_config: {
      dimensions: [{ key: "effort", active_when_any: [{ ratio: [2] }] }],
      need_available_combinations: true, combination_dimension_keys: ["ratio", "effort"],
      available_combinations: [{ option_values: { ratio: 2, effort: "HIGH" } }],
    } },
    mediaRequest: { size: "aspect-resolution" },
    parameters: {
      aspect_ratio: { type: "enum", values: ["1:1", "16:9"] },
      quality: { type: "enum", values: ["high"] },
    },
  })
  assert.equal(ratios.submit({ aspect_ratio: "16:9", quality: "high" }).body.size, "16:9@auto")
  assert.throws(() => ratios.submit({ aspect_ratio: "1:1", quality: "high" }), /不适用/)
  assert.equal(ratios.submit({ quality: "high" }).body.quality, "high")
  const limited = await configured("arbitrary/video", "video", {
    mediaRequest: { reference_modes: ["reference"] },
    parameters: { input_references: { type: "range", min: 0, max: 12 } },
    sourceCapabilities: { total_limit: 3 },
  })
  assert.equal(mediaSpec(limited.capability).references.image.max, 3)
  assert.deepEqual(limited.capability.sourceReferences, { min: 0, max: 12 })
  assert.throws(() => limited.submit({}, Array(4).fill(image)), /数量/)
})

test("invalid defaults and source constraints stop synchronization before installing adapters", async () => {
  for (const extra of [
    { parameters: { seconds: { type: "range", min: 4, max: 12, step: 2, default: 5 } } },
    { sourceCapabilities: { parameter_config: { dimensions: {} } } },
    { sourceCapabilities: { parameter_config: { need_available_combinations: true } } },
    { sourceCapabilities: { total_limit: -1 } },
  ]) {
    assert.throws(() => mediaCapability({ ref: "unrelated/video", type: "video", ...extra }), /Invalid/)
  }
  const pixel = await configured("arbitrary/pixel-default", "image", {
    parameters: { size: { type: "enum", values: ["1024x1024", "1536x1024"], default: "1536x1024" } },
  })
  assert.equal(pixel.submit().body.size, "1536x1024")
  assert.equal(pixel.capability.params.find((parameter) => parameter.key === "resolution").default, "1.5K")
  const unspecified = mediaCapability({ ref: "arbitrary/image", type: "image",
    sourceCapabilities: { total_limit: null },
    parameters: { input_references: { type: "range", min: 0, max: 6 } } })
  assert.equal(unspecified.references.max, 6)
})

test("declared image output formats use the existing gateway field without forwarding unmapped options", async () => {
  const { capability, submit } = await configured("arbitrary/formatted-image", "image", {
    parameters: {
      output_format: { type: "enum", values: ["png", "webp", "jpeg"], default: "png" },
      edit_precision: { type: "enum", values: ["low", "high"] },
    },
  })
  assert.equal(capability.params.find((parameter) => parameter.key === "output_format").title, "输出格式")
  assert.equal(submit().body.output_format, "png")
  assert.equal(submit({ output_format: "webp" }).body.output_format, "webp")
  assert.equal(submit().body.response_format, "b64_json")
  assert.throws(() => submit({ output_format: "gif" }), /不支持参数/)
  assert.throws(() => submit({ edit_precision: "high" }), /不支持参数/)
})

test("reference schemas survive incomplete modalities independently of provider or model names", async () => {
  const model = await configured("renamed-source/new-image-model", "image", {
    images: false, parameters: { input_references: { type: "range", min: 0, max: 4 } },
  })
  assert.equal(model.capability.references.max, 4)
  const request = model.submit({}, Array(4).fill(image))
  assert.equal(request.path, "/images/edits")
  assert.deepEqual(request.body.images, Array(4).fill({ image_url: image.dataUrl }))
  assert.throws(() => model.submit({}, Array(5).fill(image)), /数量/)
  const disabled = await configured("renamed-source/new-image-model", "image", {
    images: false, parameters: { input_references: { type: "range", min: 0, max: 0 } },
  })
  assert.throws(() => disabled.submit({}, [image]), /数量/)
  const unknown = await configured("unverified/gpt-image-2.6-flare", "image", { images: false })
  assert.equal(unknown.capability.references.max, 0)
  const metadata = await configured("custom/image", "image", {
    images: false, parameters: { input_references: { type: "range", min: 1, max: 4 } },
  })
  assert.equal(metadata.submit({}, Array(4).fill(image)).body.images.length, 4)
})

test("Gemini source models preserve four references through the standard Magpie image API", async () => {
  const model = { ref: "existing-provider/image-model",
    requestModel: "replacement-provider/new-image-model", type: "image", images: false,
    parameters: { input_references: { type: "range", min: 0, max: 4 } } }
  const capability = { ...mediaCapability(model), requestModel: model.requestModel }
  const generated = source.replace("const capability = null", () => `const capability = ${JSON.stringify(capability)}`)
  const adapter = await import(`data:text/javascript;base64,${Buffer.from(generated).toString("base64")}`)
  const images = Array.from({ length: 4 }, (_, index) => ({ dataUrl: `data:image/png;base64,fixture${index}` }))
  const request = adapter.buildSubmit({ type: "image", model: model.ref, prompt: "test", params: {}, images })
  assert.equal(request.path, "/images/edits")
  assert.equal(request.body.model, model.requestModel)
  assert.deepEqual(request.body.images, images.map((image) => ({ image_url: image.dataUrl })))
  assert.deepEqual(adapter.parseSubmit({ body: { data: [{ b64_json: "AA==" }] } }, {}),
    { outputs: [{ base64: "AA==" }] })
})

test("native canvas keys and exact pixel choices work for unrelated models without empty controls", async () => {
  const unknown = await configured("another-provider/new-image", "image")
  assert.deepEqual(unknown.capability.params, [])
  const pixel = await configured("another-provider/new-image", "image", {
    parameters: { size: { type: "enum", values: ["1024x1024", "2048x2048", "1664x928"] } },
  })
  assert.deepEqual(pixel.capability.params.map((parameter) => parameter.key), ["aspect_ratio", "resolution"])
  assert.deepEqual(pixel.capability.params[1].enum, ["自动", "1K", "1.5K", "2K"])
  assert.equal(pixel.submit({ aspect_ratio: "16:9" }).body.size, "1664x928")
  assert.equal(pixel.submit({ aspect_ratio: "1:1", resolution: "2K" }).body.size, "2048x2048")
  assert.throws(() => pixel.submit({ aspect_ratio: "16:9", resolution: "1K" }), /组合/)
  const collision = await configured("another-provider/collision-image", "image", {
    parameters: { size: { type: "enum", values: ["1536x1024", "1584x1056"] } },
  })
  assert.deepEqual(collision.capability.params[1].enum, ["自动", "1.5K (1536x1024)", "1.5K (1584x1056)"])
  for (const size of ["1536x1024", "1584x1056"]) {
    assert.equal(collision.submit({ aspect_ratio: "3:2", resolution: `1.5K (${size})` }).body.size, size)
  }
  const custom = await configured("unrelated-source/new-image", "image", {
    mediaRequest: { size: "aspect-resolution" },
    parameters: { aspect_ratio: { type: "enum", values: ["16:9", "1:1"] },
      resolution: { type: "enum", values: ["1.5K", "3K"] } },
  })
  assert.equal(custom.submit({ aspect_ratio: "16:9", resolution: "1.5K" }).body.size, "16:9@1.5K")
  assert.equal(custom.submit({ resolution: "3K" }).body.size, "auto@3K")
  assert.equal(custom.submit().body.size, undefined)
  const video = await configured("unrelated-source/new-video", "video", {
    parameters: { seconds: { type: "range", min: 4, max: 12, step: 2 },
      resolution: { type: "enum", values: ["720p", "4k"] } },
  })
  assert.deepEqual(video.capability.params.find((parameter) => parameter.key === "duration").enum, ["4", "6", "8", "10", "12"])
  assert.equal(video.submit({ duration: "8", resolution: "4k" }).body.seconds, "8")
  assert.equal(video.submit({ duration: "8", resolution: "4k" }).body.resolution, "4k")
  assert.throws(() => video.submit({ duration: "7" }), /不支持参数/)
})

test("pixel tiers retain small and intermediate sizes and require an explicit ratio", async () => {
  const sizes = ["512x512", "1024x1024", "1200x1200", "3072x3072", "3840x2160", "2048x2048", "2048x1152"]
  const pixel = await configured("unrelated-provider/pixel-image", "image", {
    parameters: { size: { type: "enum", values: sizes } },
  })
  assert.deepEqual(pixel.capability.params[1].enum,
    ["自动", "0.5K", "1K (1024x1024)", "1K (1200x1200)", "2K", "3K", "4K"])
  assert.equal(pixel.submit({ aspect_ratio: "1:1", resolution: "0.5K" }).body.size, "512x512")
  assert.equal(pixel.submit({ aspect_ratio: "1:1", resolution: "3K" }).body.size, "3072x3072")
  assert.equal(pixel.submit({ aspect_ratio: "16:9", resolution: "4K" }).body.size, "3840x2160")
  for (const size of ["1024x1024", "1200x1200"]) {
    assert.equal(pixel.submit({ aspect_ratio: "1:1", resolution: `1K (${size})` }).body.size, size)
  }
  assert.throws(() => pixel.submit({ aspect_ratio: "自动", resolution: "2K" }), /同时选择比例/)
  assert.throws(() => pixel.submit({ resolution: "2K" }, [image]), /同时选择比例/)
  assert.equal(pixel.submit().body.size, undefined)
  assert.equal(pixel.submit({}, [image]).body.size, undefined)
  assert.equal(pixel.submit({ aspect_ratio: "16:9" }).body.size, "3840x2160")
  assert.deepEqual(Object.values(pixel.capability.pixelSizes).flatMap(Object.values).sort(), [...sizes].sort())
})

test("remote and direct OpenRouter use source declarations without external discovery", async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url) => {
    calls++
    assert.equal(url, "http://127.0.0.1:8000/v1/models")
    return Response.json({ data: ["openrouter/new-vendor/new-image",
      "remote-magpie/openrouter/new-vendor/new-image", "openrouter/unknown/image"].map((id) => ({
      id, kind: "image", modalities: { output: ["image"] },
      supported_parameters: id === "openrouter/unknown/image" ? undefined :
        { input_references: { type: "range", min: 0, max: 2 } },
    })) })
  }
  try {
    const declarations = { supported_parameters: {
      aspect_ratio: { type: "enum", values: ["1:1", "4:5", "16:9"] },
      resolution: { type: "enum", values: ["2K", "4K"] },
      input_references: { type: "range", min: 0, max: 10 },
    } }
    const models = await discoverMedia({ baseURL: "http://127.0.0.1:8000/v1", key: "fixture-key" }, {}, {
      openrouter: { models: { "new-vendor/new-image": declarations } },
      "remote-magpie": { models: { "openrouter/new-vendor/new-image": declarations } },
    })
    assert.equal(calls, 1)
    const unknown = models.pop()
    assert.equal(unknown.parameters, undefined)
    assert.deepEqual(mediaCapability(unknown).params, [])
    for (const model of models) {
      const { capability, submit } = await configured(model.ref, "image", model)
      assert.equal(capability.references.max, 2)
      assert.equal(submit({ aspect_ratio: "16:9", resolution: "4K" }).body.size, "4096x2304")
      assert.throws(() => submit({ aspect_ratio: "4:5", resolution: "2K" }), /无法同时传递/)
      assert.throws(() => submit({ resolution: "2K" }), /同时选择比例/)
    }
  } finally { globalThis.fetch = original }
})

test("declared quality, background and sound reach generic routes without inventing built-in model options", async () => {
  const imageSettings = {
    quality: { type: "enum", values: ["low", "medium", "high", "xhigh", "max"] },
    background: { type: "enum", values: ["auto", "transparent", "opaque"] },
  }
  const custom = await configured("new-source/future-image", "image", { parameters: imageSettings })
  assert.deepEqual(custom.capability.params.map((parameter) => parameter.title), ["画质", "背景"])
  assert.equal(custom.submit({ quality: "xhigh", background: "transparent" }).body.quality, "xhigh")
  assert.equal(custom.submit({ quality: "max", background: "opaque" }, [image]).body.background, "opaque")
  assert.equal(custom.submit({ background: "自动", quality: "自动" }).body.background, undefined)
  assert.throws(() => custom.submit({ quality: "extreme" }), /不支持参数/)
  const composite = await configured("new-source/combined-image", "image", {
    mediaRequest: { size: "aspect-resolution" },
    parameters: { ...imageSettings, resolution: { type: "enum", values: ["2K"] } },
  })
  assert.equal(composite.submit({ resolution: "2K", quality: "high" }).body.size, "auto@2K")
  assert.equal(composite.submit({ resolution: "2K", quality: "high" }).body.quality, "high")
  const native = await configured("minimax-code/MiniMax-Image", "image", { parameters: imageSettings })
  assert.ok(!native.capability.params.some((parameter) => ["quality", "background"].includes(parameter.key)))
  assert.equal(native.submit({ resolution: "2K" }).body.quality, "medium")
  const video = await configured("new-source/future-video", "video", {
    parameters: { generate_audio: { type: "boolean", default: true } },
  })
  assert.deepEqual(video.capability.params[0], { key: "generate_audio", title: "声音", type: "boolean", default: true })
  assert.equal(video.submit({ generate_audio: false }).body.generate_audio, false)
  assert.equal(video.submit({ generate_audio: true }).body.generate_audio, true)
  assert.throws(() => video.submit({ generate_audio: "false" }), /不支持参数/)
  assert.throws(() => mediaCapability({ ref: "unknown/video", type: "video",
    parameters: { generate_audio: { type: "boolean", default: "true" } } }), /schema/)
  const undeclared = await configured("new-source/other-video", "video")
  assert.throws(() => undeclared.submit({ generate_audio: true }), /不支持参数/)
})

test("duration string enums require positive whole seconds before building native controls", async () => {
  const video = await configured("unknown/new-video", "video", {
    parameters: { seconds: { type: "enum", values: ["4", "8"] } },
  })
  assert.equal(video.submit({ duration: "8" }).body.seconds, "8")
  for (const values of [["later"], ["0"], ["4.5"], ["4", "auto"]]) {
    assert.throws(() => mediaCapability({ ref: "unknown/new-video", type: "video",
      parameters: { seconds: { type: "enum", values } } }), /schema/)
  }
})
