import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"
import { mediaCapability, mediaSpec } from "./media-capabilities.mjs"
import { parsePoll, parseSubmit } from "./media.adapter.js"

const adapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
const image = { dataUrl: "data:image/png;base64,AA==" }
const choices = (...values) => ({ type: "enum", values })
const count = (min, max) => ({ type: "range", min, max })
async function model(ref, type, parameters, extra) {
  const cap = mediaCapability({ ref, type, parameters, images: true, ...extra })
  const code = adapter.replace("const capability = null", () => `const capability = ${JSON.stringify(cap)}`)
  const { buildSubmit } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
  return { cap, param: key => cap.params.find(p => p.key === key), submit: (params = {}, images = []) =>
    buildSubmit({ type, model: ref, prompt: "test", params, images }).body }
}

test("MiniMax Code declarations narrow each model's native matrix", async () => {
  for (const [name, resolutions, min] of [["H3", ["768P", "2K"], 4], ["H3-Max", ["480P", "768P"], 5], ["Hailuo-2.3", ["768P", "1080P"], 6]]) {
    const { submit, param } = await model(`minimax-code/MiniMax-${name}`, "video", {
      resolution: choices("480P", "768P", "1080P", "2K"), seconds: count(1, 20) })
    assert.deepEqual(param("resolution").enum, ["自动", ...resolutions])
    assert.equal(param("duration").enum[0], String(min))
    assert.throws(() => submit({ duration: "20" }), /不支持/)
    if (min === 6) {
      assert.deepEqual(param("duration").enum, ["6", "10"])
      assert.throws(() => submit({ duration: "10", resolution: "1080P" }), /6/)
    } else assert.equal(submit({ duration: "15" }).seconds, "15")
  }
  const direct = await model("minimax/MiniMax-H3", "video", { resolution: choices("480P") })
  assert.equal(direct.submit({ resolution: "480P" }).resolution, "480P")
})

test("an explicit size is encoded once, with paired defaults and required size checks", async () => {
  for (const ref of ["openrouter/custom", "minimax/MiniMax-H3-Image", "ai-studio/gemini-3-pro-image", "minimax-code/MiniMax-Image"]) {
    const { submit } = await model(ref, "image", { size: { ...choices("1536x1024", "1584x1056"), required: true } })
    assert.throws(() => submit(), /尺寸/)
    const body = submit({ aspect_ratio: "3:2", resolution: "1.5K (1584x1056)" })
    assert.equal(body.size, "1584x1056")
    assert.equal(body.resolution, undefined)
    assert.equal(body.quality, undefined)
  }
  const { submit } = await model("fixture/new", "image", { size: { ...choices("1024x1024", "1536x1024"), default: "1024x1024" } })
  assert.equal(submit().size, "1024x1024")
  assert.equal(submit({ aspect_ratio: "3:2", resolution: "自动" }).size, "1536x1024")
})

test("OpenRouter filters unencodable tiers and validates original defaults", async () => {
  const resolution = { ...choices("1K", "2K"), default: "1K" }
  for (const aspect_ratio of [undefined, choices("8:1"), choices("1:1")]) {
    const { submit, param } = await model("openrouter/test", "image", { aspect_ratio, resolution }, { imageOnly: true })
    assert.equal(!!param("resolution"), aspect_ratio?.values[0] === "1:1")
    assert.equal(submit().size, undefined)
  }
  await assert.rejects(model("openrouter/test", "image", { resolution: { ...resolution, default: "8K" } }, { imageOnly: true }), /Invalid media default/)
  const { submit, param } = await model("openrouter/test", "image", {
    aspect_ratio: choices("1:1", "8:1"), resolution: { ...resolution, default: "2K" },
  }, { imageOnly: true })
  assert.equal(param("resolution").default, "自动")
  assert.equal(submit().size, undefined)
  assert.equal(submit({ aspect_ratio: "8:1", resolution: "自动" }).size, "8:1")
  assert.equal(submit({ aspect_ratio: "1:1" }).size, "2048x2048")
  assert.throws(() => submit({ aspect_ratio: "8:1", resolution: "2K" }), /无法同时/)
})

test("edit limits allocate a separate layer and clear incompatible implicit defaults", async () => {
  const { submit, cap } = await model("image-models/wavespeed/test", "image", {
    input_references: count(0, 5), aspect_ratio: { ...choices("1:1", "16:9"), default: "16:9" },
  }, { editCapabilities: { maxReferences: 1, mask: true, aspectRatios: ["1:1"], omitAspectRatioWithMask: true } })
  assert.equal(cap.references.max, 2)
  assert.equal(submit().size, "16:9")
  assert.equal(submit({}, [image]).size, undefined)
  assert.throws(() => submit({}, [image, image]), /数量/)
  assert.ok(submit({ edit_layer: "mask" }, [image, image]).mask)
  assert.throws(() => submit({ aspect_ratio: "16:9" }, [image]), /编辑模式/)
})

