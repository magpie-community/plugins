// The text models Open Design 中国站 (opendesign.cn) showed on 2026-12-24,
// as the seed before a China-site API key is entered. The ids, names,
// context windows, input modalities and data-reasoning flags come from
// the public catalog at https://opendesign.cn/models/ (its model rows' data-*
// attributes); the maximum outputs and the reasoning_effort levels come
// from each model's own detail page there. The 24 LLM rows are all this
// first cut lists: the site's image, video, audio and 3D models are not
// wired through this plugin yet.
//
// These are not measured against the China gateway: once an account has
// a key, provider.models reads GET https://api.opendesign.cn/v1/models
// and the seeded facts below fill in what that catalog leaves out.
export const MODELS_CN = {
  "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash 1214", context: 1048000, output: 393216, input: ["image"], efforts: ["low","medium","high","max"], reasoning: true },
  "deepseek-v4.1-flash-eco": { name: "DeepSeek V4.1 Flash Eco", context: 1048576, output: 393216, input: ["image"], efforts: ["low","medium","high","max"], reasoning: true },
  "deepseek-v4-pro": { name: "DeepSeek V4 Pro", context: 1048000, output: 393216, efforts: ["low","medium","high","max"], reasoning: true },
  "deepseek-v4-flash": { name: "DeepSeek V4 Flash", context: 1048576, output: 393216, efforts: ["low","medium","high","max"], reasoning: true },
  "glm-5.4": { name: "GLM-5.4", context: 1048000, output: 943718, efforts: ["low","medium","high"], reasoning: true },
  "glm-5.3": { name: "GLM-5.3", context: 1048000, output: 943718, efforts: ["low","medium","high"], reasoning: true },
  "glm-5.3-flash": { name: "GLM-5.3 Flash", context: 1048000, output: 943717, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "glm-5.3-flashx": { name: "GLM-5.3 FlashX", context: 1000000, output: 131072, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "glm-5.2": { name: "GLM-5.2", context: 1048000, output: 943718, efforts: ["low","medium","high"], reasoning: true },
  "kimi-k3.1-pro": { name: "Kimi K3.1 Pro", context: 1048576, output: 943718, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
  "kimi-k3": { name: "Kimi K3", context: 1048000, output: 943718, input: ["image","video"], efforts: ["low","medium","high","max"], reasoning: true },
  "kimi-k2.7-code": { name: "Kimi K2.7 Code", context: 262000, output: 235929, input: ["image"], efforts: ["low","medium","high","max"], reasoning: true },
  "qwen4-max": { name: "Qwen4 Max", context: 1000000, output: 131072, input: ["image","video"], efforts: ["none","low","medium","high"], reasoning: true },
  "qwen3.8-max": { name: "Qwen3.8 Max", context: 1000000, output: 131072, input: ["image","video"], efforts: ["none","low","medium","high"], reasoning: true },
  "qwen3.8-27b": { name: "Qwen3.8 27B", context: 1000000, output: 131072, input: ["image","video"], efforts: ["none","low","medium","high"], reasoning: true },
  "qwen3.7-max": { name: "Qwen3.7 Max", context: 1000000, output: 131072, efforts: ["none","low","medium","high"], reasoning: true },
  "hy4": { name: "Hunyuan Hy4", context: 1048576, output: 65536, input: ["image"], efforts: ["low","medium","high"], reasoning: true },
  "hy4-flash": { name: "Hunyuan Hy4 Flash", context: 1048576, output: 65536, input: ["image"], efforts: ["low","medium","high"], reasoning: true },
  "hy4-preview": { name: "Hunyuan Hy4 Preview", context: 1048576, output: 64000, efforts: ["low","medium","high"], reasoning: true },
  "mimo-v2.6-pro": { name: "MiMo V2.6 Pro", context: 1048576, output: 131072, input: ["image","audio","video"], efforts: ["low","medium","high"], reasoning: true },
  "mimo-v2.6-flash": { name: "MiMo V2.6 Flash", context: 1048576, output: 131072, input: ["image","audio","video"], efforts: ["low","medium","high"], reasoning: true },
  "minimax-m4": { name: "MiniMax M4", context: 1000000, output: 32000 },
  "minimax-m3.1-flash": { name: "MiniMax M3.1 Flash", context: 1000000, output: 524288, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
  "minimax-m3": { name: "MiniMax M3", context: 1048576, output: 512000, input: ["image","video"], efforts: ["low","medium","high"], reasoning: true },
}
