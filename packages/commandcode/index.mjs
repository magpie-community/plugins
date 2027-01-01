// Command Code's plans (commandcode.ai) as an OpenCode provider plugin.
//
// An account is a Command Code API key. It is got the way Command Code's
// CLI gets one (Studio approves a key for this machine and posts it to a
// callback on 127.0.0.1), taken from the CLI's own sign-in
// (~/.commandcode/auth.json, read only), or pasted from Studio's keys page.
// A key doesn't expire: there is nothing to refresh.
//
// Every plan but Go is served on the Provider API: chat completions and
// Responses at /provider/v1, Anthropic's Messages at /provider/v1/messages,
// the key in Authorization and x-api-key. Go's key has no Provider API: it
// is only taken where the CLI itself asks, POST /v1/generate, in the
// CLI's own format (command-code 1.100.3), which the fetch here writes from
// the chat completion OpenCode sends and turns back into one.
//
// Zero Data Retention (commandcode.ai/docs/resources/zdr) is asked for as
// the CLI asks it: x-cmd-zdr: 1 on every request for a reply, the Provider
// API's and /v1/generate's alike (command-code's buildCommandAuthHeaders
// on CMD_ZDR=1: 1.84.0's bundle, and 1.74.1 as captured). It is on when the user turns on the provider's "Zero Data
// Retention" switch in magpie, or when CMD_ZDR is "1" in the environment,
// as for the CLI.
import { breakRefLoops, refWork } from "./ref-loops.mjs"
import { createServer, STATUS_CODES } from "node:http"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"

const ID = "commandcode-plan"
const API = "https://api.commandcode.ai"
const STUDIO = "https://commandcode.ai"
const BASE = API + "/provider/v1"
const CLI_VERSION = "1.100.3"
const MAX_TOKENS = 64000 // the CLI's max_tokens when none is asked
// MAX_OUTPUT is the most max_tokens Command Code takes at /v1/generate,
// for any model: more is refused, the whole request with it ("Too big:
// expected number to be <=200000 at params.max_tokens") — magpie's
// CommandCodeMaxOutput
const MAX_OUTPUT = 200_000
// TypeSafe's System One, as the CLI asks it (command-code 1.100.3:
// SYSTEM_ONE_ROUTE "/provider/v1/systemone", SYSTEM_ONE_MODELS
// ["typesafe/jev"]): a decision model, which answers typed questions
// ({state, questions}) with probabilities and holds no conversation. Its
// list (/provider/v1/models) doesn't name it. SYSTEM_ONE_CLI is the CLI
// whose request this is, sent as its x-command-code-version.
const JEV = "typesafe/jev"
const SYSTEM_ONE = BASE + "/systemone"
const SYSTEM_ONE_CLI = "1.100.3"
// the CLI's resolveSystemOneModel table
const JEV_NAMES = { jev: JEV, "jev-latest": JEV, [JEV]: JEV, "typesafe-ai/jev": JEV }
const JEV_MODEL = { id: JEV, name: "Jev", context: 0, decides: true }
const ORIGINS = ["https://commandcode.ai", "https://staging.commandcode.ai"]
const SIGN_IN_TIMEOUT = 10 * 60 * 1000

const CHAT = "@ai-sdk/openai-compatible"
const MESSAGES = "@ai-sdk/anthropic"
const RESPONSES = "@ai-sdk/openai" // the Responses API, which magpie speaks to it on

// SEARCH_TOOL are the models the Provider API runs a client's web search
// tool for, by the path of the API they run it on: Command Code passes the
// tool on to the model's vendor, and 12 of its 87 models searched in
// M3chD09's run of every model (yetone/magpie#1590), its Claude models on
// /messages alone and the rest on /responses alone; the others take the
// tool and don't search, or have it stripped. magpie sends a search to a
// model marked searchTool as the client sent it, on that API, and runs its
// own search for every other model (plugins#1836).
const SEARCH_TOOL = {
  "claude-sonnet-5-5": "/messages",
  "claude-haiku-5-5": "/messages",
  "gpt-6-luna": "/responses",
  "gpt-5.6-sol": "/responses",
  "gpt-5.6-luna": "/responses",
  "meta/muse-spark-1.2": "/responses",
  "meta/muse-spark-1.2-contributor": "/responses",
  "meta/muse-spark-1.3": "/responses",
  "meta/muse-spark-1.3-contributor": "/responses",
  "xai/grok-4.5": "/responses",
  "xai/grok-4.6": "/responses",
  "xai/grok-4.7": "/responses",
}
const NPM_OF = { "/chat/completions": CHAT, "/responses": RESPONSES, "/messages": MESSAGES }

// ---- models -------------------------------------------------------------------

// THINK_OFF are the models the Provider API turns thinking off for at
// reasoning_effort "off" (CHENJIAMIAN, magpie-community/plugins#334, on a
// GOAT key: 0 reasoning tokens on each, where "none" is refused as no
// option and thinking {"type":"disabled"} is ignored). Others, DeepSeek V4
// Flash Fast and Kimi K3 among them, refuse "off" ("does not support
// reasoning_effort \"off\""). Each is offered magpie's off level, none,
// beside the levels magpie gave it before (DeepSeek's: low, high, max),
// and none or "off" asked of it is sent as "off" (providerBody). Go's
// /v1/generate is not known to take "off": its levels stay the CLI's.
const THINK_OFF = new Set([
  "deepseek/deepseek-v4-pro", "deepseek/deepseek-v4-flash", "deepseek/deepseek-v4-flash-vision-exp",
  "deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash-fast",
])
const OFF_EFFORTS = ["none", "low", "high", "max"]

// REASONING_BACK are the models the Provider API wants each earlier
// assistant message's reasoning back from, in reasoning_content, on every
// turn, not only a tool call's: Reflection's Beam (reflection/beam:free)
// answers the second turn of a chat whose first reply has none 400
// "Missing required parameter: 'messages[1].reasoning_content'", the
// history another model made too, and takes it with something there
// (EDwinpzy on magpie's Discord, 0.1.2717). Its list says nothing of it,
// so any other model the Provider API asks the same of (REASONING_ASKED)
// is asked once more with it filled, and remembered (reasoningAsked).
const REASONING_BACK = /^reflection\/beam(?:[:-]|$)/i
const REASONING_ASKED = /\breasoning_content\b[^"]{0,80}\b(?:missing|required|must be (?:passed|provided|included))|\b(?:missing|required)\b[^"]{0,80}\breasoning_content\b/i
// NO_THOUGHT is the reasoning a message with none goes with: a turn
// another model made, or one whose thinking the client kept nothing of.
// Not blank: what is required may be read as missing when it is only
// whitespace, and a period says nothing to the model.
const NO_THOUGHT = "."
const reasoningAsked = new Set()
const wantsReasoning = (model) => REASONING_BACK.test(String(model ?? "")) || reasoningAsked.has(String(model ?? ""))

// withReasoningBack is messages with each assistant message's reasoning
// in reasoning_content: its own when it has some, the thinking it sent
// back in reasoning, else NO_THOUGHT; the same array when none lacks it.
function withReasoningBack(messages) {
  if (!Array.isArray(messages)) return messages
  let changed = false
  const out = messages.map((m) => {
    if (m?.role !== "assistant") return m
    const own = m.reasoning_content
    if (typeof own === "string" && own.trim()) return m
    const r = typeof m.reasoning === "string" && m.reasoning.trim() ? m.reasoning : NO_THOUGHT
    const { reasoning, ...rest } = m
    changed = true
    return { ...rest, reasoning_content: r }
  })
  return changed ? out : messages
}

