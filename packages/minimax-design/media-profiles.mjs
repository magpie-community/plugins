// Supplements for routes that Magpie lists without parameter declarations.
const choices = (...values) => ({ type: "enum", values })
const count = (max, min = 0) => ({ type: "range", min, max })
const flag = { type: "boolean" }
const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"]
const widescreen = choices(...ratios, "21:9")
const gemini = choices(...ratios, "4:5", "5:4", "21:9")
const banana = choices(...gemini.values, "1:4", "4:1", "1:8", "8:1")
const tiers = choices("1K", "2K", "4K")
const videoRatios = choices("21:9", "16:9", "4:3", "1:1", "3:4", "9:16")
const seed = count(2147483647)
// 火山 Agent Plan uses short model IDs; their parameters match the dated Ark models.
const arkPlanRoutes = new Map([
  ["volcengine/doubao-seedream-5.5", "volcengine-ark/doubao-seedream-5-5-261028"],
  ["volcengine/doubao-seedream-5-0-pro", "volcengine-ark/doubao-seedream-5-0-pro-260628"],
  ["volcengine/doubao-seedream-5-0-flash", "volcengine-ark/doubao-seedream-5-0-flash-260915"],
  ["volcengine/doubao-seedance-2.5", "volcengine-ark/doubao-seedance-2-5-260628"],
  ["volcengine/doubao-seedance-2.5-flash", "volcengine-ark/doubao-seedance-2-5-flash-261115"],
  ["volcengine/doubao-seedance-2.0", "volcengine-ark/doubao-seedance-2-0-260128"],
  ["volcengine/doubao-seedance-2.0-fast", "volcengine-ark/doubao-seedance-2-0-fast-260128"],
  ["volcengine/doubao-seedance-2.0-mini", "volcengine-ark/doubao-seedance-2-0-mini-260615"],
])
const gpt = {
  size: choices("1024x1024", "1536x1024", "1024x1536", "2048x1152", "1152x2048", "2048x2048", "3840x2160", "2160x3840"),
  quality: choices("low", "medium", "high"), output_format: choices("png", "jpeg", "webp"),
}
const recraft = { aspect_ratio: choices(...ratios, "2:1", "1:2", "5:4", "4:5"), input_references: count(0) }
const mai = { aspect_ratio: choices(...ratios), background: choices("opaque", "transparent"), input_references: count(5) }
const router = {
  "google/gemini-nano-banana-3": { aspect_ratio: banana, resolution: tiers, background: mai.background, input_references: count(14) },
  "google/gemini-nano-banana-2.1:batch": { aspect_ratio: banana, resolution: tiers },
  "google/gemini-3.1-flash-lite-image:batch": { aspect_ratio: gemini },
  "recraft/recraft-v2": recraft, "recraft/recraft-v4.1-flash-v2": recraft,
  "microsoft/mai-image-2.7": mai, "microsoft/mai-image-2.7-flash": mai,
  "black-forest-labs/flux-3-1-image": {
    aspect_ratio: choices(...recraft.aspect_ratio.values, "21:9", "9:21", "7:5", "5:7"), resolution: tiers,
    output_format: choices("jpeg", "png"), quality: choices("low", "high"), input_references: count(10),
  },
  "bytedance-seed/seedream-5-5": {
    aspect_ratio: choices(...recraft.aspect_ratio.values, "21:9", "9:21", "9:19.5", "19.5:9", "9:20", "20:9"),
    resolution: choices("1K", "2K"), output_format: choices("jpeg", "png"), background: mai.background, input_references: count(10),
  },
}

