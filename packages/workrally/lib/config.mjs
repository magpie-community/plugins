// Constants for the WorkRally provider.
//
// WorkRally (workrally.qq.com) is a Tencent desktop creation suite. Its
// built-in chat models are reached through the app's own LLM proxy:
//
//   POST https://workrally.qq.com/api/llmproxy/chat/completions
//   Authorization: Bearer rally-proxy      (a fixed literal, not a secret)
//   Cookie: <the desktop sign-in cookies>  (the only thing that matters)
//   Channel: desktop
//   X-Client-Version: <desktop app version>
//
// Those values, the request body the proxy expects and the model catalogue
// below were read from the installed WorkRally desktop app (0.9.25,
// `resources/app.asar`). The wrapper the app puts around the standard
// OpenAI body is `venusWrapBody` in lib/request.mjs.

export const PROVIDER_ID = "workrally"
export const PROVIDER_NAME = "WorkRally"

export const ORIGIN = "https://workrally.qq.com"
export const LLM_PROXY_PATH = "/api/llmproxy"
export const CHAT_PATH = `${LLM_PROXY_PATH}/chat/completions`
export const MODELS_PATH = "/api/wuji/desktopModels"
export const USER_PATH = "/zenstudio/api/user"
export const LOGIN_PATH = "/ps-login?source=client"
export const LOGIN_CALLBACK = "/zenstudio/api/tviLoginCallback"

// The literal the desktop app sends in place of an API key.
export const PROXY_BEARER = "rally-proxy"

// Headers the desktop app adds to every /api request.
export const CLIENT_HEADERS = { channel: "desktop" }

// The billing identity the desktop app reports with each chat request.
export const AGENT_ID = "workrally-desktop"
export const AGENT_SOURCES = {
  main: "main",
  subagent: "subagent",
  unknown: "unknown",
  compact: "compact",
  taskTitle: "task_title",
  sampling: "sampling",
  guardian: "guardian",
  modelSwitch: "model_switch",
  llmCapability: "llm_capability",
  completeOnce: "complete_once",
  clearContext: "clear_context",
  conversationBranch: "conversation_branch",
  oneShot: "one_shot",
}

// Fallback catalogue: the desktop app's `builtin-models-store.json` as seen on
// a signed-out machine. `provider.models` replaces it with the live list once
// an account is signed in; this only exists so the provider has models before
// the first sign-in and when the live list cannot be read.
export const FALLBACK_MODELS = {
  "hy4-flash": {
    name: "Hy4-Flash",
    limit: { context: 1000000, output: 64000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    variants: { low: {}, high: {} },
    cost: { input: 0.5, output: 0 },
    tag: "WorkRally",
  },
  hy4: {
    name: "Hy4",
    limit: { context: 1000000, output: 64000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    variants: { low: {}, high: {} },
    cost: { input: 3, output: 0 },
    tag: "WorkRally",
  },
  "deepseek-v4.1-flash-official": {
    name: "DeepSeek-V4.1-Flash",
    limit: { context: 1000000, output: 128000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    variants: { low: {}, high: {}, max: {} },
    cost: { input: 2, output: 0 },
    tag: "WorkRally",
  },
  "doubao-seed-2-0-lite-260428": {
    name: "Doubao-Seed-2.0-lite",
    limit: { context: 256000, output: 128000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    cost: { input: 1.8, output: 0 },
    tag: "WorkRally",
  },
  "glm-5.3-flash-external": {
    name: "GLM-5.3-Flash",
    limit: { context: 1000000, output: 128000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    variants: { max: {}, high: {}, low: {} },
    cost: { input: 0.8, output: 0 },
    tag: "WorkRally",
  },
  "glm-5.3-external": {
    name: "GLM-5.3",
    limit: { context: 1000000, output: 128000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    variants: { max: {}, high: {}, low: {} },
    cost: { input: 8, output: 0 },
    tag: "WorkRally",
  },
  "minimax-m3-external": {
    name: "MiniMax-M3",
    limit: { context: 1000000, output: 128000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    cost: { input: 4.2, output: 0 },
    tag: "WorkRally",
  },
  "MiniMax-M4": {
    name: "MiniMax-M4",
    limit: { context: 1000000, output: 60000 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    cost: { input: 5, output: 0 },
    tag: "WorkRally",
  },
}

export const DEFAULT_MODEL_ID = "deepseek-v4.1-flash-official"

// Cookie names that mean "this browser is signed in to workrally.qq.com".
// Cookies that only exist once a WorkRally sign-in has completed. This list is
// what the login flow waits for and what marks a stored account as usable.
//
// `zaccesstoken` / `zuid` / `zdeviceid` are the ones workrally.qq.com really
// sets after the login callback: measured from a real sign-in, the callback
// response itself carries no Set-Cookie, and the front end writes these
// afterwards. The older Tencent-wide names are kept in case a build sets them.
export const SIGNED_IN_COOKIE_NAMES = [
  "zaccesstoken",
  "zuid",
  "zdeviceid",
  "zw.",
  "tk",
  "skey",
  "p_skey",
  "uin",
  "rv_",
  "uid_",
  "qquin",
]

// Timeouts (ms).
export const LOGIN_TIMEOUT_MS = 8 * 60_000
export const LOGIN_POLL_MS = 2_500
export const MODELS_CACHE_MS = 5 * 60_000
export const USER_CACHE_MS = 60_000