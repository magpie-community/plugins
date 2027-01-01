// Open Design 中国站 (opendesign.cn) model catalog, as this
// package ships it. Captured 2026-12-24 from two places:
//  - the public catalog https://opendesign.cn/models/ (24 text ids, 3 image,
//    7 video, 1 audio, 1 3D); the row's data-* attributes give names, input
//    kinds, context windows and the reasoning flag; each model detail page
//    gives the documented reasoning_effort levels.
//  - the real GET https://api.opendesign.cn/v1/models with a China-site
//    account key. That answered 34 rows for a free account: 24 text rows
//    (the 23 the public catalog lists, plus deepseek-v4.1-flash-1214) and
//    the 3 image and 7 video ids, with the gateway's own limits. The
//    gateway's numbers win for limits (context_length, max_completion_tokens).
//    The public catalog also lists minimax-m4 (text, not in the live list),
//    byteplus-tts-2 (audio) and tripo-3.0 (3D); live membership is what an
//    account's catalog is built from, so only the seeded models it lists plus
//    the unknown text row are served.
//
// The audio (byteplus-tts-2) and 3D (tripo-3.0) models the site lists do
// not appear in the account's /v1/models and are not wired by this plugin.
// The two sites do not share model tables: this file is China's own and
// is never read by the international provider (nor the other way round).