function imageProfile(route, direct) {
  if (route === "codex/gpt-image-2") return { parameters: { ...gpt, input_references: count(16) }, mask: true, markup: true }
  if (route === "rightapi-image-async/gpt-image-2") return { parameters: gpt }
  if (/^image-models\/twelveai\/gpt-image-2(?:\.[56]-(?:flare|sunburst))?$/.test(route)) {
    const latest = route.includes("2.6-")
    const parameters = { ...gpt, input_references: count(16) }
    if (latest) Object.assign(parameters, { quality: choices(...gpt.quality.values, "xhigh", "max"),
      background: mai.background, output_format: choices(...gpt.output_format.values, "gif") })
    return { parameters, mask: true, markup: latest }
  }
  if (["image-models/rightimage/gemini-nano-banana-3", "image-models/twelveai/gemini-nano-banana-3"].includes(route)) {
    const twelve = route.includes("/twelveai/")
    return { parameters: { aspect_ratio: banana, resolution: twelve ? choices(...tiers.values, "8K") : tiers,
      input_references: count(14) }, mediaRequest: { size: "aspect-resolution" } }
  }
  if (/^image-models\/(?:rightimage|twelveai)\/gemini-(?:3-pro-image(?:-preview)?|3\.1-flash(?:-lite)?-image(?:-preview)?|nano-banana-2\.1)$/.test(route)) {
    const parameters = { aspect_ratio: route.includes("banana") ? banana : gemini, input_references: count(14) }
    if (!route.includes("lite")) parameters.resolution = tiers
    return { parameters, mediaRequest: { size: "aspect-resolution" } }
  }
  if (/^ai-studio\/gemini-(?:nano-banana-2\.1|3\.1-flash(?:-lite)?-image|3-pro-image|2\.5-flash-image)$/.test(route)) {
    const legacy = route.includes("2.5-flash")
    const parameters = { aspect_ratio: gemini, input_references: count(legacy ? 3 : 14) }
    if (!legacy && !route.includes("lite")) parameters.resolution = tiers
    return { parameters, tier: true }
  }
  if (route.startsWith("openrouter/")) {
    const id = route.slice("openrouter/".length)
    if (Object.hasOwn(router, id)) return { parameters: router[id], tier: true }
    if (id === "tencent/hy-world-2.1-panorama") return { promptMax: 600, parameters: { input_references: count(0) } }
  }
  if (/^volcengine-ark\/doubao-seedream-(?:5-5-261028|5-0-flash-260915|5-0-pro-260628|4-0-20260415|5-0-260128)$/.test(route)) {
    const legacy = route.includes("-4-0-")
    const latest = route.includes("-5-5-")
    const parameters = { aspect_ratio: widescreen, resolution: legacy ? tiers : choices("1K", "1.5K", "2K", ...(latest ? ["4K"] : [])),
      input_references: count(legacy ? 14 : 10) }
    if (!legacy) parameters.output_format = choices("png", "jpeg")
    if (latest) parameters.background = mai.background
    if (direct) parameters.watermark = flag
    // Magpie accepts only whole tiers in resolution. Ark also accepts exact pixels in size.
    const halfTier = { "1:1": "1536x1536", "4:3": "1792x1344", "3:4": "1344x1792", "16:9": "2048x1152",
      "9:16": "1152x2048", "3:2": "1872x1248", "2:3": "1248x1872", "21:9": "2352x1008" }
    const pixelTiers = latest ? { "4K": { "16:9": "3840x2160", "9:16": "2160x3840" } } : undefined
    return { parameters, tier: true, halfTier: legacy ? undefined : halfTier, pixelTiers }
  }
  if (route === "workbuddy/hunyuan-image-alpha") return { parameters: { size: choices("1024x1024", "1280x720", "720x1280", "1152x864", "864x1152") } }
  if (["grok/grok-imagine-image", "grok/grok-imagine-image-quality"].includes(route)) {
    return { tier: true, parameters: { resolution: choices("1K", "2K"), input_references: count(route.endsWith("-quality") ? 5 : 3) } }
  }
}