// The plan's models when its list can't be asked: Claude on Messages, the
// rest on chat completions. Pictures as models.dev has them (DeepSeek V4
// and GLM-5.3 read text alone, so say nothing).
const MODELS = [
  { id: "claude-sonnet-5", name: "Claude Sonnet 5", context: 1_000_000, images: true },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", context: 1_000_000, images: true },
  { id: "gpt-6-sol", name: "GPT-6 Sol", context: 1_050_000, images: true },
  { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", context: 1_000_000, efforts: OFF_EFFORTS },
  { id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4 Flash", context: 1_000_000, efforts: OFF_EFFORTS },
  { id: "moonshotai/Kimi-K3", name: "Kimi K3", context: 1_000_000, images: true },
  { id: "zai-org/GLM-5.3", name: "GLM-5.3", context: 1_000_000 },
  { id: "MiniMaxAI/MiniMax-M3", name: "MiniMax M3", context: 1_000_000, images: true },
]

// The models the Go plan is let use, as the CLI's own table has it
// (1.73.0): every model its picker shows (less the hidden) but the
// "premium" ones and those it blocks for Go (GO_REFUSED). They stand in
// until Command Code's list is fetched (goModels), or when it can't be,
// and give that list the reasoning levels and pictures it doesn't say —
// magpie's cmdGoModels.
const EFF5 = ["low", "medium", "high", "xhigh", "max"]
// FELL_BACK marks a list handed back for one that can't be had (magpie's
// plugin host reads it; OpenCode never sees a symbol's key)
const FELL_BACK = Symbol.for("magpie.fellBack")

const GO_MODELS = [
  { id: "gpt-6-luna", name: "GPT-6 Luna", context: 1_050_000, images: true, efforts: EFF5 },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", context: 1_050_000, images: true, efforts: EFF5 },
  { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", context: 1_000_000, efforts: ["high", "max"] },
  { id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4 Flash", context: 1_000_000, efforts: ["high", "max"] },
  { id: "deepseek/deepseek-v4-flash-vision-exp", name: "DeepSeek V4 Flash Vision (exp)", context: 1_000_000, images: true, efforts: ["high", "max"] },
  { id: "deepseek/deepseek-v4-flash-fast", name: "DeepSeek V4 Flash Fast", context: 1_000_000, efforts: ["low", "high", "max"] },
  { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "deepseek/deepseek-v4.1-flash-fast", name: "DeepSeek V4.1 Flash Fast", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "moonshotai/Kimi-K3", name: "Kimi K3", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "moonshotai/Kimi-K2.7-Code", name: "Kimi K2.7 Code", context: 256_000, images: true },
  { id: "moonshotai/Kimi-K2.7-Code-Highspeed", name: "Kimi K2.7 Code HighSpeed", context: 262_000, images: true },
  { id: "moonshotai/Kimi-K2.6", name: "Kimi K2.6", context: 256_000, images: true },
  { id: "moonshotai/Kimi-K2.5", name: "Kimi K2.5", context: 256_000, images: true },
  { id: "z-ai/glm-5.3-flash", name: "GLM-5.3 Flash", context: 1_048_576, images: true, efforts: ["low", "high", "max"] },
  { id: "z-ai/glm-5.3-flashx", name: "GLM-5.3 FlashX", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "zai-org/GLM-5.3", name: "GLM-5.3", context: 1_000_000, efforts: ["low", "high", "max"] },
  { id: "zai-org/GLM-5.2", name: "GLM-5.2", context: 1_000_000, efforts: ["high", "max"] },
  { id: "zai-org/GLM-5.2-Fast", name: "GLM-5.2 Fast", context: 1_000_000 },
  { id: "zai-org/GLM-5.1", name: "GLM-5.1", context: 200_000 },
  { id: "zai-org/GLM-5", name: "GLM-5", context: 200_000 },
  { id: "MiniMaxAI/MiniMax-M3", name: "MiniMax M3", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "MiniMaxAI/MiniMax-M2.7", name: "MiniMax M2.7", context: 200_000 },
  { id: "MiniMaxAI/MiniMax-M2.5", name: "MiniMax M2.5", context: 200_000 },
  { id: "xiaomi/mimo-v2.6-pro", name: "MiMo V2.6 Pro", context: 1_048_576, images: true },
  { id: "xiaomi/mimo-v2.6-flash", name: "MiMo V2.6 Flash", context: 1_048_576, images: true },
  { id: "xiaomi/mimo-v2.5-pro", name: "MiMo V2.5 Pro", context: 1_000_000 },
  { id: "xiaomi/mimo-v2.5", name: "MiMo V2.5", context: 1_000_000, images: true },
  { id: "Qwen/Qwen3.8-Omni-Flash", name: "Qwen 3.8 Omni Flash", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-Max-0902", name: "Qwen 3.8 Max 0902", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-Max", name: "Qwen 3.8 Max", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-27B", name: "Qwen 3.8 27B", context: 262_144, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-Flash", name: "Qwen 3.8 Flash", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.7-Max", name: "Qwen 3.7 Max", context: 1_000_000 },
  { id: "Qwen/Qwen3.7-Plus", name: "Qwen 3.7 Plus", context: 1_000_000, images: true },
  { id: "Qwen/Qwen3.7-Flash", name: "Qwen 3.7 Flash", context: 1_000_000, images: true },
  { id: "Qwen/Qwen3.6-Max-Preview", name: "Qwen 3.6 Max Preview", context: 200_000 },
  { id: "Qwen/Qwen3.6-Plus", name: "Qwen 3.6 Plus", context: 200_000, images: true },
  { id: "meituan/LongCat-2.0", name: "LongCat 2.0", context: 1_048_576 },
  { id: "stepfun/Step-5-Preview", name: "Step 5 Preview", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "stepfun/Step-3.7-Flash", name: "Step 3.7 Flash", context: 256_000, images: true },
  { id: "stepfun/Step-3.5-Flash", name: "Step 3.5 Flash", context: 262_144 },
  { id: "tencent/hy3-paid", name: "Tencent Hy3", context: 262_144 },
  { id: "tencent/hy4-preview", name: "Tencent Hy4 Preview", context: 1_048_576, efforts: ["low", "medium", "high"] },
  { id: "google/gemini-3.6-flash", name: "Gemini 3.6 Flash", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "google/gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "nvidia/nemotron-3-ultra-550b-a55b", name: "Nemotron 3 Ultra", context: 1_000_000 },
  { id: "thinkingmachines/inkling", name: "Inkling", context: 256_000, images: true },
  { id: "thinkingmachines/inkling-small", name: "Inkling Small", context: 1_000_000, images: true },
  { id: "stealth/space-bunny-alpha", name: "Space Bunny Alpha", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "stealth/pixel-canary", name: "Pixel Canary", context: 262_144, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "poolside/laguna-s-2.1-free", name: "Laguna S 2.1", context: 256_000 },
  { id: "inclusionai/ling-3.0-flash-free", name: "Ling 3.0 Flash", context: 256_000 },
  { id: "inclusionai/ling-3.0-flash-sante:free", name: "Ling 3.0 Flash Sante", context: 262_144 },
  { id: "inclusionai/ling-3.1-flash:free", name: "Ling 3.1 Flash", context: 262_144, efforts: ["low", "medium", "high"] },
  { id: "meta/muse-spark-1.2-contributor", name: "Muse Spark 1.2 Contributor", context: 1_048_576, images: true, efforts: ["low", "medium", "high", "xhigh"] },
  { id: "meta/muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor", context: 1_048_576, images: true, efforts: ["low", "medium", "high", "xhigh"] },
  { id: "xai/grok-4.5", name: "Grok 4.5", context: 500_000, images: true, efforts: ["low", "medium", "high"] },
]

// The models each plan is let use, as the CLI's own table has it
// (command-code 1.79.2: evaluateModelAccess over its model categories and
// its plans' allowedCategories and blockedModels). Command Code's list is
// the same 87 models for every plan, asked with a key or without, and the
// Provider API turns a model the plan hasn't away only when it is asked
// (403 "MODEL_NOT_IN_PLAN: Claude Opus 5.5 available in Provider and above
// plans or extra on demand usage"). So a plan's list is Command Code's less
// what its plan refuses: a premium model when the plan has the open models
// alone (Go, GOAT), and the models it blocks. A model the table doesn't
// name the CLI lets any plan pick; one the plan hasn't after all is refused
// with MODEL_NOT_IN_PLAN, which the agent is told. Blocks are by the
// model's id: the CLI's own block of "vercel-ai-gateway:xiaomi/mimo-v2.6-
// pro-ultraspeed" misses its "cai" model, and Go is still kept off it.
const PREMIUM = new Set([
  "claude-sonnet-5", "claude-sonnet-4-6", "claude-fable-5-1", "claude-fable-5",
  "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7",
  "claude-haiku-4-5-20251001", "gpt-5.6-terra", "gpt-6-astra", "gpt-6.1-sol",
  "gpt-6-sol", "gpt-5.5", "gpt-5.4", "gpt-5.3-codex", "gpt-5.4-mini",
  "google/gemini-3.5-flash", "google/gemini-3.1-flash-lite", "sakana/fugu-ultra",
  "meta/muse-spark-1.1",
])
const GO_BLOCKED = new Set([
  "meta/muse-spark-1.2", "meta/muse-spark-1.3", "xai/grok-4.6", "xai/grok-4.7",
  "xiaomi/mimo-v2.6-pro-ultraspeed", "google/gemini-3.7-flash", "google/gemini-3.8-flash",
  "gpt-5.6-sol", "claude-sonnet-5-5", "claude-haiku-5-5",
])
const PRO_BLOCKED = new Set([
  "claude-fable-5-1", "claude-fable-5", "claude-opus-5-5", "claude-opus-5",
  "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5-20251101",
  "gpt-6-astra", "gpt-6.1-sol", "sakana/fugu-ultra",
])
// by the plan's name (PLAN_NAMES): the old Pro and the new are let the same
const PLAN_MODELS = {
  Go: { premium: false, blocked: GO_BLOCKED },
  GOAT: { premium: false },
  Pro: { premium: true, blocked: PRO_BLOCKED },
  Provider: { premium: true, blocked: new Set(["gpt-6.1-sol"]) },
  Max: { premium: true },
  Ultra: { premium: true },
  "Teams Pro": { premium: true },
}

// refuses is whether the plan named refuses the model: never for a plan
// the table doesn't know, "No plan" and an unread one among them.
function refuses(plan, id) {
  const p = PLAN_MODELS[plan]
  if (!p) return false
  return (!p.premium && PREMIUM.has(id)) || !!p.blocked?.has(id)
}

// The models of Command Code's list the Go plan is refused — magpie's
// cmdGoRefused.
const GO_REFUSED = new Set([...PREMIUM, ...GO_BLOCKED])
const GO_EFFORTS = Object.fromEntries(GO_MODELS.map((m) => [m.id, m.efforts ?? []]))

const isClaude = (id) => /^claude-/i.test(id) || id.startsWith("anthropic/")

// FREE are the models Command Code's CLI marks FREE in its picker (1.73.2:
// badge:"free", "{name} is free and uses shared capacity"); its API's list
// doesn't say so, and Space Bunny Alpha's and Pixel Canary's ids name
// nothing free — magpie's cmdFree. Neither says a model is served at a
// discount.
const FREE = new Set([
  "stealth/space-bunny-alpha", "stealth/pixel-canary",
  "poolside/laguna-s-2.1-free", "inclusionai/ling-3.0-flash-free",
  "inclusionai/ling-3.0-flash-sante:free", "inclusionai/ling-3.1-flash:free",
  "MiniMaxAI/MiniMax-M3-Free", "minimax/minimax-m3-free",
  "minimax/minimax-m2.7-free", "meituan/LongCat-2.0:free", "tencent/Hy3",
])

// configModel is a model as opencode.json's provider.models has it.
function configModel(m) {
  const npm = m.npm ?? (isClaude(m.id) ? MESSAGES : CHAT)
  return {
    name: m.name,
    ...(npm !== CHAT ? { provider: { npm, api: BASE } } : {}),
    limit: { context: m.context ?? 0, output: m.output ?? 0 },
    ...(m.images ? { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } } : {}),
    ...(m.efforts?.length
      ? { reasoning: true, variants: Object.fromEntries(m.efforts.map((e) => [e, { reasoningEffort: e }])) }
      : {}),
    tool_call: !m.decides,
    // magpie's own field: a decision model, asked at /systemone
    ...(m.decides ? { decides: true } : {}),
  }
}

// runtimeModel is a model as OpenCode's provider.models hook returns it.
// Whether it takes pictures is said only when known (m.images a boolean):
// Command Code's list doesn't say, and a false said for every model
// unknown is taken by magpie as the plan's answer, over models.dev's,
// which the built-in asks for a model its list says nothing of
// (yetone/magpie: every model of the plan without image input).
function runtimeModel(m) {
  const npm = m.npm ?? (isClaude(m.id) ? MESSAGES : CHAT)
  const input = { text: true, ...(typeof m.images === "boolean" ? { image: m.images } : {}), audio: false, video: false, pdf: false }
  return {
    id: m.id,
    providerID: ID,
    name: m.name ?? m.id,
    api: { id: m.id, url: BASE, npm },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context ?? 0, output: m.output ?? 0 },
    capabilities: {
      temperature: true,
      reasoning: !!m.efforts?.length,
      attachment: !!m.images,
      toolcall: true,
      input,
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: Object.fromEntries((m.efforts ?? []).map((e) => [e, { reasoningEffort: e }])),
    // magpie's plugin host reads it; the CLI calls the model free
    ...(FREE.has(m.id) ? { free: true } : {}),
    // magpie's plugin host reads it: a decision model, asked at /systemone
    ...(m.decides ? { decides: true } : {}),
    // magpie's plugin host reads them: the other APIs the model is served
    // on, and that its upstream runs a client's web search tool on its
    // Messages or Responses API (SEARCH_TOOL)
    ...(m.also?.length ? { also: m.also } : {}),
    ...(m.searchTool ? { searchTool: true } : {}),
  }
}

// withJev is a plan's list with Jev, which Command Code's list doesn't
// name: the CLI offers it to every plan, and Command Code answers for the
// plan when it is asked.
function withJev(out) {
  if (!out[JEV]) out[JEV] = runtimeModel(JEV_MODEL)
  return out
}

// liveModels is the Provider API's list, with the APIs each model is
// served on (its Claude models on /messages alone, the open ones on
// /chat/completions and /responses, some on /responses alone); the default list's names and
// windows fill in what it leaves out. A model that turns thinking off
// (THINK_OFF) has its levels, off among them; the list names no levels,
// and magpie gives every other model its maker's. The list says nothing
// of pictures: a model takes them as the default list or the CLI's table (GO_MODELS)
// says, and every Claude model does; of any other nothing is said, and
// magpie answers from models.dev. A model of SEARCH_TOOL served on the API
// it searches on is marked searchTool (that API is its own or one of its
// also); under Zero Data Retention none is, as Command Code refuses
// every built-in tool then (cmd_zdr_unsupported_tool) and magpie's own
// search stands in (zdr, read at each listing: magpie lists again when
// the switch changes).
async function liveModels(key, zdr = false) {
  const res = await fetch(BASE + "/models", { headers: { Authorization: `Bearer ${key}`, "x-api-key": key } })
  if (!res.ok) throw new Error(`models: ${res.status}`)
  const body = await res.json()
  const known = Object.fromEntries(MODELS.map((m) => [m.id, m]))
  const table = Object.fromEntries(GO_MODELS.map((m) => [m.id, m]))
  const out = []
  for (const m of body?.data ?? []) {
    if (!m?.id) continue
    const k = known[m.id]
    let images = Array.isArray(m.modalities?.input) ? m.modalities.input.includes("image") : undefined
    if (images === undefined) images = k?.images ?? table[m.id]?.images ?? (isClaude(m.id) || undefined)
    const eps = (m.supported_endpoints ?? []).map((e) => String(e).replace(/\/$/, "").replace(/^\/v1/, ""))
    // every API it is served on, in magpie's order (chat completions,
    // Responses, Messages), as the key-based Command Code provider takes
    // supported_endpoints: the first is its own (npm), the others also,
    // where magpie relays a client's request on them as it was sent. A
    // model on chat completions and Responses was said to be on chat
    // completions alone, so Codex's Responses requests were translated
    // to chat (L on magpie's Discord), where the key-based one sends them
    // as they are.
    const apis = [CHAT, RESPONSES, MESSAGES].filter((n) => eps.some((e) => NPM_OF[e] === n))
    const npm = apis[0] ?? (eps.length || !isClaude(m.id) ? CHAT : MESSAGES)
    const also = apis.slice(1)
    const ctx = Number(m.context_length)
    const on = SEARCH_TOOL[m.id]
    const searches = !zdr && !!on && (eps.length ? eps.includes(on) : NPM_OF[on] === npm)
    out.push({
      id: m.id,
      name: m.name && m.name !== m.id ? m.name : m.display_name || k?.name || m.id,
      context: Number.isFinite(ctx) && ctx > 0 ? ctx : k?.context ?? 0,
      images,
      npm,
      ...(THINK_OFF.has(m.id) ? { efforts: OFF_EFFORTS } : {}),
      ...(also.length ? { also } : {}),
      ...(searches ? { searchTool: true } : {}),
    })
  }
  if (!out.length) throw new Error("models: an empty list")
  return out
}

// goModels is the Go plan's list, as magpie's cmdGoFetch has it: the
// Provider API's list, which answers without a key (Go's key has no
// Provider API) and is asked without it, less what Go is refused; each
// model takes its name when the list gives none, its reasoning levels and,
// when the list doesn't say, its pictures and window from GO_MODELS
// (catalog.Decorate). Every Go model is asked on chat completions, which
// the fetch sends on to /v1/generate. An account with credits beyond
// the plan's (open) is let every model, as the CLI lets it.
async function goModels(open = false) {
  const url = BASE + "/models"
  // the CLI asks its catalog with accept alone, under Node's fetch, whose
  // User-Agent is "node" (installModelCatalogManager)
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "node" }, signal: AbortSignal.timeout(8_000) })
  const text = await res.text()
  // catalog.FetchURL's errors
  if (res.status !== 200) {
    const status = `${res.status} ${statusText(res.status)}`.trimEnd()
    const msg = listError(text)
    throw new Error(msg ? `${url}: ${status} (${msg})` : `${url}: ${status}`)
  }
  let body
  try {
    body = JSON.parse(text)
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw 0
  } catch {
    throw new Error(`${url}: not a model list`)
  }
  let rows = Array.isArray(body.data) ? body.data : []
  if (!rows.length) rows = Array.isArray(body.models) ? body.models : []
  const known = Object.fromEntries(GO_MODELS.map((m) => [m.id, m]))
  const listed = []
  for (const r of rows) {
    const id = (typeof r?.id === "string" && r.id) || (typeof r?.name === "string" && r.name) || ""
    // a model that draws, or isn't for text (embeddings, speech), is
    // left out, as catalog.Chat and fetchOne leave it
    if (!id || drawsID(id) || !textID(id)) continue
    const input = Array.isArray(r.modalities?.input) ? r.modalities.input.includes("image") : undefined
    const ctx = typeof r.context_length === "number" && r.context_length > 0 ? Math.trunc(r.context_length) : 0
    let m = { id, name: (typeof r.display_name === "string" && r.display_name) || id, context: ctx, images: input, npm: CHAT }
    let k = known[id]
    const i = id.lastIndexOf("/")
    if (!k && i >= 0) k = known[id.slice(i + 1)]
    if (k) {
      m = {
        ...m,
        name: m.name === id ? k.name : m.name,
        efforts: k.efforts,
        images: input === undefined ? k.images : input,
        context: m.context || k.context,
      }
    }
    listed.push(m)
  }
  if (!listed.length) throw new Error(`${url}: no models listed`)
  const out = open ? listed : listed.filter((m) => !GO_REFUSED.has(m.id))
  if (!out.length) throw new Error("Command Code listed no models for the Go plan")
  return out
}

// drawsID and textID are catalog.DrawsID and catalog.textModel on an id.
const drawsID = (id) =>
  ["image", "imagen", "imagine", "dall-e", "flux", "seedream", "cogview", "stable-diffusion", "sdxl", "wanx", "kolors", "hidream"].some((w) => id.toLowerCase().includes(w))
const textID = (id) =>
  !["embed", "-tts", "image", "audio", "-live", "robotics", "computer-use", "deep-research", "transcribe", "realtime", "moderation", "whisper", "dall-e", "sora"].some((w) => id.includes(w))

// listError is a model list's error reply's message ({"error":{"message"}},
// {"error":"…"}, {"message"}), cut at 160 characters, as catalog's
// errorMessage reads it.
function listError(text) {
  let v
  try {
    v = JSON.parse(text)
  } catch {
    return ""
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return ""
  let msg = typeof v.message === "string" ? v.message : ""
  if (typeof v.error?.message === "string" && v.error.message) msg = v.error.message
  else if (typeof v.error === "string" && v.error) msg = v.error
  msg = msg.trim()
  const r = [...msg]
  return r.length > 160 ? r.slice(0, 160).join("") + "…" : msg
}

// ---- the account --------------------------------------------------------------

// SIGNED_OUT is what a key Command Code turns away says, in the words
// magpie reads as a sign-in gone (signInGone): the account is marked
// signed out, the gateway passes over it, and its row offers Sign in again
// (blue12345655 on Discord: a signed-out account stayed "signed in", its
// card saying only "Unauthorized", with no way to sign in again).
const SIGNED_OUT = "Command Code's sign-in has expired; sign in again"

// keyRefused says Command Code turns the key away for good: /v1/whoami,
// which answers every key it knows, refuses it (401 UNAUTHORIZED "Invalid
// 'Authorization' header or token.", as every path answers a key it
// doesn't know). Asked only after another path's 401 or 403, so a refusal
// that is about a model or a plan, or a whoami that fails some other way,
// leaves the account as it is.
async function keyRefused(key) {
  try {
    await accountJSON("/v1/whoami", key, 10_000)
    return false
  } catch (e) {
    return e.status === 401 || e.status === 403
  }
}

async function accountJSON(path, key, timeout = 15_000) {
  const res = await fetch(API + path, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(timeout),
  })
  if (!res.ok) {
    const e = new Error(`${path}: ${res.status}`)
    e.status = res.status
    throw e
  }
  return res.json()
}

// The plan names, by planId prefix, the longest first, with the credits
// each gives a month (the CLI's getPlanInfo; "individual-pro-v1" is the
// old Pro, 80 of them), and whether those credits are usage-value units.
// On Go, GOAT and Pro a credit is not a dollar: Command Code's usage limits
// page (2026-10-31) says "on Go, GOAT and Pro, credits are usage-value
// units - full-allowance models like GLM-5.2 get $1 of usage per credit,
// and lower-allowance models draw proportionally more credits per dollar".
// GOAT's 70 credits are the "up to $100" its pricing page says on a $100
// model, and $70 on GLM-5.2; Pro's 80 are "up to $110" (plugins #556). The
// windows billing/credits caps are counted in the same units (GOAT's 14
// and 35). So the month of those plans is said in credits, not as a dollar
// pool none of their models spends. Provider is pay as you go, $15 a
// month for API access with no credits in it: no month of credits.
const PLAN_NAMES = [
  ["individual-provider", "Provider", 0],
  ["individual-pro-v1", "Pro", 80, "units"],
  ["individual-goat", "GOAT", 70, "units"],
  ["individual-ultra", "Ultra", 300],
  ["individual-max", "Max", 150],
  ["individual-pro", "Pro", 30, "units"],
  ["individual-go", "Go", 10, "units"],
  ["teams-pro", "Teams Pro", 40],
]
const NO_PLAN = "No plan"

function planOf(id) {
  const s = String(id ?? "").toLowerCase().replaceAll("_", "-")
  return PLAN_NAMES.find(([p]) => s.startsWith(p)) ?? ["", "", 0, ""]
}

const planName = (id) => planOf(id)[1]

// subscriptionOf is the account's plan as billing/subscriptions says: its
// id and name, when its period ends and whether it renews then; NO_PLAN
// when it has none, undefined when it can't be read.
async function subscriptionOf(key, timeout) {
  let d
  try {
    const r = await accountJSON("/v1/billing/subscriptions", key, timeout)
    // a 200 with success false when Command Code couldn't tell
    // ("write CONNECTION_CLOSED …"): unread, not no plan
    if (r?.success === false) return undefined
    d = r?.data
  } catch {
    return undefined
  }
  if (d?.planId && d.status !== "canceled" && d.status !== "incomplete_expired") {
    const renew = typeof d.cancelAtPeriodEnd === "boolean" ? (d.cancelAtPeriodEnd ? "off" : "auto") : ""
    return { id: d.planId, plan: planName(d.planId) || d.planId, since: when(d.currentPeriodStart), until: when(d.currentPeriodEnd), renew }
  }
  return { id: "", plan: NO_PLAN }
}

// planNow is the account's plan, for the models and the endpoint Go takes:
// the subscription read in the last ten minutes, else read now, with the
// plan the sign-in saved going meanwhile when it takes more than a moment.
async function planNow(key, saved) {
  return (await subscriptionNow(key, saved ? 2_000 : waits.subWait))?.plan || saved || ""
}

// ---- the allowance ------------------------------------------------------------
// As magpie's built-in Command Code account shows it
// (internal/provider/commandcode_plan.go, cmdQuota).

// statusText is a refused request's status as magpie says it (Go's
// http.StatusText).
const statusText = (s) =>
  ({ 413: "Request Entity Too Large", 414: "Request URI Too Long", 416: "Requested Range Not Satisfiable", 418: "I'm a teapot", 509: "" })[s] ?? STATUS_CODES[s] ?? ""

// number reads an amount given as a JSON number or as a string of one.
function number(v) {
  if (typeof v === "number") return v
  if (typeof v !== "string" || !v.trim()) return undefined
  const n = Number(v.trim())
  return Number.isNaN(n) ? undefined : n
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

// when reads a reset time: unix seconds or milliseconds, or RFC 3339; an
// ISO time, undefined when there is none.
function when(v) {
  if (typeof v === "string" && RFC3339.test(v) && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString()
  let n = number(v)
  if (n === undefined || !(n > 0)) return undefined
  if (n < 1e12) n *= 1000
  const d = new Date(Math.trunc(n))
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

// money is dollars to the cent, a half cent to the even one, as magpie
// writes them.
function money(v) {
  const exact = Math.abs(v).toFixed(20)
  const tie = /\.\d\d50*$/.test(exact)
  const s = tie && Number(exact[exact.indexOf(".") + 2]) % 2 === 0 ? exact.slice(0, exact.indexOf(".") + 3) : Math.abs(v).toFixed(2)
  return "$" + (v < 0 ? "-" : "") + s
}

// credits is an amount of usage-value credits to the cent, as money
// rounds dollars, without the dollar sign.
const credits = (v) => money(v).replace("$", "")

// limits is the plan's 5-hour and weekly windows in a credits reply,
// those it gives a cap.
function limits(c) {
  const out = []
  const w = c?.windowLimits
  if (!w) return out
  for (const [name, span, x] of [["5 hours", 5 * 3600, w.fiveHour], ["Weekly", 7 * 24 * 3600, w.weekly]]) {
    if (!x) continue
    const used = number(x.used)
    const cap = number(x.cap)
    if (used === undefined || cap === undefined || !(cap > 0)) continue
    const at = when(x.resetAt)
    out.push({ name, used: Math.min(100, (100 * Math.max(0, used)) / cap), span, ...(at ? { resetsAt: at } : {}) })
  }
  return out
}

// allowanceOf makes a credits reply into the plan's windows: the 5-hour
// and weekly limits, and the month's credits as one more, used of the
// CLI's pool (the plan's month of credits, or what is left of it if more,
// and the bought and free ones) as its /usage bar is. The credits go
// second, after the 5-hour window: magpie's account line and menu bar show
// an account's first two windows, and with them last the Credits bar was
// never there (01huadalang on Discord). On a plan whose credits are
// usage-value units (Go, GOAT, Pro) the bar is the month's credits alone,
// said as credits, and the bought and free ones, dollars at model cost
// (the docs: "Buy extra credits at model cost"), are the account's
// balance beside it, not added to a pool of another unit (plugins #556).
// Its count goes as amount of limit in credits, so magpie adds several
// accounts' credits up ("16.40 / 30 credits") where it puts them together,
// as it does the Usage page's strip and a Routing fold (chen2652 on
// magpie's Discord), rather than a mean of their shares. A reply with neither
// windows nor a plan tells a balance: a key's money, not an allowance. The
// month's credits run from since to until, the plan's period
// (billing/subscriptions' currentPeriodStart and currentPeriodEnd), when
// they are known (yetone/magpie#2454).
function allowanceOf(c, until, since) {
  const out = { windows: limits(c) }
  const [, name, planMonthly, unit] = planOf(c?.credits?.planId)
  if (name) out.plan = name
  let monthly = 0
  let left = 0
  let known = false
  for (const [i, v] of [c?.credits?.monthlyCredits, c?.credits?.purchasedCredits, c?.credits?.freeCredits].entries()) {
    let n = number(v)
    if (n === undefined) continue
    n = Math.max(0, n)
    if (i === 0) monthly = n
    left += n
    known = true
  }
  const reset = { ...(since ? { startsAt: since } : {}), ...(until ? { resetsAt: until } : {}) }
  if (known && planMonthly > 0 && unit === "units") {
    const pool = Math.max(planMonthly, monthly)
    const extra = left - monthly
    const spent = credits(pool - monthly)
    const display = spent + " / " + credits(pool) + " credits"
    out.windows.splice(1, 0, { name: "Credits", used: Math.min(100, (100 * (pool - monthly)) / pool), display, amount: Number(spent), limit: pool, unit: "credits", ...reset })
    if (extra > 0) out.balance = money(extra)
  } else if (known && planMonthly > 0) {
    const pool = Math.max(planMonthly, monthly) + left - monthly
    out.windows.splice(1, 0, { name: "Credits", used: Math.min(100, (100 * (pool - left)) / pool), display: money(pool - left) + " / " + money(pool), ...reset })
  } else if (known && !out.windows.length) out.balance = money(left)
  return out
}

// Each key's subscription as last read, and the reading under way.
// billing/subscriptions takes 15–20 seconds at times, longer than magpie
// waits for a card (15): the allowance waits for it waits.subWait at most, then
// goes with the one read before while the reading goes on for next time.
const subsSeen = new Map()

// GO_NO_API is the Provider API refusing a Go plan's key: "Your Go plan
// doesn't include API access. Upgrade to Provider or higher …" (#969)
const GO_NO_API = /\bGo plan doesn.t include API access/i
const SUB_KEEP = 10 * 60 * 1000
const waits = { subWait: 9_000, creditWait: 5_000 }

// Each key's credits beyond its plan's, as last read: bought or free ones
// let the account every model, the plan's or not (the CLI's
// evaluateModelAccess; Command Code's refusal: "… or extra on demand
// usage").
const extraSeen = new Map()
const hasExtra = (c) => number(c?.credits?.purchasedCredits) > 0 || number(c?.credits?.freeCredits) > 0

// extraNow is whether the key has such credits: read now, else as last
// read, else none, so the plan's list stands when they can't be read and
// a model it leaves out is still refused by Command Code, as it was asked.
async function extraNow(key) {
  try {
    const v = hasExtra(await accountJSON("/v1/billing/credits", key, waits.creditWait))
    extraSeen.set(key, v)
    return v
  } catch {
    return extraSeen.get(key) ?? false
  }
}

function subscriptionNow(key, wait = waits.subWait) {
  const seen = subsSeen.get(key) ?? {}
  if (seen.sub && Date.now() - seen.at < SUB_KEEP) return Promise.resolve(seen.sub)
  if (!seen.reading) {
    seen.reading = subscriptionOf(key, 60_000).then((sub) => {
      const now = subsSeen.get(key) ?? {}
      subsSeen.set(key, sub ? { sub, at: Date.now() } : { sub: now.sub, at: now.at })
      return sub
    })
    subsSeen.set(key, seen)
  }
  let timer
  const late = new Promise((r) => (timer = setTimeout(() => r(seen.sub), wait)))
  return Promise.race([seen.reading.then((sub) => sub ?? seen.sub), late]).finally(() => clearTimeout(timer))
}

// usage is the account's allowance, and the subscription read for it. The
// plan is said even while the credits can't be read (Command Code answers
// 503, "Couldn't verify your credit balance just now", at times), and the
// plan saved (saved: { id, plan }) stands for the subscription while it
// can't be read, or is slow to: then it is waited for a moment only.
async function usage(key, saved) {
  const [read, credits] = await Promise.all([
    subscriptionNow(key, saved ? 2_000 : waits.subWait),
    accountJSON("/v1/billing/credits", key, 12_000).then(
      (c) => ({ c }),
      (e) => ({ e }),
    ),
  ])
  const sub = read ?? saved
  let out = { windows: [] }
  // a key whoami refuses too is signed out: said so, without the plan,
  // which is no longer the key's to tell
  if ((credits.e?.status === 401 || credits.e?.status === 403) && (await keyRefused(key))) return { out: { error: SIGNED_OUT, windows: [] }, gone: true }
  if (credits.e) out.error = credits.e.status ? statusText(credits.e.status) : credits.e.message
  else {
    // billing/credits leaves the plan out: the month of credits the pool
    // is made of is the subscription's plan's
    const c = credits.c ?? {}
    extraSeen.set(key, hasExtra(c))
    out = allowanceOf({ ...c, credits: { ...(c.credits ?? {}), planId: c.credits?.planId || sub?.id || "" } }, sub?.until, sub?.since)
  }
  if (sub) {
    out.plan = sub.plan
    if (sub.until) out.until = sub.until
    if (sub.renew) out.renew = sub.renew
  }
  return { out, read, clean: !credits.e }
}

// signedIn names a new key's account with whoami and reads its plan. Only
// whoami turning the key down (401, 403) fails: it has answered a key just
// made with a 500, so one that errs is asked again a few times, then
// passed over for the name Studio sent with the key.
async function signedIn(a) {
  let me
  for (let tries = 0; ; tries++) {
    try {
      me = (await accountJSON("/v1/whoami", a.apiKey))?.user
      break
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw new Error("Command Code didn't take the new key")
      if (tries >= 2) break
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  const who = me?.userName || a.userName || me?.email || me?.id || a.userId || "Command Code"
  const sub = await subscriptionOf(a.apiKey, 30_000)
  if (sub) subsSeen.set(a.apiKey, { sub, at: Date.now() })
  const plan = sub?.plan ?? ""
  return { who, plan, email: me?.email ?? "" }
}

// success is what a sign-in gives OpenCode: the key, and who it is.
async function success(a) {
  const { who, plan } = await signedIn(a)
  const metadata = { email: who }
  if (a.userId) metadata.userId = a.userId
  if (a.keyName) metadata.keyName = a.keyName
  if (plan) metadata.plan = plan
  return { type: "success", provider: ID, key: a.apiKey, metadata }
}

// ---- the browser sign-in --------------------------------------------------------

function page(ok, title, text) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#222;background:#fafafa}
@media (prefers-color-scheme:dark){body{color:#eee;background:#161616}}main{text-align:center;max-width:28rem;padding:1rem}
.d{font-size:2rem;color:${ok ? "#2a9d5c" : "#c0392b"}}</style>
<main><div class="d">${ok ? "✓" : "✕"}</div><h1>${esc(title)}</h1><p>${esc(text)}</p></main>`
}

// browserSignIn is the CLI's: Studio asks the user to approve a key for
// this machine, then posts it (a form, or JSON from an older Studio) to
// the callback, which sends the browser on to a page saying how it went.
async function browserSignIn() {
  const state = randomBytes(24).toString("base64url")
  let status = { state: "waiting" }
  let settle
  const done = new Promise((r) => (settle = r))
  const finish = (st, result) => {
    if (status.state !== "waiting") return
    status = st
    settle(result)
  }

  const server = createServer(async (req, res) => {
    const origin = ORIGINS.includes(req.headers.origin) ? req.headers.origin : ORIGINS[0]
    res.setHeader("Access-Control-Allow-Origin", origin)
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    res.setHeader("Access-Control-Allow-Headers", "Content-Type")
    if (req.headers["access-control-request-private-network"] === "true") res.setHeader("Access-Control-Allow-Private-Network", "true")
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname
    const html = (code, body) => {
      res.writeHead(code, { "Content-Type": "text/html; charset=utf-8" })
      res.end(body)
    }
    if (req.method === "OPTIONS") return res.writeHead(204).end()
    if (path === "/callback/complete" && req.method === "GET") {
      return status.state === "done"
        ? html(200, page(true, "You're signed in", `${status.who} is signed in. You can close this tab.`))
        : html(200, page(false, "Sign-in didn't finish", status.error || "Start it again."))
    }
    if (path === "/cancel") {
      finish({ state: "canceled" }, { type: "failed", error: "the sign-in was canceled" })
      return res.writeHead(204).end()
    }
    if (path !== "/callback") return res.writeHead(404).end()
    if (req.method !== "POST") return res.writeHead(405).end()

    let raw = ""
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 10_000) break
    }
    const isJSON = String(req.headers["content-type"] ?? "").trim().toLowerCase().startsWith("application/json")
    let got = {}
    if (isJSON) {
      try {
        got = JSON.parse(raw) ?? {}
      } catch {}
    } else got = Object.fromEntries(new URLSearchParams(raw))
    const answer = (ok, msg) => {
      if (isJSON) {
        res.writeHead(ok ? 200 : 400, { "Content-Type": "application/json" })
        return res.end(JSON.stringify({ success: ok, error: msg }))
      }
      res.writeHead(303, { Location: "/callback/complete?state=" + encodeURIComponent(got.state ?? ""), "Cache-Control": "no-store" })
      res.end()
    }
    if (got.state !== state) return html(403, page(false, "This link isn't from this sign-in", "Start it again."))
    if (status.state !== "waiting") return answer(false, "this sign-in is over")
    if (got.error) {
      const msg = got.error === "access_denied" ? "the sign-in was denied" : got.error_description || got.error
      finish({ state: "failed", error: msg }, { type: "failed", error: msg })
      return answer(false, msg)
    }
    if (!got.apiKey) return answer(false, "Command Code sent back no key")
    try {
      const r = await success({ apiKey: got.apiKey, userId: got.userId, userName: got.userName, keyName: got.keyName })
      finish({ state: "done", who: r.metadata.email }, r)
      answer(true, "")
    } catch (e) {
      finish({ state: "failed", error: e.message }, { type: "failed", error: e.message })
      answer(false, e.message)
    }
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const port = server.address().port
  const timer = setTimeout(() => finish({ state: "failed", error: "the sign-in timed out" }, { type: "failed", error: "the sign-in timed out" }), SIGN_IN_TIMEOUT)
  // the browser comes back for its page after the key: the server stays
  // up a while for it
  done.then(() => {
    clearTimeout(timer)
    setTimeout(() => server.close(), 10_000).unref?.()
  })
  const q = new URLSearchParams({ callback: `http://127.0.0.1:${port}/callback`, state, mode: "redirect" })
  return {
    url: `${STUDIO}/studio/auth/cli?${q}`,
    instructions: "Approve the key for this machine in Command Code Studio.",
    method: "auto",
    callback: () => done,
  }
}

// cliSignIn takes the account Command Code's CLI is signed in to, reading
// ~/.commandcode/auth.json and changing nothing.
async function cliSignIn() {
  const path = join(homedir(), ".commandcode", "auth.json")
  return {
    url: "",
    instructions: `Uses the account in ${path}.`,
    method: "auto",
    callback: async () => {
      try {
        const a = JSON.parse(await readFile(path, "utf8"))
        if (!String(a?.apiKey ?? "").trim()) return { type: "failed", error: `Command Code's CLI isn't signed in: ${path} has no key` }
        const r = await success(a)
        r.metadata.cli = true
        return r
      } catch (e) {
        return { type: "failed", error: e?.code === "ENOENT" ? "Command Code's CLI isn't signed in: run `commandcode login`" : e instanceof SyntaxError ? `${path} can't be read` : e.message }
      }
    },
  }
}

// liveKey is the key an account has now: one taken from the CLI's sign-in
// reads the CLI's again, as a `commandcode login` since may have changed
// it, and keeps the one it was saved with while the CLI has none.
async function liveKey(auth) {
  if (!auth?.metadata?.cli) return auth?.key
  try {
    const a = JSON.parse(await readFile(join(homedir(), ".commandcode", "auth.json"), "utf8"))
    const k = String(a?.apiKey ?? "").trim()
    if (k) return k
  } catch {}
  return auth.key
}

// ---- the Go plan: /v1/generate ----------------------------------------------

// Command Code's Provider API takes one session id per conversation, the
// same on every request of it and new for the next, in
// CommandCode-Session-Id (commandcode.ai/docs/provider#session-id); from
// 2026-12-23 a GOAT, Pro or Max request with none is refused (400
// session_id_required). The CLI sends its session's id as x-session-id
// on /v1/generate (command-code 1.100.3's buildCommandAuthHeaders).
const SESSION_ID = "commandcode-session-id"
// CONVERSATION carries the conversation OpenCode or magpie names a request
// by (chat.headers' sessionID: magpie's X-Magpie-Conversation) from the
// chat.headers hook to the loader's fetch. It goes no further.
const CONVERSATION = "x-magpie-commandcode-session"
// AGENT_SESSIONS are the headers an agent names its session in when its
// own headers reach the fetch (OpenCode 2.x, which has no chat.headers):
// first magpie's, which tells a plugin the session the agent named to it
// (the list after codehz's, plugins#2696)
const AGENT_SESSIONS = [
  "x-magpie-session",
  "x-opencode-session-id",
  "x-opencode-session",
  "x-claude-code-session-id",
  "x-deepseek-harness-session-id",
  "x-session-affinity",
  "x-session-id",
  "session-id",
  "session_id",
  "agent-session-id",
  "x-conversation-id",
]
// SESSION_PLAIN is a session id Command Code takes: printable ASCII, at
// most 256 characters
const SESSION_PLAIN = /^[\x20-\x7e]{1,256}$/

// fallbacks are the session of each account's requests that name no
// conversation: one for as long as this runs, as one CLI session has, and
// each account its own, so no id is shared by two accounts
const fallbacks = new Map() // key's hash → UUID

// sessionOf is the session id a request of the account with key is sent
// with, from the headers it came with (the conversation header taken off):
// the agent's own session as magpie or the agent names it, else the
// conversation chat.headers named, as a UUID made of its hash with the
// account's, so it is the same for every request of the conversation,
// across restarts too, another account's for the same conversation, and
// says nothing of the id it was made from. One sent as
// CommandCode-Session-Id already, in the shape Command Code takes, goes
// as it came. A request that names none has the account's fallback.
function sessionOf(h, key = "") {
  const conv = h.get(CONVERSATION)?.trim() ?? ""
  h.delete(CONVERSATION)
  const own = h.get(SESSION_ID)?.trim() ?? ""
  if (SESSION_PLAIN.test(own)) return own
  const named = AGENT_SESSIONS.map((k) => h.get(k)?.trim()).find(Boolean) || conv
  if (named) return uuidOf(named, key)
  const who = uuidOf("", key)
  if (!fallbacks.has(who)) fallbacks.set(who, randomUUID())
  return fallbacks.get(who)
}

// uuidOf is a version 4 UUID made of the first 16 bytes of the hash of s
// and the account's key
function uuidOf(s, key = "") {
  const b = createHash("sha256").update("commandcode session\0").update(String(key)).update("\0").update(s).digest().subarray(0, 16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const x = b.toString("hex")
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}

const EFFORT_RANK = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]

// fitEffort is the level the model has nearest the one asked, the higher
// on a tie.
function fitEffort(want, levels) {
  if (want === "ultra" && !levels.includes(want)) want = "max"
  if (!levels.length || levels.includes(want)) return want
  const at = EFFORT_RANK.indexOf(want)
  if (at < 0) return want
  let best = want
  let dist = EFFORT_RANK.length
  for (const l of levels) {
    const i = EFFORT_RANK.indexOf(l)
    if (i < 0 || l === "none") continue
    const d = Math.abs(i - at)
    if (d < dist || (d === dist && i > at)) [best, dist] = [l, d]
  }
  return best
}

const textOf = (c) =>
  typeof c === "string" ? c : Array.isArray(c) ? c.filter((p) => p?.type === "text").map((p) => p.text ?? "").join("") : ""

function imagePart(p) {
  const u = typeof p.image_url === "string" ? p.image_url : p.image_url?.url
  if (!u) return null
  const m = /^data:([^;,]+)[;,]/.exec(u)
  return m ? { type: "image", image: u, mimeType: m[1] } : { type: "image", image: u }
}

function parseArgs(s) {
  if (s && typeof s === "object") return s
  try {
    const v = JSON.parse(s || "{}")
    return v && typeof v === "object" ? v : {}
  } catch {
    return {}
  }
}

// WORK_DIR and WORK_GIT are where magpie tells a plugin's fetch the agent
// that asked works: the folder, percent-encoded, and "yes" or "no" for a
// git repository, each left off when magpie doesn't know it (magpie's
// provider.WorkDirHeader and WorkGitHeader). They are for the plugin, not
// the vendor.
const WORK_DIR = "x-magpie-work-dir"
const WORK_GIT = "x-magpie-work-git"

// ELSEWHERE is "1" on a request from an agent on another computer
// (magpie's provider.CallerElsewhereHeader), for the plugin alone too.
const ELSEWHERE = "x-magpie-caller-elsewhere"

// workPlace takes WORK_DIR, WORK_GIT and ELSEWHERE off h: {dir?, git?,
// elsewhere?}, what magpie said of where the agent works.
function workPlace(h) {
  const place = {}
  if (h.get(ELSEWHERE) === "1") place.elsewhere = true
  h.delete(ELSEWHERE)
  const dir = h.get(WORK_DIR)
  if (dir) {
    try {
      place.dir = decodeURIComponent(dir)
    } catch {}
  }
  const git = h.get(WORK_GIT)
  if (place.dir && (git === "yes" || git === "no")) place.git = git
  h.delete(WORK_DIR)
  h.delete(WORK_GIT)
  return place
}

// SYSTEM_SAID is the system an agent works on, as its own text says it:
// "Platform: darwin" (Claude Code, OpenCode), "OS Version: Darwin 25.2.0",
// "OS:" or "Operating System:".
const SYSTEM_SAID = /^[ \t]*(?:[-*][ \t]*)?(Platform|OS|OS Version|Operating System): *(\S+)/gim
const PLATFORMS = ["darwin", "linux", "win32", "freebsd", "openbsd", "sunos", "aix", "android"]

// systemSaid is that system as Node names it, undefined when text says none
// known: the last Platform that is one of Node's names, else the last of
// the other forms.
function systemSaid(text) {
  let platform
  let other
  for (const [, name, said] of text.matchAll(SYSTEM_SAID)) {
    const value = said.replace(/[.,;]+$/, "").toLowerCase()
    if (name.toLowerCase() === "platform" && PLATFORMS.includes(value)) platform = value
    else if (/^(?:darwin|mac|osx)/.test(value)) other = "darwin"
    else if (value.startsWith("win")) other = "win32"
    else if (/^(?:linux|ubuntu|debian)/.test(value)) other = "linux"
  }
  return platform ?? other
}

// DIR_SAID is a folder said in words, which magpie doesn't read: Kimi's
// "The current working directory is `/x`.", a prompt's "Working directory:
// /x". GIT_SAID says whether it is in a git repository, and BRANCH_SAID is a
// git status or a branch in it, which only a folder in one has.
const DIR_SAID = /\bworking directory(?: is)?:?[ \t]+(?:`([^`\n]+)`|((?:\/|[a-z]:[\\/]|\\\\)[^\s`'"<>]*))/i
const GIT_SAID = /^[ \t]*(?:- )?Is (?:a git repository|directory a git repo): (?:(true|yes)|false|no)[ \t]*\r?$/im
const BRANCH_SAID = /^[ \t]*(?:[-*][ \t]*)?(?:gitStatus:|(?:Current|Git) branch: *\S)/im
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/

// placeSaid is place for the request chat: as it is for an agent on this
// computer. A request from another computer is always told its own folder
// and system, so nothing of it is looked up here: what magpie said, then
// what the agent's own text says (its system prompt, and a user's message
// that holds its environment), then what the CLI says where it knows no
// more: the top of the disk for a folder, no git repository, and the system
// the folder's path is of, Linux for any that isn't Windows' or a Mac's. A
// folder said from ~, or from one not said, is none said: only the agent's
// computer knows where it is.
function placeSaid(place, chat) {
  if (!place.elsewhere) return place
  let { dir = "", git } = place
  let platform
  for (const m of Array.isArray(chat?.messages) ? chat.messages : []) {
    const own = m?.role === "system" || m?.role === "developer"
    if (!own && m?.role !== "user") continue
    const text = textOf(m.content)
    if (!own && !(text.includes("<cwd>") || (text.includes("<env>") && text.includes("Working directory: ")) || (text.includes("<system-reminder>") && text.includes("Primary working directory: ")))) continue
    if (own && !dir) {
      const [, quoted, plain] = DIR_SAID.exec(text) ?? []
      dir = (quoted ?? plain ?? "").replace(/[.,;:)\]]+$/, "")
    }
    platform = systemSaid(text) ?? platform
    const said = GIT_SAID.exec(text)
    if (said) git ||= said[1] ? "yes" : "no"
    else if (BRANCH_SAID.test(text)) git ||= "yes"
  }
  const windows = WINDOWS_PATH.test(dir)
  platform ??= windows ? "win32" : /^\/(?:Users|Volumes|private)\//.test(dir) ? "darwin" : "linux"
  if (!windows && !dir.startsWith("/")) dir = platform === "win32" ? "C:\\" : "/"
  // the CLI's name for the top of any disk
  const slug = /^[A-Za-z]:[\\/]$/.test(dir) ? "root" : projectSlug(dir)
  return { ...place, dir, git, platform, slug }
}

// googleSchema is a tool's parameters as Command Code's gateway takes them
// for a Google model. It converts the schema for Google (Vertex) and
// refuses a $ref to anything but a direct child of the root's $defs or
// definitions: 400 AI_UnsupportedFunctionalityError "Google schema
// conversion only supports references to direct children of root-level
// $defs or definitions … JSON Schema reference:
// #/properties/func/properties/triggers/items" (kthink on Discord, dsh on
// google/gemini-3.8-flash). Such a $ref is written out in place, with the
// notes beside it kept, and a ref to "#/$defs/x" goes as it came. A ref
// already being written out above it (a loop) becomes its target's type
// alone, and so does one 32 deep, so a schema that refers to itself ends.
// A ref that names nothing is left as it came. Then a loop of "#/$defs/x"
// refs through required fields (Codex's request_environment_input, a JSON
// value whose object branch's additionalProperties refers back), which
// Vertex answers 400 "ref loops are only supported if they include optional
// or nullable property values", is broken the least it can be
// (ref-loops.mjs, plugins#2183). Only a Google model gets this; every other
// model's schema goes as it came.
const DEF_REF = /^#\/(?:\$defs|definitions)\/[^/]+$/
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]
const SCHEMA_ONE = ["items", "additionalProperties", "contains", "propertyNames", "not", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems", "contentSchema", "additionalItems"]
const SCHEMA_LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"]

const isGoogle = (model) => /^google\/|(?:^|\/)gemini/i.test(String(model ?? ""))

function pointerTarget(root, ref) {
  if (ref !== "#" && !ref.startsWith("#/")) return undefined
  let cur = root
  for (let tok of ref.split("/").slice(1)) {
    try {
      tok = decodeURIComponent(tok)
    } catch {}
    tok = tok.replaceAll("~1", "/").replaceAll("~0", "~")
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, tok)) return undefined
    cur = cur[tok]
  }
  return cur
}

// googleRoom is what the tools of one request may still have written out of
// their $refs together, over what their schemas come to themselves, as weigh
// counts (about 3 MB of JSON), and the work their loops are looked for with.
const googleRoom = () => ({ left: 16 << 20, loops: refWork() })

// weigh is about what v takes to walk, keep and write: a fixed cost for each
// value and its strings.
function weigh(v) {
  if (typeof v === "string") return 16 + v.length
  if (Array.isArray(v)) return v.reduce((n, e) => n + weigh(e), 16)
  if (v !== null && typeof v === "object") return Object.entries(v).reduce((n, [k, e]) => n + k.length + weigh(e), 80)
  return 16
}

// weighOwn is what the schema s itself keeps as it came; the schemas under it
// weigh when they are walked.
const weighOwn = (s) =>
  Object.entries(s).reduce((n, [k, v]) => {
    const under = v !== null && typeof v === "object"
    if (under && !Array.isArray(v) && SCHEMA_MAPS.includes(k)) return n + Object.keys(v).reduce((m, name) => m + 16 + name.length, 16)
    if (under && (SCHEMA_ONE.includes(k) || SCHEMA_LISTS.includes(k))) return n + 16 + (Array.isArray(v) ? 16 * v.length : 0)
    return n + k.length + weigh(v)
  }, 64)

// What a $ref names is written out as far as room lets it: a few of them,
// each naming the next from three places, came to 3^n of the last, and 2 KB
// of schema filled the memory. As many are written out, one inside the next,
// as there is room for: 32 deep; else two, or one; else none, each said by
// its type alone.
function googleSchema(schema, room = googleRoom()) {
  if (schema === null || typeof schema !== "object" || !JSON.stringify(schema).includes('"$ref"')) return schema
  const own = weigh(schema)
  for (const nest of [32, 2, 1]) {
    const { out, took, fits } = writtenOut(schema, nest, 4 * own + Math.min(4 << 20, room.left))
    room.left = Math.max(0, room.left - Math.max(0, took - own))
    if (fits) return breakRefLoops(out, room.loops).schema
  }
  return breakRefLoops(writtenOut(schema, 0, Infinity).out, room.loops).schema
}

// writtenOut is root with its $refs written out nest deep, one inside the
// next; took is what that took, as weigh counts, and fits whether it is within
// most: out is no whole schema when it isn't.
function writtenOut(root, nest, most) {
  let took = 0
  const walk = (s, open, depth) => {
    if (took > most) return null
    if (Array.isArray(s)) return s.map((v) => walk(v, open, depth))
    if (s === null || typeof s !== "object") return s
    if ((took += weighOwn(s)) > most) return null
    let out = s
    if (typeof s.$ref === "string" && !(DEF_REF.test(s.$ref) && pointerTarget(root, s.$ref) !== undefined)) {
      const t = pointerTarget(root, s.$ref)
      if (t !== null && typeof t === "object" && !Array.isArray(t)) {
        const { $ref, ...notes } = s
        if (open.includes($ref) || depth >= nest) return typeof t.type === "string" ? { ...notes, type: t.type } : notes
        return walk({ ...t, ...notes }, [...open, $ref], depth + 1)
      }
    }
    out = { ...s }
    for (const k of SCHEMA_MAPS)
      if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k]))
        out[k] = Object.fromEntries(Object.entries(out[k]).map(([n, v]) => [n, walk(v, open, depth)]))
    for (const k of SCHEMA_ONE) if (out[k] && typeof out[k] === "object") out[k] = walk(out[k], open, depth)
    for (const k of SCHEMA_LISTS) if (Array.isArray(out[k])) out[k] = out[k].map((v) => walk(v, open, depth))
    return out
  }
  const out = walk(root, [], 0)
  return { out, took, fits: took <= most }
}

