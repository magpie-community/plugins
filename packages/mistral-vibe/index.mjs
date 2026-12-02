// Mistral Vibe: a Le Chat plan's Vibe allowance, through Mistral's own Vibe
// harness over the Agent Client Protocol (vibe-acp).
//
// Mistral counts a Vibe key's use against the plan's Vibe allowance when it
// comes from Vibe itself, and accepts "the use of Mistral harnesses via ACP
// with third-party tools". So this plugin never sends a model request
// with the key: every request is a turn of a vibe-acp it starts with that
// key (relay.mjs), and Vibe makes the model calls as it always does. The
// one call it makes itself is the card's read of billing (usage.mjs).
//
// Sign-in is Vibe's own browser sign-in (signin.mjs), or a Vibe key pasted
// from console.mistral.ai. The account's card reads the plan's Vibe month
// as Vibe's CLI does (usage.mjs). Where no vibe-acp is installed, signing
// in installs Mistral's release build into the plugin's folder
// (install.mjs); one installed with `uv tool install mistral-vibe` is
// used first.
import fs from "node:fs"
import path from "node:path"
import { readFileSync } from "node:fs"
import { Bridge } from "./relay.mjs"
import { estimateTokens, jsonError } from "./anthropic.mjs"
import { dataDir, findVibeAcp } from "./platform.mjs"
import { installVibeAcp, VIBE_MANUAL } from "./install.mjs"
import { startSignIn } from "./signin.mjs"
import { readUsage } from "./usage.mjs"

export const PROVIDER_ID = "mistral-vibe"
const PROVIDER_NAME = "Mistral Vibe"
const NPM_ANTHROPIC = "@ai-sdk/anthropic"
const BASE_URL = "vibe://local"
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version || "0.0.0"
  } catch {
    return "0.0.0"
  }
})()

// The models Vibe 3.2.0 offers a Le Chat plan's key, until a session says
// what it offers (session/new's model option, kept in models.json).
const KNOWN = {
  "mistral-medium-3.5": { name: "Mistral Medium 3.5", context: 262_144, thinking: ["off", "high"] },
  "mistral-large-4-0": { name: "Mistral Large 4", context: 1_048_576, thinking: ["low", "medium", "high"] },
}
const FALLBACK = Object.entries(KNOWN).map(([id, m]) => ({ id, name: m.name, thinking: m.thinking }))
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]

function offeredFile() {
  return path.join(dataDir(), "models.json")
}

let offered = null
function readOffered() {
  if (offered) return offered
  try {
    const list = JSON.parse(fs.readFileSync(offeredFile(), "utf8"))
    if (Array.isArray(list) && list.length && list.every((m) => m && typeof m.id === "string")) offered = list
  } catch {}
  return offered
}

// keepOffered keeps the models a session offered, for models() to list.
function keepOffered(options) {
  const list = options
    .filter((o) => o && typeof o.value === "string" && o.value)
    .map((o) => ({
      id: o.value,
      name: String(o.name || o.value),
      thinking: Array.isArray(o._meta?.thinking_levels) ? o._meta.thinking_levels.map(String) : [],
    }))
  if (!list.length || JSON.stringify(list) === JSON.stringify(offered)) return
  offered = list
  try {
    const file = offeredFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(list))
    fs.renameSync(tmp, file)
  } catch {}
}

let bridge = null
function theBridge() {
  bridge ??= new Bridge({
    findAcp: () => findVibeAcp(),
    vibeHome: path.join(dataDir(), "home"),
    version: VERSION,
    maxProcs: process.env.VIBE_BRIDGE_MAX_PROCS,
    idleMs: process.env.VIBE_BRIDGE_IDLE_MS,
    toolWaitMs: process.env.VIBE_BRIDGE_TOOL_WAIT_MS,
    onOffered: keepOffered,
  })
  return bridge
}

// closeBridge ends every vibe-acp the plugin started (tests, and exit).
export function closeBridge() {
  bridge?.close()
  bridge = null
}
process.once("exit", closeBridge)

function header(input, init, name) {
  const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined) ?? {})
  return h.get(name)?.trim() || ""
}

// scopeOf keeps apart two conversations that open the same way: magpie's
// session (not its per-request form) and a subagent's name.
function scopeOf(input, init) {
  const raw = header(input, init, "x-magpie-session")
  const session = /^magpie-[0-9a-f]{24}$/.test(raw) ? "" : raw.slice(0, 128)
  const subagent = header(input, init, "x-magpie-subagent").slice(0, 64)
  return `${session}\n${subagent}`
}

function effortOf(body, said) {
  const norm = (v) => {
    const s = String(v || "").trim().toLowerCase()
    return s === "ultra" ? "max" : EFFORTS.includes(s) ? s : ""
  }
  if (body.thinking?.type === "disabled") return "none"
  return norm(said) || norm(body.output_config?.effort) || norm(body.reasoning_effort) || ""
}

async function keyOf(getAuth) {
  let auth = null
  try { auth = typeof getAuth === "function" ? await getAuth() : getAuth } catch {}
  return String(auth?.key || auth?.access || "").trim()
}

async function bodyOf(input, init) {
  const raw = init?.body != null
    ? (typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body))
    : (typeof input?.text === "function" ? await input.text() : "")
  return JSON.parse(raw)
}