// Text models. context/output are the gateway's own limits as /v1/models
// reported them; `efforts` are the levels the China model page documents.
export const MODELS_CN = {
  "deepseek-v4-flash": { name: "DeepSeek V4 Flash", context: 1048000, output: 32000, efforts: ["low","medium","high","max"], reasoning: true },
  "deepseek-v4-pro": { name: "DeepSeek V4 Pro", context: 1048000, output: 32000, efforts: ["low","medium","high","max"], reasoning: true },
  "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash 1214", context: 1048000, output: 32000, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
  "deepseek-v4.1-flash-eco": { name: "DeepSeek V4.1 Flash Eco", context: 1048000, output: 128000, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
  "glm-5.2": { name: "GLM-5.2", context: 1048000, output: 32000, efforts: ["low","medium","high"], reasoning: true },
  "glm-5.3": { name: "GLM-5.3", context: 1048000, output: 32000, efforts: ["low","medium","high"], reasoning: true },
  "glm-5.3-flash": { name: "GLM-5.3 Flash", context: 1048000, output: 32000, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "glm-5.3-flashx": { name: "GLM-5.3 FlashX", context: 1000000, output: 32000, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "glm-5.4": { name: "GLM-5.4", context: 1048000, output: 32000, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "hy4": { name: "Hunyuan Hy4", context: 1048000, output: 64000, efforts: ["low","medium","high"], reasoning: true },
  "hy4-flash": { name: "Hunyuan Hy4 Flash", context: 1048000, output: 64000, efforts: ["low","medium","high"], reasoning: true },
  "hy4-preview": { name: "Hunyuan Hy4 Preview", context: 1048000, output: 32000, efforts: ["low","medium","high"], reasoning: true },
  "kimi-k2.7-code": { name: "Kimi K2.7 Code", context: 262000, output: 32000, input: ["image"], efforts: ["low","medium","high","max"], reasoning: true },
  "kimi-k3": { name: "Kimi K3", context: 1048000, output: 32000, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
  "kimi-k3.1-pro": { name: "Kimi K3.1 Pro", context: 1048000, output: 32000, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
  "mimo-v2.6-flash": { name: "MiMo V2.6 Flash", context: 1048000, output: 32000, input: ["image","audio","video"], efforts: ["low","medium","high"], reasoning: true },
  "mimo-v2.6-pro": { name: "MiMo V2.6 Pro", context: 1048000, output: 32000, input: ["image","audio","video"], efforts: ["low","medium","high"], reasoning: true },
  "minimax-m3": { name: "MiniMax M3", context: 1048000, output: 32000, efforts: ["low","medium","high"], reasoning: true },
  "minimax-m3.1-flash": { name: "MiniMax M3.1 Flash", context: 1000000, output: 32000, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "qwen3.7-max": { name: "Qwen3.7 Max", context: 1000000, output: 32000, efforts: ["none","low","medium","high"], reasoning: true },
  "qwen3.8-27b": { name: "Qwen3.8 27B", context: 1000000, output: 32000, input: ["image","video"], efforts: ["none","low","medium","high"], reasoning: true },
  "qwen3.8-max": { name: "Qwen3.8 Max", context: 1000000, output: 32000, input: ["image","video"], efforts: ["none","low","medium","high"], reasoning: true },
  "qwen4-max": { name: "Qwen4 Max", context: 1000000, output: 32000, input: ["image","video"], efforts: ["none","low","medium","high"], reasoning: true },
  "deepseek-v4.1-flash-1214": { name: "DeepSeek V4.1 Flash 1214 (dated)", context: 1048000, output: 32000, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
}

// Image models on the China media API (/api/v1/media/images/*). All three
// are Seedream: the international table's Nano Banana / GPT Image rows are
// not China models and are deliberately absent here. The China model pages
// document 1K / 1.5K / 2K, 8 aspect ratios, edits and up to 10 reference
// images for each of them. This first cut only answers text-to-image
// (see china.mjs imageConfigOf): the edit/upload flow is not wired yet, so
// those documented facts are not advertised to magpie.
const CN_IMAGE_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"];
const cnImage = (name) => Object.freeze({
  name,
  capabilities: Object.freeze({
    edits: true,
    max_input_images: 10,
    sizes: Object.freeze({ values: Object.freeze(["1K", "1.5K", "2K"]), default: "1K" }),
    ratios: Object.freeze(CN_IMAGE_RATIOS),
  }),
});
export const IMAGE_MODELS_CN = Object.freeze({
  "seedream-5.5": cnImage("Seedream 5.5"),
  "seedream-5.0-pro": cnImage("Seedream 5.0 Pro"),
  "seedream-5.0-flash": cnImage("Seedream 5.0 Flash"),
});

// Video models on the China media API (/api/v1/media/videos/tasks), with the
// ranges each China model page documents. This is China's own table: it has
// wan3.0-video (not an international row), Seedance 2.0 takes up to 5
// reference images, and MAGI-2 runs 4–30s here (the international table says
// 4–5s). Rows are keyed by the id the gateway lists. The China pages document
// reference images (images[].role) and omni_reference_task_type, but no
// reference-video field; this cut sends text-to-video only and refuses a
// request that carries references (see videoRequest).
const CN_VIDEO_RATIOS = ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
export const VIDEO_MODELS_CN = Object.freeze({
  "doubao-seedance-2-6-261215": { name: "Seedance 2.6", min: 4, max: 30, resolutions: ["720p", "1080p", "4K"], ratios: CN_VIDEO_RATIOS, images: 1 },
  "doubao-seedance-2-5-260628": { name: "Seedance 2.5", min: 4, max: 30, resolutions: ["480p", "720p", "1080p"], ratios: CN_VIDEO_RATIOS, images: 1 },
  "doubao-seedance-2-5-flash-261115": { name: "Seedance 2.5 Flash", min: 4, max: 30, resolutions: ["480p", "720p"], ratios: CN_VIDEO_RATIOS, images: 1 },
  "doubao-seedance-2-0-260128": { name: "Seedance 2.0", min: 4, max: 30, resolutions: ["480p", "720p", "1080p", "4k"], ratios: ["16:9", "9:16", "1:1"], images: 5 },
  "wan3.0-video": { name: "Wan 3.0", min: 2, max: 30, resolutions: ["480p", "720p", "1080p"], ratios: CN_VIDEO_RATIOS, images: 5 },
  "wan-2.7": { name: "Wan 2.7", min: 2, max: 15, resolutions: ["720p", "1080p"], ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"], images: 1 },
  "magi-2": { name: "MAGI-2", min: 4, max: 30, resolutions: ["1080p"], ratios: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"], images: 5 },
});