// noSurrogatePatterns is a tool's parameters with each pattern that names
// a UTF-16 surrogate left out. Command Code turns the whole request away
// for one: 400 "Invalid schema for function "mcp__rea__close_binary": a
// surrogate-range regex is not a valid regex" (Roing, #1604), REA's
// path guard ^[^\uD800-\uDFFF]*$, which WorkBuddy AI's DeepSeek refuses
// too (#1080). A regex that matches code points has no surrogates to name,
// so there is nothing to spell it as instead; the guard only narrows what
// a call may hold, and the tool's server still checks it. Only a pattern
// where a schema has one is looked at (a property named pattern, Grep's,
// is a property), every other keyword and pattern goes as it came, and
// the schema is copied where it changes, so the caller's is untouched.
const SURROGATE = /\\\\|\\u(?:[dD][89a-fA-F][0-9a-fA-F]{2}|\{0*[dD][89a-fA-F][0-9a-fA-F]{2}\})|\\x\{0*[dD][89a-fA-F][0-9a-fA-F]{2}\}|[\uD800-\uDFFF]/gu
const MAYBE_SURROGATE = /\\[ux]|[\uD800-\uDFFF]/u
const namesSurrogate = (p) => MAYBE_SURROGATE.test(p) && [...p.matchAll(SURROGATE)].some((m) => m[0] !== "\\\\")