test("frame ratio and reference selection follow effective modes and image count", async () => {
  const aspect_ratio = { ...choices("16:9", "1:1"), default: "16:9" }
  for (const ref of ["minimax-code/MiniMax-H3", "vendor/frames"]) {
    const { submit, param } = await model(ref, "video", { aspect_ratio }, { mediaRequest: { frame_ratio: "auto" } })
    assert.equal(param("aspect_ratio").default, "自动")
    assert.ok(submit({ aspect_ratio: "自动" }, [image]).input_reference)
    assert.throws(() => submit({ aspect_ratio: "1:1" }, [image]), /自动/)
  }
  const frames = await model("vendor/frames", "video", { input_references: count(0, 2) }, {
    mediaRequest: { reference_modes: ["first-last-frame", "last-frame"] } })
  assert.ok(frames.submit({}, [image, image]).last_frame)
  const ref = await model("xiaoyunque/test", "video", { input_references: count(0, 2) }, {
    mediaRequest: { reference_modes: ["first-last-frame", "reference"] }, sourceCapabilities: { creation_mode_config: {
      modes: [{ key: "first_last_frame", enabled: false }, { key: "reference_generation", validation_policy: { required_video_count: 0 } }] } } })
  assert.deepEqual(ref.submit({}, [image]).reference_images, [image.dataUrl])
})

test("Ark combined limits include URL defaults and every material minimum", async () => {
  const extra = { mediaRequest: { video: "ark", reference_modes: ["reference"] }, sourceCapabilities: { total_limit: 1 } }
  const { submit } = await model("custom/ark", "video", { reference_video_url: { type: "string", default: "asset://fixture" } }, extra)
  assert.throws(() => submit({}, [image]), /总数/)
  assert.throws(() => submit({ reference_video_url: "https://example.invalid/file" }, [image]), /总数/)
  await assert.rejects(model("custom/ark", "video", { input_references: count(1, 1), input_audios: count(2, 2) },
    { ...extra, sourceCapabilities: { total_limit: 2 } }), /total limit/)
})

test("required voice and legacy MiniMax direct versus relay controls", async () => {
  const voice = await model("custom/speech", "speech", { voice: { type: "string" } })
  assert.throws(() => voice.submit(), /音色/)
  for (const prefix of ["", "remote-magpie/"]) {
    const { param } = await model("old/img", "image", { resolution: choices("1K", "480p"), seconds: count(1, 5) },
      { requestModel: prefix + "minimax/image-01" })
    for (const key of ["seed", "prompt_optimizer", "aigc_watermark"]) assert.equal(!!param(key), !prefix)
    assert.equal(param("duration"), undefined)
    assert.equal(param("resolution"), undefined)
  }
})

test("HTTP 200 structured errors and malformed image rows are intelligible", () => {
  const response = { status: 200, body: { detail: { message: "quota", code: "insufficient_quota" } } }
  assert.equal(parseSubmit(response, { type: "video" }).kind, "noQuota")
  assert.equal(parsePoll(response, {}).code, "insufficient_quota")
  assert.match(parseSubmit({ body: { data: [null] } }, { type: "image" }).error, /unreadable/)
})

test("Nano Banana 3 provider-specific generation and reference limits also apply on relays", async () => {
  for (const prefix of ["", "remote-magpie/"]) for (const channel of ["rightimage", "twelveai"]) {
    const ref = `${prefix}image-models/${channel}/gemini-nano-banana-3`
    const { submit, cap } = await model(ref, "image")
    const twelve = channel === "twelveai"
    assert.equal(cap.references.max, 14)
    assert.equal(submit({}, Array(14).fill(image)).images.length, 14)
    assert.throws(() => submit({}, Array(15).fill(image)), /参考图数量.*14/)
    const limited = await model(ref, "image", { input_references: count(0, 2) })
    assert.equal(limited.cap.references.max, 2)
    const tier = twelve ? "8K" : "4K"
    assert.equal(submit({ aspect_ratio: "1:8", resolution: tier }, [image]).size, `1:8@${tier}`)
    if (!twelve) assert.throws(() => submit({ resolution: "8K" }), /不支持/)
  }
})

test("Seedream 5.5 distinguishes original and default, limits remote controls and enforces image bytes", async () => {
  for (const prefix of ["", "remote-magpie/"]) {
    const { submit, cap, param } = await model(`${prefix}xiaoyunque/Seedream 5.5`, "image", { resolution: choices("2K", "3K") }, {
      mediaRequest: { size: "aspect-resolution" }, sourceCapabilities: { max_image_size: 18000000, parameter_config: {
        dimensions: [{ key: "ratio", default_value: "16:9", option_list: ["auto", "16:9", "3:4"].map(value => ({ value })) }],
        need_available_combinations: true, combination_dimension_keys: ["ratio", "resolution"], available_combinations: [
          { option_values: { ratio: "auto", resolution: "2K" } }, { option_values: { ratio: "16:9", resolution: "3K" } },
          { option_values: { ratio: "3:4", resolution: "3K" } } ],
      } } })
    assert.equal(mediaSpec(cap).references.maxMB * 1048576, 18000000)
    assert.equal(submit({ resolution: "3K" }).size, "16:9@3K")
    assert.equal(submit({ aspect_ratio: "3:4", resolution: "3K" }).size, "3:4@3K")
    assert.equal(param("aspect_ratio").enum.includes("原始比例"), !prefix)
    if (!prefix) {
      assert.equal(submit({ aspect_ratio: "原始比例", resolution: "2K" }).size, "adaptive@2K")
      assert.throws(() => submit({ aspect_ratio: "原始比例", resolution: "3K" }), /组合/)
    }
  }
})