// handle answers one request the gateway sends the provider.
export async function handle(input, init = {}, apiKey) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || ""
  let body
  try {
    body = await bodyOf(input, init)
  } catch {
    return jsonError(400, "the request isn't JSON", { noRetry: true })
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.messages)) return jsonError(400, "the request has no messages", { noRetry: true })
  if (/\/count[_-]tokens(?:$|[/?#])/i.test(url)) {
    return new Response(JSON.stringify({ input_tokens: estimateTokens(body) }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  if (!/\/messages(?:$|[?#])/.test(url)) return jsonError(404, `Mistral Vibe serves Anthropic Messages, not ${new URL(url, BASE_URL).pathname}`, { noRetry: true })
  if (!apiKey) {
    return jsonError(401, "not signed in to Mistral Vibe", { noRetry: true, headers: { "X-Magpie-Sign-In": "expired" } })
  }
  return theBridge().handle(body, {
    apiKey,
    effort: effortOf(body, header(input, init, "x-magpie-effort")),
    scope: scopeOf(input, init),
    signal: init.signal,
  })
}

function modelEntry(m) {
  const known = KNOWN[m.id]
  const levels = m.thinking?.length ? m.thinking : known?.thinking ?? []
  const entry = {
    id: m.id,
    name: m.name || known?.name || m.id,
    npm: NPM_ANTHROPIC,
    limit: { context: known?.context ?? 262_144, output: 32_768 },
    api: { id: m.id, url: BASE_URL, npm: NPM_ANTHROPIC },
    capabilities: { attachment: true, input: { text: true, image: true }, output: { text: true } },
  }
  if (levels.length) {
    entry.reasoning = true
    entry.capabilities.reasoning = true
    entry.variants = Object.fromEntries(levels.filter((l) => l !== "off").map((l) => [l, {}]))
    if (levels.includes("off")) entry.variants.none = {}
  }
  return entry
}

export function modelList() {
  const list = readOffered()
  const out = {}
  for (const m of list ?? FALLBACK) out[m.id] = modelEntry(m)
  if (!list) out[Symbol.for("magpie.fellBack")] = true
  return out
}

export const MistralVibePlugin = async () => ({
  auth: {
    provider: PROVIDER_ID,
    // Magpie's hook for the CLI a plugin runs through: signing in on a
    // machine without vibe-acp installs Mistral's build of it first.
    // OpenCode ignores it.
    cli: {
      name: "Mistral Vibe",
      manual: VIBE_MANUAL,
      installed: async () => findVibeAcp() !== null,
      install: async ({ signal } = {}) => {
        if (findVibeAcp()) return
        await installVibeAcp({ signal })
        if (!findVibeAcp()) throw new Error("vibe-acp was installed, but the plugin can't run it")
      },
    },
    // Magpie's usage hook; OpenCode ignores it.
    usage: async (getAuth) => readUsage(await keyOf(getAuth)),
    methods: [
      {
        // Vibe's own browser sign-in: the user signs in on console.mistral.ai
        // in their browser and picks the workspace; the key it makes is the
        // account's.
        type: "oauth",
        label: "Sign in with Mistral",
        labels: { zh: "使用 Mistral 登录", "zh-TW": "使用 Mistral 登入", ja: "Mistral でサインイン", de: "Mit Mistral anmelden" },
        authorize: async () => {
          let s
          try {
            s = await startSignIn()
          } catch (error) {
            return { url: "", instructions: "", method: "auto", callback: async () => ({ type: "failed", error: error.message }) }
          }
          return {
            url: s.url,
            instructions: "",
            method: "auto",
            callback: async () => {
              try {
                return { type: "success", key: await s.wait() }
              } catch (error) {
                return { type: "failed", error: error?.message || String(error) }
              }
            },
          }
        },
      },
      {
        // A Vibe key made on console.mistral.ai (Vibe › API keys).
        type: "api",
        label: "Mistral Vibe key",
        labels: { zh: "Mistral Vibe 密钥", "zh-TW": "Mistral Vibe 金鑰", ja: "Mistral Vibe キー", de: "Mistral-Vibe-Schlüssel" },
        placeholder: "Vibe key from console.mistral.ai",
      },
    ],
    loader: async (getAuth) => ({
      baseURL: BASE_URL,
      apiKey: "mistral-vibe",
      fetch: async (input, init = {}) => {
        try {
          return await handle(input, init, await keyOf(getAuth))
        } catch (error) {
          return jsonError(502, `Mistral Vibe: ${error?.message || error}`)
        }
      },
    }),
  },
  // The provider's name and package, as the plugin's registry row names
  // it; what the user set in their own config is kept.
  config: async (cfg) => {
    cfg.provider ??= {}
    const was = cfg.provider[PROVIDER_ID] ?? {}
    cfg.provider[PROVIDER_ID] = { npm: NPM_ANTHROPIC, ...was, name: was.name || PROVIDER_NAME }
  },
  provider: {
    id: PROVIDER_ID,
    npm: NPM_ANTHROPIC,
    models: async () => modelList(),
  },
})

export default { id: PROVIDER_ID, server: MistralVibePlugin }