const SCHEMA_KIND = new Map([...SCHEMA_MAPS.map((k) => [k, "map"]), ...SCHEMA_ONE.map((k) => [k, "one"]), ...SCHEMA_LISTS.map((k) => [k, "list"])])

function noSurrogatePatterns(schema) {
  const each = (s) => {
    let out = s
    for (let i = 0; i < s.length; i++) {
      const v = walk(s[i])
      if (v !== s[i]) (out === s ? (out = [...s]) : out)[i] = v
    }
    return out
  }
  const walk = (s) => {
    if (s === null || typeof s !== "object") return s
    if (Array.isArray(s)) return each(s)
    let out = s
    for (const k in s) {
      const v = s[k]
      if (k === "pattern") {
        if (typeof v === "string" && namesSurrogate(v)) {
          if (out === s) out = { ...s }
          delete out.pattern
        }
        continue
      }
      const kind = SCHEMA_KIND.get(k)
      if (!kind || v === null || typeof v !== "object") continue
      let next = v
      if (kind === "list") next = Array.isArray(v) ? each(v) : v
      else if (kind === "one") next = walk(v)
      else if (!Array.isArray(v))
        for (const n in v) {
          const w = walk(v[n])
          if (w !== v[n]) (next === v ? (next = { ...v }) : next)[n] = w
        }
      if (next !== v) (out === s ? (out = { ...s }) : out)[k] = next
    }
    return out
  }
  return walk(schema)
}