function videoProfile(route) {
  if (/^volcengine-ark\/doubao-seedance-(?:2-5-flash-261115|2-5-260628|2-0-mini-260615|2-0-fast-260128|2-0-260128|1-0-pro-fast-251015)$/.test(route)) {
    const legacy = route.includes("-1-0-")
    const extended = route.includes("-2-5-")
    const flash = route.includes("-flash-")
    const parameters = { aspect_ratio: videoRatios, seed: count(2147483647, -1), watermark: flag }
    const mediaRequest = { video: "ark", prompt: "optional" }
    if (legacy) {
      Object.assign(parameters, { seconds: count(12, 2), resolution: choices("480p", "720p", "1080p"), input_references: count(1) })
      mediaRequest.reference_modes = ["first-frame"]
    } else {
      const [images, av] = extended ? [flash ? 10 : 30, flash ? 5 : 10] : [9, 3]
      Object.assign(parameters, {
        seconds: choices(-1, ...Array.from({ length: extended ? 27 : 12 }, (_, index) => index + 4)),
        resolution: /-(?:mini|fast|flash)-/.test(route) ? choices("480p", "720p") : choices("480p", "720p", "1080p", "4k"),
        generate_audio: flag, input_references: count(images),
        input_audios: count(av), reference_video_url: { type: "string" },
      })
      mediaRequest.reference_modes = ["first-last-frame", "reference"]
    }
    return { parameters, mediaRequest, audioNeedsVisual: !extended }
  }
  if (/^bailian-token-plan\/(?:wan3\.0-video|happywan|happyhorse-1\.1-[tir]2v)$/.test(route)) {
    const horse = route.includes("happyhorse")
    const first = route.endsWith("-i2v")
    const parameters = { resolution: choices("480P", "720P", "1080P"), watermark: flag }
    const mediaRequest = {}
    const videoFields = { ratio: "ratio", audio: "audio" }
    if (route.endsWith("/happywan")) {
      Object.assign(parameters, { seconds: { ...count(45, 2), default: "auto" }, aspect_ratio: videoRatios,
        generate_audio: { ...flag, default: true }, output_format: choices("mp4", "mov"), input_references: count(10) })
      mediaRequest.reference_modes = ["first-last-frame", "last-frame", "reference"]
      return { parameters, mediaRequest, videoFields, promptMax: 25000, happywan: true }
    }
    parameters.seed = seed
    if (horse) {
      parameters.seconds = count(15, 3)
      if (!first) parameters.aspect_ratio = choices(...videoRatios.values, "4:5", "5:4", "9:21")
      if (first) {
        parameters.input_references = count(1, 1)
        mediaRequest.reference_modes = ["first-frame"]
      } else if (route.endsWith("-r2v")) {
        parameters.input_references = count(9, 1)
        mediaRequest.reference_modes = ["reference"]
      } else {
        parameters.input_references = count(0)
        mediaRequest.reference_modes = []
      }
    } else {
      parameters.seconds = count(30, 2)
      parameters.aspect_ratio = videoRatios
      parameters.generate_audio = flag
      parameters.input_references = count(10)
      mediaRequest.reference_modes = ["first-last-frame", "reference"]
    }
    return { parameters, mediaRequest, videoFields }
  }
  if (["workbuddy/kling-video-v3", "workbuddy/minimax-video-h3"].includes(route)) {
    const kling = route.endsWith("kling-video-v3")
    const parameters = { aspect_ratio: kling ? choices("16:9", "9:16", "1:1") : videoRatios,
      resolution: kling ? choices("720P", "1080P", "4K") : choices("768P", "2K"),
      seconds: count(15, kling ? 3 : 4), input_references: count(2), negative_prompt: { type: "string" } }
    if (kling) parameters.generate_audio = flag
    return { parameters, promptMax: kling ? 2500 : 2000, videoFields: { ratio: "aspect_ratio", audio: "enable_audio" },
      mediaRequest: { reference_modes: ["first-last-frame"], frame_ratio: "auto" } }
  }
}

export function mediaProfile(type, route, direct) {
  route = arkPlanRoutes.get(route) ?? route
  if (type === "image") return imageProfile(route, direct)
  if (type === "video") return videoProfile(route)
}