// generateBody is a chat completion request as the CLI asks
// /v1/generate, with no structure, branch or status behind it. The
// working directory and whether it is a git repository are the agent's as
// magpie tells them (place, yetone magpie-community/plugins#86); untold,
// the CLI's config outside a git repository, in the user's home. The system
// is this computer's, or the agent's own when it is on another (placeSaid).
function generateBody(chat, place = {}) {
  const system = []
  const messages = []
  const names = {} // a tool call's id → its tool
  let results = null
  const flush = () => {
    if (results?.length) messages.push({ role: "tool", content: results })
    results = null
  }
  for (const m of chat.messages ?? []) {
    if (m.role === "system" || m.role === "developer") {
      system.push(textOf(m.content))
      continue
    }
    if (m.role === "tool") {
      results ??= []
      results.push({
        type: "tool-result",
        toolCallId: m.tool_call_id,
        toolName: names[m.tool_call_id] || "unknown",
        output: { type: "text", value: textOf(m.content) },
      })
      continue
    }
    flush()
    if (m.role === "assistant") {
      const parts = []
      const thought = m.reasoning_content ?? m.reasoning
      if (typeof thought === "string" && thought) parts.push({ type: "reasoning", text: thought })
      const t = textOf(m.content)
      if (t) parts.push({ type: "text", text: t })
      for (const c of m.tool_calls ?? []) {
        names[c.id] = c.function?.name
        parts.push({ type: "tool-call", toolCallId: c.id, toolName: c.function?.name, input: parseArgs(c.function?.arguments) })
      }
      if (parts.length) messages.push({ role: "assistant", content: parts })
      continue
    }
    const parts = []
    if (typeof m.content === "string") {
      if (m.content) parts.push({ type: "text", text: m.content })
    } else
      for (const p of m.content ?? []) {
        if (p?.type === "text" && p.text) parts.push({ type: "text", text: p.text })
        else if (p?.type === "image_url") {
          const im = imagePart(p)
          if (im) parts.push(im)
        }
      }
    if (parts.length) messages.push({ role: "user", content: parts })
  }
  flush()
  const google = isGoogle(chat.model)
  const room = googleRoom()
  const tools = (chat.tools ?? [])
    .filter((t) => t?.type === "function" && t.function?.name)
    .map((t) => ({
      name: t.function.name,
      description: t.function.description ?? "",
      input_schema: noSurrogatePatterns(google ? googleSchema(t.function.parameters ?? { type: "object", properties: {} }, room) : t.function.parameters ?? { type: "object", properties: {} }),
    }))
  const params = {
    model: chat.model,
    messages,
    tools,
    system: system.join("\n\n"),
    // within what Command Code takes: more is refused, the whole request
    // with it
    max_tokens: Math.min(chat.max_completion_tokens || chat.max_tokens || MAX_TOKENS, MAX_OUTPUT),
    stream: true,
  }
  if (typeof chat.temperature === "number") params.temperature = chat.temperature
  // off ("none", or a client's "off") is not known to be taken here: it
  // is sent as nothing, the model's own default
  const effort = chat.reasoning_effort
  if (effort && effort !== "none" && effort !== "off") params.reasoning_effort = fitEffort(effort, GO_EFFORTS[chat.model] ?? [])
  const d = new Date()
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  return {
    config: {
      workingDir: place.dir || homedir(),
      date,
      environment: place.platform ?? process.platform,
      structure: [],
      isGitRepo: place.git === "yes",
      currentBranch: "",
      mainBranch: "",
      gitStatus: "",
      recentCommits: [],
    },
    memory: null,
    taste: null,
    skills: null,
    permissionMode: "standard",
    params,
  }
}

// ZDR is the header that asks for Zero Data Retention, and ZDR_OPTION the
// provider's switch for it in magpie (auth.options, read through
// input.magpie.option).
const ZDR = "x-cmd-zdr"
const ZDR_OPTION = "zdr"

// zdrOn says whether requests ask for Zero Data Retention: magpie's switch
// for it, read at each request so a change needs no restart, or CMD_ZDR
// as the CLI reads it ("1" alone; isCmdZdrEnabled).
function zdrOn(magpie) {
  try {
    if (magpie?.option?.(ID, ZDR_OPTION) === true) return true
  } catch {}
  return process.env.CMD_ZDR === "1"
}

// projectSlug is the CLI's x-project-slug for a working directory: its
// last segment, "root" when it has none (getProjectDirName's slugify of
// basename(cwd)); a Windows folder's too, as the CLI's win32 basename
// splits it. A name a header can't carry (past Latin-1: the CLI's own
// request fails there, Node refusing the header) goes percent-encoded.
function projectSlug(dir) {
  const name = basename(String(dir || homedir()).replaceAll("\\", "/")) || "root"
  return /^[\x20-\x7e\xa0-\xff]*$/.test(name) ? name : encodeURIComponent(name)
}

// generateHeaders are the CLI's own (buildCommandAuthHeaders), with its
// x-cmd-zdr: 1 when ZDR is on; the project slug is the working folder's
// name, as the CLI's is, and x-session-id the conversation's (sessionOf),
// as the CLI's is its session's.
const generateHeaders = (key, zdr = false, place = {}) => ({
  "Content-Type": "application/json",
  "User-Agent": "cli",
  "x-command-code-version": CLI_VERSION,
  "x-cli-environment": "production",
  "x-cli-surface": "cli",
  "x-project-slug": place.slug ?? projectSlug(place.dir),
  "x-taste-learning": "false",
  "x-session-id": place.session ?? sessionOf(new Headers(), key),
  Authorization: `Bearer ${key}`,
  ...(zdr ? { [ZDR]: "1" } : {}),
})

// QUOTA_WORDS are magpie's quotaWords (internal/gateway/fallback.go): a
// message already in them isn't said again as out of credits.
const QUOTA_WORDS = /quota|insufficient|balance|credit|billing|exceeded|rate.?limit|usage.?limit|limit.?reached|hit your .*limit|limit.{0,24}resets|too many requests|overloaded|余额|额度|欠费|限流|频率|套餐|用量|上限/i

// failure is the status and message for a failure, from Command Code's
// {"error":{"type","message"}} or its text: a model the plan hasn't is a
// 403, credits run out a 402, a window's limit a 429.
function failure(status, text) {
  let msg = ""
  try {
    const j = JSON.parse(text)
    const err = j?.error && typeof j.error === "object" ? JSON.stringify(j.error) : j?.error
    msg = [j?.error?.message, j?.message, err].find((s) => s != null && String(s).trim()) ?? ""
  } catch {}
  // an empty body is its status's name, as Go's http.StatusText says it:
  // an empty 429 reads "Too Many Requests", which quotaWords knows
  msg = String(msg || text || "").trim() || statusText(status)
  if (msg.length > 600) msg = msg.slice(0, 600)
  const low = msg.toLowerCase()
  if (msg.includes("MODEL_NOT_IN_PLAN:")) {
    status = 403
    msg = "Model not in plan: " + msg.replace("MODEL_NOT_IN_PLAN:", "").trim()
  } else if (low.includes("model_not_in_plan")) status = 403
  else if (low.includes("premium_credits_exhausted") || low.includes("insufficient credits")) {
    status = 402
    msg = msg.replace("PREMIUM_CREDITS_EXHAUSTED:", "").trim()
    if (!QUOTA_WORDS.test(msg)) msg = "out of credits: " + msg
  } else if (msg.includes("RATE_LIMITED") || low.includes("usage limit") || low.includes("window_limit")) {
    if (status < 400 || status === 500) status = 429
  }
  if (status < 400 || status > 599) status = 502
  return { status, message: msg }
}

// streamError is an error line's status and message: a string, or
// {message, statusCode}, whose message may hold the HTTP error it was.
function streamError(e) {
  let msg = typeof e === "string" ? e : e?.message ?? ""
  let status = typeof e === "object" ? Number(e?.statusCode) || 0 : 0
  msg ||= "Stream error"
  const i = msg.indexOf("{")
  if (i >= 0) {
    try {
      const j = JSON.parse(msg.slice(i))
      const n = parseInt(msg.slice(0, i).trim(), 10)
      if (n >= 400) status = n
      if (j?.error?.message) msg = j.error.message
    } catch {}
  }
  const f = failure(status || 500, msg)
  // a ZDR request for a model no upstream that keeps nothing serves: its
  // type goes on with it, as the Provider API's 422 says it
  // ({"type":"cmd_zdr_no_providers","code":"CMD_ZDR_NO_PROVIDERS",
  // "statusCode":400} on /v1/generate)
  if (typeof e === "object" && (e?.type === "cmd_zdr_no_providers" || e?.code === "CMD_ZDR_NO_PROVIDERS")) f.type = "cmd_zdr_no_providers"
  return f
}

// errorResponse is a failure as the built-in answered it, the account
// kept (told then marks a 401 for a key whoami refuses).
const errorResponse = ({ status, message, type }) =>
  new Response(JSON.stringify({ error: { message, type: type || "commandcode_error", code: status } }), {
    status,
    headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" },
  })

// kept is a Provider API answer, as it came, saying the account is kept.
function kept(res) {
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set("X-Magpie-Sign-In", "kept")
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

// told is an answer as kept gives it, but a 401 for a key whoami refuses
// too says the sign-in expired, so magpie marks the account signed out and
// offers to sign it in again. Any other 401 (a model, a plan) and every
// other answer keep the account as the built-in did.
async function told(key, res) {
  const out = kept(res)
  if (out.status === 401 && (await keyRefused(key))) out.headers.set("X-Magpie-Sign-In", "expired")
  return out
}

// lines reads the reply a JSON object a line.
async function* lines(body) {
  const dec = new TextDecoder()
  let buf = ""
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true })
    let n
    while ((n = buf.indexOf("\n")) >= 0) {
      const s = buf.slice(0, n).trim()
      buf = buf.slice(n + 1)
      if (s) yield s
    }
  }
  if (buf.trim()) yield buf.trim()
}

const FINISH = { "tool-calls": "tool_calls", length: "length", "content-filter": "content_filter" }

// CUT_SHORT_NOTE ends a streamed reply Command Code stopped sending
// before its finish line (as zen-free does, #91): magpie's gateway can't go
// on with a Chat Completions reply, and failing it would throw away what
// the client was already shown. Only for a client that speaks Chat
// (speaksChat): one that speaks another API is given the error, which its
// agent asks again on, where the note and a stop end its turn (#2685).
const CUT_SHORT_NOTE = "(The reply was cut short: Command Code closed the stream before it finished. Ask again to go on.)"

// speaksChat says whether the agent that asked speaks Chat Completions
// itself: magpie names the API it speaks (x-magpie-caller-api), as it makes
// a Messages (Claude Code), Responses (Codex) or Gemini request over into a
// Chat one. With no such header (OpenCode, an older magpie) it does.
const speaksChat = (headers) => (new Headers(headers ?? {}).get("x-magpie-caller-api") || "chat") === "chat"

// events turns the reply's lines into chat completion pieces: text,
// reasoning, whole tool calls, then the finish with the usage. A reply
// with no finish line was cut short: { cut } when it said something
// (its tool calls come whole, never half written), else an error.
async function* events(body) {
  let tools = 0
  let cacheWrite = 0
  let said = false
  let wrote = false
  for await (const s of lines(body)) {
    let l
    try {
      l = JSON.parse(s)
    } catch {
      continue
    }
    switch (l.type) {
      case "text-delta":
        if (l.text) {
          said = wrote = true
          yield { text: l.text }
        }
        break
      case "reasoning-delta":
        if (l.text) {
          said = true
          yield { reasoning: l.text }
        }
        break
      case "tool-call": {
        if (l.providerExecuted) break // run by the server, its result beside it
        let input = l.input ?? l.args
        input = typeof input === "string" ? parseArgs(input) : input ?? {}
        said = true
        // a model names one " read" now and then: no agent's tool (plugins#3002)
        const name = l.toolName?.trim() || l.toolName
        yield { tool: { index: tools++, id: l.toolCallId || "call_" + randomBytes(12).toString("hex"), name, args: JSON.stringify(input) } }
        break
      }
      case "cache-write-tokens":
        cacheWrite = Math.max(cacheWrite, l.cacheWriteTokens ?? 0)
        break
      case "finish": {
        const t = l.totalUsage ?? {}
        const d = t.inputTokenDetails ?? {}
        let stop = FINISH[l.finishReason] ?? "stop"
        if (tools > 0 && stop === "stop") stop = "tool_calls"
        const input = t.inputTokens ?? 0 // the AI SDK's counts the cache in it, as OpenAI's does
        yield {
          stop,
          usage: {
            prompt_tokens: input,
            completion_tokens: t.outputTokens ?? 0,
            total_tokens: input + (t.outputTokens ?? 0),
            prompt_tokens_details: { cached_tokens: d.cacheReadTokens ?? 0, cache_write_tokens: Math.max(cacheWrite, d.cacheWriteTokens ?? 0) },
            completion_tokens_details: { reasoning_tokens: t.outputTokenDetails?.reasoningTokens ?? 0 },
          },
        }
        return
      }
      case "abort":
        yield { stop: "stop" }
        return
      case "error":
        yield { error: streamError(l.error) }
        return
    }
  }
  const error = { status: 502, message: "the reply ended before it was complete" }
  yield said ? { cut: tools > 0 ? "tool_calls" : "stop", wrote, error } : { error }
}

// generate answers a chat completion through /v1/generate. noted says that
// a streamed reply cut short after its text ends with CUT_SHORT_NOTE. One
// cut short after a tool call does either way: its calls come whole, so the
// agent runs them and goes on by itself.
async function generate(key, chat, signal, place, zdr = false, noted = true) {
  const res = await fetch(API + "/v1/generate", {
    method: "POST",
    headers: generateHeaders(key, zdr, place),
    body: JSON.stringify(generateBody(chat, place)),
    signal,
  })
  if (!res.ok) return errorResponse(failure(res.status, (await res.text()).slice(0, 1 << 20)))
  const id = "chatcmpl-" + randomBytes(12).toString("hex")
  const created = Math.floor(Date.now() / 1000)
  const it = events(res.body)
  // the first piece before the answer's status: a reply that fails
  // straight away keeps its status
  const first = await it.next()
  if (first.value?.error) return errorResponse(first.value.error)

  if (!chat.stream) {
    const msg = { role: "assistant", content: "" }
    let reasoning = ""
    const calls = []
    let stop = "stop"
    let usage
    for (let r = first; !r.done; r = await it.next()) {
      const e = r.value
      if (e.error) return errorResponse(e.error)
      if (e.text) msg.content += e.text
      if (e.reasoning) reasoning += e.reasoning
      if (e.tool) calls.push({ id: e.tool.id, type: "function", function: { name: e.tool.name, arguments: e.tool.args } })
      if (e.stop) [stop, usage] = [e.stop, e.usage]
    }
    if (reasoning) msg.reasoning_content = reasoning
    if (calls.length) msg.tool_calls = calls
    return Response.json({ id, object: "chat.completion", created, model: chat.model, choices: [{ index: 0, message: msg, finish_reason: stop }], ...(usage ? { usage } : {}) })
  }

  const enc = new TextEncoder()
  const chunk = (delta, finish_reason = null, extra = {}) =>
    enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: chat.model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`)
  let pending = first
  let began = false
  const stream = new ReadableStream({
    async pull(ctl) {
      const r = pending ?? (await it.next())
      pending = null
      if (!began) {
        began = true
        ctl.enqueue(chunk({ role: "assistant", content: "" }))
      }
      if (r.done) {
        ctl.enqueue(enc.encode("data: [DONE]\n\n"))
        return ctl.close()
      }
      const e = r.value
      if (e.text) ctl.enqueue(chunk({ content: e.text }))
      else if (e.reasoning) ctl.enqueue(chunk({ reasoning_content: e.reasoning }))
      else if (e.tool) ctl.enqueue(chunk({ tool_calls: [{ index: e.tool.index, id: e.tool.id, type: "function", function: { name: e.tool.name, arguments: e.tool.args } }] }))
      else if (e.stop) ctl.enqueue(chunk({}, e.stop, e.usage ? { usage: e.usage } : {}))
      else if (e.cut && (noted || e.cut === "tool_calls")) {
        // the client has its start: a shorter turn that says so, not a lost one
        ctl.enqueue(chunk({ content: (e.wrote ? "\n\n" : "") + CUT_SHORT_NOTE }))
        ctl.enqueue(chunk({}, e.cut))
        ctl.enqueue(enc.encode("data: [DONE]\n\n"))
        ctl.close()
      } else if (e.error) {
        ctl.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: e.error.message, code: e.error.status } })}\n\n`))
        ctl.close()
      }
    },
    cancel() {
      it.return?.()
    },
  })
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } })
}

// webpAsPng is a DeepSeek model's request with each WebP image sent inline
// written as a PNG instead. Command Code's Provider API refuses a WebP
// image to a DeepSeek model with 400 invalid_request_error, whatever type
// the data URL declares, while the same image as PNG or JPEG passes
// (plugins#3059, liu1cun, on deepseek/deepseek-v4.1-flash). DeepSeek
// Harness sends pictures with transparency as WebP, so such a turn failed.
// The image is known by its bytes (RIFF....WEBP), not by the declared
// type. PNG keeps transparency. Other models, PNG and JPEG images, images
// given by URL, and a host without Bun.Image or an image it can't read go
// as they came. The same object when nothing changes.
//
// An image may come from a page or a tool the agent read, and every turn
// sends it again: 34 bytes of WebP can say 16383x16383, which took 2 GB
// and 17 s of the one process all plugins share. So one over WEBP.pixels
// (~4 bytes each once decoded, a 200 MB ceiling) is refused by its header,
// unread, and a request's images together get WEBP.ms and WEBP.chars of
// PNG. What is past a limit, or left when the agent has gone, goes as it
// came.
const DEEPSEEK_MODEL = /(^|\/)deepseek[-/]/i
const WEBP = { pixels: 50_000_000, ms: 60_000, chars: 128 * 1024 * 1024 }

function webpBytes(url) {
  if (typeof url !== "string") return null
  const m = /^data:[^,]*;base64,(.*)$/is.exec(url)
  if (!m) return null
  // the first 12 bytes tell; the rest is decoded for a WebP only, as every
  // turn sends the conversation's pictures again
  const b = Buffer.from(m[1].slice(0, 16), "base64")
  if (b.length < 12 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null
  return Buffer.from(m[1], "base64")
}

// work is one request's: the images done, and what is left of its limits
async function pngDataUrl(bytes, work) {
  const key = bytes.toString("base64")
  if (work.done.has(key)) return work.done.get(key)
  let out = null
  const I = globalThis.Bun?.Image
  if (typeof I === "function" && !work.signal?.aborted && Date.now() < work.until) {
    try {
      const png = await new I(bytes, { maxPixels: WEBP.pixels }).png().bytes()
      const chars = Math.ceil(png.length / 3) * 4
      if (chars <= work.chars) {
        work.chars -= chars
        out = "data:image/png;base64," + Buffer.from(png).toString("base64")
      }
    } catch {
      out = null
    }
  }
  work.done.set(key, out)
  return out
}

// imageUrlGone is an image part's URL as PNG when it is a WebP sent
// inline, else the URL as it came. url is a string or {url}.
async function imageUrlGone(url, work) {
  const s = typeof url === "string" ? url : url?.url
  const bytes = webpBytes(s)
  if (!bytes) return url
  const png = await pngDataUrl(bytes, work)
  if (!png) return url
  return typeof url === "string" ? png : { ...url, url: png }
}

async function partsGone(parts, work) {
  if (!Array.isArray(parts)) return parts
  let changed = false
  const out = []
  for (const p of parts) {
    if ((p?.type === "image_url" || p?.type === "input_image") && p.image_url !== undefined) {
      const u = await imageUrlGone(p.image_url, work)
      if (u !== p.image_url) {
        changed = true
        out.push({ ...p, image_url: u })
        continue
      }
    }
    out.push(p)
  }
  return changed ? out : parts
}

async function webpAsPng(body, signal) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !DEEPSEEK_MODEL.test(String(body.model ?? ""))) return body
  const work = { done: new Map(), until: Date.now() + WEBP.ms, chars: WEBP.chars, signal }
  let out = body
  if (Array.isArray(body.messages)) {
    let changed = false
    const messages = []
    for (const m of body.messages) {
      const c = await partsGone(m?.content, work)
      if (c !== m?.content) {
        changed = true
        messages.push({ ...m, content: c })
      } else messages.push(m)
    }
    if (changed) out = { ...out, messages }
  }
  if (Array.isArray(body.input)) {
    let changed = false
    const input = []
    for (const item of body.input) {
      let next = item
      if (item && typeof item === "object") {
        const c = await partsGone(item.content, work)
        if (c !== item.content) next = { ...next, content: c }
        const o = await partsGone(item.output, work)
        if (o !== item.output) next = { ...next, output: o }
      }
      if (next !== item) changed = true
      input.push(next)
    }
    if (changed) out = { ...out, input }
  }
  return out
}

// providerBody is the chat completion chat as the Provider API is sent it,
// or undefined when it goes as it came: off, magpie's none or a client's
// "off", is "off" for a model that turns thinking off (THINK_OFF), and
// left out for any other, which refuses both "none" and "off" (#334). A
// Google model's tools have the $refs Google can't take written out
// (googleSchema), and every model's a pattern naming a surrogate left out
// (noSurrogatePatterns). A model that wants its reasoning back
// (wantsReasoning) has it on each assistant message (withReasoningBack).
function providerBody(chat) {
  let out = chat
  if (wantsReasoning(chat?.model)) {
    const messages = withReasoningBack(chat.messages)
    if (messages !== chat.messages) out = { ...chat, messages }
  }
  const e = chat?.reasoning_effort
  if ((e === "none" || e === "off") && !(e === "off" && THINK_OFF.has(chat.model))) {
    out = { ...out }
    if (THINK_OFF.has(chat.model)) out.reasoning_effort = "off"
    else delete out.reasoning_effort
  }
  if (Array.isArray(chat?.tools)) {
    const google = isGoogle(chat.model)
    const room = googleRoom()
    let changed = false
    const tools = chat.tools.map((t) => {
      const p = t?.function?.parameters
      const g = noSurrogatePatterns(google ? googleSchema(p, room) : p)
      if (g === p) return t
      changed = true
      return { ...t, function: { ...t.function, parameters: g } }
    })
    if (changed) out = { ...out, tools }
  }
  return out === chat ? undefined : JSON.stringify(out)
}

// systemOne asks Command Code's System One as the CLI asks it: the
// question magpie sent ({model, state, questions}), its model as the CLI
// names it, with the CLI's headers. Its answer ({model, answers, usage})
// goes back as it came; a refusal as the built-in's are.
async function systemOne(key, init, input, place, zdr) {
  let ask
  try {
    const b = init.body ?? (input instanceof Request ? await input.clone().text() : undefined)
    ask = JSON.parse(typeof b === "string" ? b : new TextDecoder().decode(b))
    if (ask === null || typeof ask !== "object" || Array.isArray(ask)) throw 0
  } catch {
    return { res: errorResponse({ status: 400, message: "a decision model takes a JSON request, not a prompt" }) }
  }
  const model = JEV_NAMES[String(ask.model ?? "").toLowerCase()] ?? ask.model ?? JEV
  const res = await fetch(SYSTEM_ONE, {
    method: "POST",
    headers: { ...generateHeaders(key, zdr, place), "x-command-code-version": SYSTEM_ONE_CLI },
    body: JSON.stringify({ ...ask, model }),
    signal: init.signal,
  })
  if (res.ok) return { res: kept(res) }
  const text = (await res.text()).slice(0, 1 << 20)
  return { res: errorResponse(failure(res.status, text)), go: GO_NO_API.test(text) }
}

// ---- web search: /v1/web-search ------------------------------------------------

// The CLI's web_search tool is run by Command Code's own service, not the
// model's vendor, so it serves every model and every plan the CLI runs on
// (commandcode.ai/docs/reference/tools#web; plugins#1836, boa-z). The CLI
// asks it as it asks /v1/generate: POST /v1/web-search with its own
// headers (buildCommandAuthHeaders, x-cmd-zdr: 1 under ZDR) and {query,
// numResults, allowedDomains?, blockedDomains?}, numResults 1 to 10, 5
// when none is asked (createWebSearchTool and clampNumResults, the same in
// command-code 1.100.3). It answers {results: [{title, url,
// snippet}]}; the CLI lists those and nothing else, and so does this.
const WEB_SEARCH = API + "/v1/web-search"
const SEARCH_MIN_QUERY = 2
const SEARCH_RESULTS = { min: 1, max: 10, none: 5 }

// searchCount is the CLI's clampNumResults.
const searchCount = (n) => {
  const v = Number(n)
  return Number.isFinite(v) && v > 0 ? Math.min(SEARCH_RESULTS.max, Math.max(SEARCH_RESULTS.min, Math.round(v))) : SEARCH_RESULTS.none
}

// webSearch is magpie's search hook (auth: this provider): the account
// magpie chose, its query asked as the CLI asks it. A refusal throws its
// status (401, 402, 403, 429…), which rests the account for search only.
async function webSearch({ query, count } = {}, ctx = {}, magpie) {
  const q = typeof query === "string" ? query.trim() : ""
  if (q.length < SEARCH_MIN_QUERY) throw new Error(`a web search needs a query of at least ${SEARCH_MIN_QUERY} characters`)
  const auth = await ctx.getAuth?.()
  if (auth?.type !== "api" || !auth.key) throw new Error("not signed in to Command Code")
  const key = await liveKey(auth)
  const n = searchCount(count)
  const res = await fetch(WEB_SEARCH, {
    method: "POST",
    headers: generateHeaders(key, zdrOn(magpie)),
    body: JSON.stringify({ query: q, numResults: n }),
    signal: ctx.abort,
  })
  if (!res.ok) {
    const f = failure(res.status, (await res.text()).slice(0, 1 << 20))
    const e = new Error(f.message)
    e.status = f.status
    const after = res.headers.get("retry-after")
    if (after) e.retryAfter = after
    throw e
  }
  const body = await res.json()
  const rs = Array.isArray(body?.results) ? body.results : []
  return rs
    .filter((r) => r && typeof r === "object" && typeof r.url === "string" && r.url)
    .slice(0, n)
    .map((r) => ({ title: String(r.title ?? ""), url: r.url, text: String(r.snippet ?? "") }))
}

// ---- Claude Code's billing line ----------------------------------------------

// BILLING_LINE is Claude Code's billing line, which opens its system prompt
// (a block of its own, or the head of one): "x-anthropic-billing-header:
// cc_version=…; cc_entrypoint=…; cch=…;", and with a first-party base URL
// also cc_prompt_id, cc_prompt_index and cc_turn_index. It is for Anthropic,
// and cch and the turn's fields change every turn (#1782, as kiro's #1774).
const BILLING_LINE = /^x-anthropic-billing-header:[^\n]*(?:\n|$)/
const BILLING_MARK = "x-anthropic-billing-header:"
// MODEL_API are the paths a model is asked at, on any of the three APIs
const MODEL_API = /\/(messages(\/count_tokens)?|responses|chat\/completions)\/?$/

// bareContent is a message's content (a string or a list of parts) without
// the billing line at its head: a part that was only the line goes, and one
// with text after it keeps that text and its other fields, its cache mark
// among them. It is the same value when there was no line.
function bareContent(c) {
  if (typeof c === "string") return c.replace(BILLING_LINE, "")
  if (!Array.isArray(c)) return c
  let changed = false
  const out = c.flatMap((p) => {
    if (typeof p?.text !== "string" || !BILLING_LINE.test(p.text)) return [p]
    changed = true
    const rest = p.text.replace(BILLING_LINE, "")
    return rest ? [{ ...p, text: rest }] : []
  })
  return changed ? out : c
}
const isEmpty = (c) => c === "" || (Array.isArray(c) && !c.length)

// withoutBillingLine is a request body without Claude Code's billing line at
// the head of its instructions, on each API a model is asked on: Anthropic's
// messages (system), Responses (instructions, and input's system and
// developer messages) and chat completions (messages' system and developer
// messages). The upstream reads the instructions first, so with the line
// there every turn's request differed from its first characters on and the
// upstream's prefix cache missed on every call. The product's own clients
// send nothing like it. A mention of it anywhere but the head of a block is
// the caller's text and stays. The body is the same object when it had no
// such line.
function withoutBillingLine(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  let out = body
  const put = (k, v) => {
    if (v === body[k]) return
    if (out === body) out = { ...body }
    if (isEmpty(v)) delete out[k]
    else out[k] = v
  }
  if (body.system !== undefined) put("system", bareContent(body.system))
  if (typeof body.instructions === "string") put("instructions", bareContent(body.instructions))
  for (const k of ["messages", "input"]) {
    if (!Array.isArray(body[k])) continue
    let changed = false
    const list = body[k].flatMap((m) => {
      if (m?.role !== "system" && m?.role !== "developer") return [m]
      const c = bareContent(m.content)
      if (c === m.content) return [m]
      changed = true
      return isEmpty(c) ? [] : [{ ...m, content: c }]
    })
    if (!changed) continue
    if (out === body) out = { ...body }
    out[k] = list
  }
  return out
}

// billingLineGone is the body of a request to a model without Claude Code's
// billing line (withoutBillingLine), and a Responses one as responsesBody
// and withoutMuseNoneTools have it, or undefined when it goes as it came:
// not a model's API, not JSON, or nothing to change in it.
// MUSE Responses rejects non-empty tools when tool_choice is "none" (HTTP 400
// invalid_request_error, e.g. OpenClaw compaction; plugins#2633). Keep
// tool_choice: "none" and historical input items; drop only tools.
const MUSE_MODEL = /^meta\/muse-/
function withoutMuseNoneTools(body) {
  if (body && typeof body === "object" && body.tool_choice === "none" && Array.isArray(body.tools) && body.tools.length && MUSE_MODEL.test(String(body.model ?? ""))) {
    const out = { ...body }
    delete out.tools
    return out
  }
  return body
}

// responsesBody is a Responses request as the Provider API is sent it,
// the chat completion's rules (providerBody) on Responses' fields: off,
// magpie's none or a client's "off" (reasoning.effort), is "off" for a
// model that turns thinking off (THINK_OFF) and left out for any other,
// and a function tool's parameters have a Google model's $refs written
// out (googleSchema) and every model's surrogate patterns left out
// (noSurrogatePatterns). Before 0.1.34 a model on chat completions and
// Responses was listed on chat completions alone, so Codex's requests
// reached providerBody translated; they come here as they were sent now.
// The custom calls of one without tools are a function's
// (customCallsAsFunctions). The same object when nothing changes.
function responsesBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  let out = body
  const model = String(body.model ?? "")
  const e = body.reasoning?.effort
  if ((e === "none" || e === "off") && !(e === "off" && THINK_OFF.has(model))) {
    const reasoning = { ...body.reasoning }
    if (THINK_OFF.has(model)) reasoning.effort = "off"
    else delete reasoning.effort
    out = { ...out, reasoning }
  }
  if (Array.isArray(body.tools)) {
    const google = isGoogle(model)
    const room = googleRoom()
    let changed = false
    const tools = body.tools.map((t) => {
      if (t?.type !== "function") return t
      const p = t.parameters
      const g = noSurrogatePatterns(google ? googleSchema(p, room) : p)
      if (g === p) return t
      changed = true
      return { ...t, parameters: g }
    })
    if (changed) out = { ...out, tools }
  }
  return customCallsAsFunctions(out)
}

// customCallsAsFunctions is a Responses request that offers no tool, with
// the custom tool calls of its history (Codex's exec and apply_patch) and
// their results written as a function's: the call's input as {"input": …},
// as magpie writes one it translates. Codex's compaction sends the whole
// history with tools [], and an open model there answers such an item 400
// "invalid_request_error", param "input", or a response.failed, so a long
// Codex task could never be compacted (plugins#2959, shiinakaze, on
// deepseek/deepseek-v4.1-flash; a request that offers the tools passes).
// A result of text parts alone is their text, and one with an image keeps
// its parts. The items' own ids (ctc_…) name the kind they were and are
// left out. OpenAI's models know the kind and keep it. The same object
// when nothing changes.
const OPENAI_MODEL = /^(openai\/)?gpt-/
function customCallsAsFunctions(body) {
  if (!Array.isArray(body.input) || (Array.isArray(body.tools) && body.tools.length) || OPENAI_MODEL.test(String(body.model ?? ""))) return body
  let changed = false
  const input = body.input.map((item) => {
    if (item?.type === "custom_tool_call") {
      changed = true
      const { id: _id, input: said, ...rest } = item
      return { ...rest, type: "function_call", arguments: JSON.stringify({ input: said ?? "" }) }
    }
    if (item?.type === "custom_tool_call_output") {
      changed = true
      const { id: _id, output, ...rest } = item
      const text = Array.isArray(output) && output.every((p) => typeof p?.text === "string")
      return { ...rest, type: "function_call_output", output: text ? output.map((p) => p.text).join("") : (output ?? "") }
    }
    return item
  })
  return changed ? { ...body, input } : body
}

async function billingLineGone(input, init = {}) {
  const req = input instanceof Request ? input : null
  let path = ""
  try {
    path = new URL(req ? req.url : String(input)).pathname
  } catch {}
  if (!MODEL_API.test(path)) return undefined
  let text = init.body ?? (req && req.method !== "GET" && req.method !== "HEAD" ? await req.clone().text() : undefined)
  if (text instanceof ArrayBuffer || ArrayBuffer.isView(text)) text = new TextDecoder().decode(text)
  const responding = /\/responses\/?$/.test(path)
  if (typeof text !== "string" || (!responding && !text.includes(BILLING_MARK))) return undefined
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  let bare = withoutBillingLine(body)
  if (responding) bare = await webpAsPng(responsesBody(withoutMuseNoneTools(bare)), init.signal ?? req?.signal)
  return bare === body ? undefined : JSON.stringify(bare)
}

// ---- the plugin ---------------------------------------------------------------

export const _internal = { WEBP, sessionOf, uuidOf, fallbacks, googleSchema, googleRoom, noSurrogatePatterns, isGoogle, JEV, reasoningAsked, NO_THOUGHT, projectSlug, placeSaid, systemSaid, subsSeen, extraSeen, waits, liveKey, failure, goModels, refuses, GO_MODELS, GO_REFUSED, zdrOn, webSearch, searchCount, WEB_SEARCH }

export async function CommandCodePlugin({ client, magpie } = {}) {
  // isGo keeps a key as Go's, for its models and endpoint: in the
  // subscriptions seen, and saved with the key as usage saves the plan read
  async function isGo(key, auth) {
    const was = subsSeen.get(key)?.sub
    subsSeen.set(key, { sub: { id: was?.plan === "Go" ? was.id : "", plan: "Go" }, at: Date.now() })
    const md = auth?.metadata ?? {}
    if (md.plan === "Go" || !client?.auth?.set) return
    try {
      await client.auth.set({ path: { id: ID }, body: { ...auth, metadata: { ...md, plan: "Go" } } })
    } catch {}
  }
  return {
    auth: {
      provider: ID,
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        const key = await liveKey(auth)
        const saved = auth.metadata?.plan
        return {
          baseURL: BASE,
          apiKey: key,
          headers: { "x-api-key": key },
          // every request signed with the key, both ways Command Code
          // takes it; a Go key's chat completions to /v1/generate
          async fetch(input, init = {}) {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
            const key = await liveKey((await getAuth()) ?? auth)
            headers.set("Authorization", `Bearer ${key}`)
            headers.set("x-api-key", key)
            const place = workPlace(headers)
            // the conversation's session, on every request (sessionOf)
            place.session = sessionOf(headers, key)
            headers.set("CommandCode-Session-Id", place.session)
            // Zero Data Retention, as the CLI asks it; a 422
            // cmd_zdr_no_providers (no upstream that keeps nothing serves
            // the model) goes on to the agent as it came
            const zdr = zdrOn(magpie)
            if (zdr) headers.set(ZDR, "1")
            const path = new URL(url).pathname
            // a decision model's question (magpie's System One), as the
            // CLI sends it: with the CLI's headers, not the chat's
            if (/\/systemone\/?$/.test(path)) {
              const { res, go } = await systemOne(key, init, input, placeSaid(place), zdr)
              if (go) await isGo(key, (await getAuth()) ?? auth)
              return res
            }
            const chatting = /\/chat\/completions$/.test(path)
            const noted = speaksChat(headers)
            let chat
            let stripped = false
            if (chatting) {
              try {
                const b = init.body ?? (input instanceof Request ? await input.clone().text() : undefined)
                chat = JSON.parse(typeof b === "string" ? b : new TextDecoder().decode(b))
              } catch {
                return errorResponse({ status: 400, message: "a request that isn't JSON" })
              }
              // without Claude Code's billing line, on the Provider API and
              // Go's /v1/generate alike (withoutBillingLine)
              const sent = chat
              chat = withoutBillingLine(chat)
              // a WebP image a DeepSeek model refuses goes as a PNG (webpAsPng)
              chat = await webpAsPng(chat, init.signal ?? (input instanceof Request ? input.signal : undefined))
              stripped = chat !== sent
              if ((await planNow(key, saved)) === "Go") return told(key, await generate(key, chat, init.signal, placeSaid(place, chat), zdr, noted))
            }
            // the Provider API's answer goes on as it came, the account
            // kept, unless it is a 401 for a key whoami refuses (told)
            const method = init.method ?? (input instanceof Request ? input.method : "POST")
            // Anthropic's messages and Responses go as they came, but for
            // Claude Code's billing line (billingLineGone)
            const body = chatting ? providerBody(chat) ?? (stripped ? JSON.stringify(chat) : undefined) : await billingLineGone(input, init)
            if (body !== undefined) headers.delete("content-length")
            let res = await (body === undefined
              ? fetch(input, { ...init, headers })
              : fetch(url, { ...init, method, headers, body }))
            if (res.ok) return kept(res)
            let text = await res.text()
            // a model asking for each earlier message's reasoning back, which
            // its list doesn't say: it has it from now on, and this request
            // is asked once more with it
            if (chatting && res.status === 400 && REASONING_ASKED.test(text) && !wantsReasoning(chat?.model)) {
              reasoningAsked.add(String(chat.model))
              const again = providerBody(chat)
              if (again !== undefined && again !== body) {
                res = await fetch(url, { ...init, method, headers, body: again })
                if (res.ok) return kept(res)
                text = await res.text()
              }
            }
            // a Go key the plan wasn't known for (billing/subscriptions slow
            // or failing, nothing saved yet) is refused by the Provider API
            // (#969): it is Go from now on, and a chat completion is asked
            // again where Go is served
            if (GO_NO_API.test(text)) {
              await isGo(key, (await getAuth()) ?? auth)
              if (chatting) return told(key, await generate(key, chat, init.signal, placeSaid(place, chat), zdr, noted))
            }
            return told(key, new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers }))
          },
        }
      },
      // magpie's switches for the provider (#2038): shown in its editor,
      // read with input.magpie.option at each request
      options: [
        {
          key: ZDR_OPTION,
          label: "Zero Data Retention",
          description:
            "Sends x-cmd-zdr: 1, as the CLI's CMD_ZDR=1 does: requests go only to upstreams that keep no prompts or replies. They usually cost more, and a model with no such upstream fails (422 cmd_zdr_no_providers).",
          confirm: "ZDR requests usually cost more, and a model with no zero-data-retention upstream fails instead of falling back.",
        },
      ],
      methods: [
        { type: "oauth", label: "Command Code (browser)", authorize: browserSignIn },
        { type: "oauth", label: "Command Code CLI's sign-in", authorize: cliSignIn },
        { type: "api", label: "API key (commandcode.ai/settings/keys)" },
      ],
      // magpie's: the plan and how much of it is used. A key Command Code
      // turns away marks the account signed out ("expired"), and a clean
      // read takes the mark off ("renewed": the CLI signed in again, its
      // new key read live); a read that fails otherwise leaves it as it is
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return { error: "not signed in", signIn: "kept" }
        const md = auth.metadata ?? {}
        const { out, read, gone, clean } = await usage(await liveKey(auth), md.plan ? { id: md.planId ?? "", plan: md.plan } : undefined)
        if (gone) return { ...out, signIn: "expired" }
        // the plan read is saved with the key, so a start doesn't wait on
        // billing/subscriptions again, for the models, Go's endpoint or this
        if (read && (read.plan !== md.plan || read.id !== (md.planId ?? "")) && client?.auth?.set) {
          try {
            await client.auth.set({ path: { id: ID }, body: { ...auth, metadata: { ...md, plan: read.plan, planId: read.id } } })
          } catch {}
        }
        return { ...out, signIn: clean ? "renewed" : "kept" }
      },
    },
    // the conversation a request belongs to, for the fetch to name its
    // session by (sessionOf). Command Code's requests only.
    "chat.headers": async (input, output) => {
      const id = input?.model?.providerID ?? input?.provider?.info?.id
      if (id !== ID || !input?.sessionID || !output?.headers) return
      output.headers[CONVERSATION] = String(input.sessionID).slice(0, 256)
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: "Command Code Plan",
        npm: CHAT,
        api: BASE,
        // magpie's own field: the provider answers System One (Jev) at
        // its base's /systemone, through the fetch
        decide: true,
        ...was,
        models: { ...Object.fromEntries([...MODELS, JEV_MODEL].map((m) => [m.id, configModel(m)])), ...(was.models ?? {}) },
      }
    },
    // the plan's list: the Provider API's, with what each model is served
    // on, less what the plan refuses (PLAN_MODELS); Go's key has no
    // Provider API: its list is the same one, asked without it, less what
    // Go is refused, and the CLI's table when that can't be had. A plan
    // not read (nothing saved, billing/subscriptions failing) keeps the
    // whole list, and so does an account with credits beyond its plan's.
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        const key = await liveKey(auth)
        const [plan, extra] = await Promise.all([planNow(key, auth.metadata?.plan), extraNow(key)])
        const keep = (id) => extra || !refuses(plan, id)
        if (plan === "Go") {
          let ms = GO_MODELS
          let fell = false
          try {
            ms = await goModels(extra)
          } catch {
            fell = true
          }
          const out = Object.fromEntries(ms.map((m) => [m.id, runtimeModel({ ...m, npm: CHAT })]))
          // the CLI's table stands in: magpie keeps the list it was told
          // last, as the built-in keeps the one it fetched last
          if (fell) out[FELL_BACK] = true
          return withJev(out)
        }
        try {
          const out = Object.fromEntries((await liveModels(key, zdrOn(magpie))).filter((m) => keep(m.id)).map((m) => [m.id, runtimeModel(m)]))
          if (Object.keys(out).length) return withJev(out)
        } catch {}
        // the default list stands in, less what the plan refuses
        const out = Object.fromEntries(Object.entries(provider.models ?? {}).filter(([id]) => keep(id)))
        return Object.assign(withJev(out), { [FELL_BACK]: true })
      },
    },
    // magpie's web search APIs (Settings › Models › Web search): Command
    // Code's own search, as the CLI's web_search asks it, signed in as one
    // of this provider's accounts
    search: {
      commandcode: {
        name: "Command Code",
        auth: ID,
        execute: (args, ctx) => webSearch(args, ctx, magpie),
      },
    },
  }
}
