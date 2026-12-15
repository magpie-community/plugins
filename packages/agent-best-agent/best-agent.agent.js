// Best Agent (https://github.com/Simon-He95/best-agent-releases) stores its
// active provider and model in ~/.best-agent/provider.json.
//
// Its Rust Config struct uses #[serde(rename_all = "camelCase", deny_unknown_fields)]
// and rejects conflicting OAuth fields (credentialRef, transportProfile, accountId)
// when connecting with an API key. Clearing those fields to null lets Rust serde
// deserialize them as None while magpie stashes the user's previous values and
// restores them intact on disconnect.
//
// Skills are scanned from ~/.codex/skills and ~/.agents/skills with strict
// O_NOFOLLOW / non-symlink checks and duplicate-name rejection across roots,
// and MCP settings (~/.best-agent/mcp.json) use a strict custom transport
// schema, so library is intentionally omitted.

const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNTYgMjU2IiB3aWR0aD0iMjU2IiBoZWlnaHQ9IjI1NiI+CiAgPGRlZnM+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9Imk0My1wdXR0eSIgeDE9IjAiIHkxPSIwIiB4Mj0iMCIgeTI9IjEiPgogICAgICA8c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjZWRlN2RhIi8+CiAgICAgIDxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iI2JjYjNhMCIvPgogICAgPC9saW5lYXJHcmFkaWVudD4KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0iaTQzLWZhc2NpYSIgeDE9IjAiIHkxPSIwIiB4Mj0iMCIgeTI9IjEiPgogICAgICA8c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjMjMyOTI0Ii8+CiAgICAgIDxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzE3MWIxOCIvPgogICAgPC9saW5lYXJHcmFkaWVudD4KICAgIDxyYWRpYWxHcmFkaWVudCBpZD0iaTQzLXR1YmUiIGN4PSI1MCUiIGN5PSI0NiUiIHI9IjYyJSI+CiAgICAgIDxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiMwYjNhMWUiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSI3MCUiIHN0b3AtY29sb3I9IiMwNDE4MGMiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjMDIwYjA1Ii8+CiAgICA8L3JhZGlhbEdyYWRpZW50PgogICAgPGxpbmVhckdyYWRpZW50IGlkPSJpNDMtcGxhdGUiIHgxPSIwIiB5MT0iMCIgeDI9IjAiIHkyPSIxIj4KICAgICAgPHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI2U4ZTJkNSIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiNjOWMwYWUiLz4KICAgIDwvbGluZWFyR3JhZGllbnQ+CiAgICA8ZmlsdGVyIGlkPSJpNDMtZ2xvdyIgeD0iLTMwJSIgeT0iLTMwJSIgd2lkdGg9IjE2MCUiIGhlaWdodD0iMTYwJSI+CiAgICAgIDxmZUdhdXNzaWFuQmx1ciBzdGREZXZpYXRpb249IjQuNCIgcmVzdWx0PSJiIi8+CiAgICAgIDxmZU1lcmdlPjxmZU1lcmdlTm9kZSBpbj0iYiIvPjxmZU1lcmdlTm9kZSBpbj0iU291cmNlR3JhcGhpYyIvPjwvZmVNZXJnZT4KICAgIDwvZmlsdGVyPgogICAgPGNsaXBQYXRoIGlkPSJpNDMtc2NyZWVuIj4KICAgICAgPHBhdGggZD0iTTY0LDM2IEMxMDYsMzEuNSAxNTAsMzEuNSAxOTIsMzYgQzIxMCwzOCAyMTcsNDUgMjE5LDYzIEMyMjIsOTQgMjIyLDEzMCAyMTksMTYxIEMyMTcsMTc5IDIxMCwxODYgMTkyLDE4OCBDMTUwLDE5Mi41IDEwNiwxOTIuNSA2NCwxODggQzQ2LDE4NiAzOSwxNzkgMzcsMTYxIEMzNCwxMzAgMzQsOTQgMzcsNjMgQzM5LDQ1IDQ2LDM4IDY0LDM2IFoiLz4KICAgIDwvY2xpcFBhdGg+CiAgPC9kZWZzPgogIDwhLS0gIzMzIFdhcm0gUHV0dHkgT3V0ZXIgU2hlbGwgLS0+CiAgPHJlY3Qgd2lkdGg9IjI1NiIgaGVpZ2h0PSIyNTYiIHJ4PSI1NyIgZmlsbD0idXJsKCNpNDMtcHV0dHkpIi8+CiAgPCEtLSAjNDIgRnVsbCBEYXJrIEluc3RydW1lbnQgSW5uZXIgRmFzY2lhICh0aW50ZWQgdG8gZGVlcCBtb3NzLWNoYXJjb2FsKSAtLT4KICA8cmVjdCB4PSIyMCIgeT0iMjAiIHdpZHRoPSIyMTYiIGhlaWdodD0iMjE2IiByeD0iNDMiIGZpbGw9InVybCgjaTQzLWZhc2NpYSkiIHN0cm9rZT0iIzAwMDAwMCIgc3Ryb2tlLW9wYWNpdHk9IjAuNDUiIHN0cm9rZS13aWR0aD0iMS41Ii8+CiAgPCEtLSBCYXJyZWwtQ3VydmVkICMzMyBQMSBFbWVyYWxkIFBob3NwaG9yIENSVCAtLT4KICA8ZyBjbGlwLXBhdGg9InVybCgjaTQzLXNjcmVlbikiPgogICAgPHJlY3QgeD0iMzAiIHk9IjI4IiB3aWR0aD0iMTk2IiBoZWlnaHQ9IjE3MCIgZmlsbD0idXJsKCNpNDMtdHViZSkiLz4KICAgIDxnIHN0cm9rZT0iIzRhZGU4MCIgc3Ryb2tlLW9wYWNpdHk9IjAuMTAiIHN0cm9rZS13aWR0aD0iMS41Ij4KICAgICAgPGxpbmUgeDE9IjM0IiB5MT0iNDIiIHgyPSIyMjIiIHkyPSI0MiIvPjxsaW5lIHgxPSIzNCIgeTE9IjUxIiB4Mj0iMjIyIiB5Mj0iNTEiLz48bGluZSB4MT0iMzQiIHkxPSI2MCIgeDI9IjIyMiIgeTI9IjYwIi8+PGxpbmUgeDE9IjM0IiB5MT0iNjkiIHgyPSIyMjIiIHkyPSI2OSIvPjxsaW5lIHgxPSIzNCIgeTE9Ijc4IiB4Mj0iMjIyIiB5Mj0iNzgiLz48bGluZSB4MT0iMzQiIHkxPSI4NyIgeDI9IjIyMiIgeTI9Ijg3Ii8+PGxpbmUgeDE9IjM0IiB5MT0iOTYiIHgyPSIyMjIiIHkyPSI5NiIvPjxsaW5lIHgxPSIzNCIgeTE9IjEwNSIgeDI9IjIyMiIgeTI9IjEwNSIvPjxsaW5lIHgxPSIzNCIgeTE9IjExNCIgeDI9IjIyMiIgeTI9IjExNCIvPjxsaW5lIHgxPSIzNCIgeTE9IjEyMyIgeDI9IjIyMiIgeTI9IjEyMyIvPjxsaW5lIHgxPSIzNCIgeTE9IjEzMiIgeDI9IjIyMiIgeTI9IjEzMiIvPjxsaW5lIHgxPSIzNCIgeTE9IjE0MSIgeDI9IjIyMiIgeTI9IjE0MSIvPjxsaW5lIHgxPSIzNCIgeTE9IjE1MCIgeDI9IjIyMiIgeTI9IjE1MCIvPjxsaW5lIHgxPSIzNCIgeTE9IjE1OSIgeDI9IjIyMiIgeTI9IjE1OSIvPjxsaW5lIHgxPSIzNCIgeTE9IjE2OCIgeDI9IjIyMiIgeTI9IjE2OCIvPjxsaW5lIHgxPSIzNCIgeTE9IjE3NyIgeDI9IjIyMiIgeTI9IjE3NyIvPjxsaW5lIHgxPSIzNCIgeTE9IjE4NiIgeDI9IjIyMiIgeTI9IjE4NiIvPgogICAgPC9nPgogICAgPGcgZmlsdGVyPSJ1cmwoI2k0My1nbG93KSI+CiAgICAgIDx0ZXh0IHg9IjUyIiB5PSIxMzAiIGZvbnQtZmFtaWx5PSJ1aS1tb25vc3BhY2UsIFNGTW9uby1SZWd1bGFyLCBNZW5sbywgbW9ub3NwYWNlIiBmb250LXNpemU9IjUyIiBmb250LXdlaWdodD0iODAwIiBmaWxsPSIjNGFkZTgwIj5iYTwvdGV4dD4KICAgICAgPHBhdGggZD0iTTEzMiA5NSBMMTU1IDExMyBMMTMyIDEzMSIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjNGFkZTgwIiBzdHJva2Utd2lkdGg9IjkiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPgogICAgICA8cmVjdCB4PSIxNjUiIHk9IjEyMyIgd2lkdGg9IjI3IiBoZWlnaHQ9IjkiIHJ4PSIzLjUiIGZpbGw9IiNiYmY3ZDAiLz4KICAgIDwvZz4KICAgIDxwYXRoIGQ9Ik00NiA0NCBDOTQgMzUsIDE2MiAzNSwgMjEwIDQ0IEwyMDQgNzAgQzE1OCA2MSwgOTggNjEsIDUyIDcwIFoiIGZpbGw9IiNmZmZmZmYiIG9wYWNpdHk9IjAuMTEiLz4KICA8L2c+CiAgPHBhdGggZD0iTTY0LDM2IEMxMDYsMzEuNSAxNTAsMzEuNSAxOTIsMzYgQzIxMCwzOCAyMTcsNDUgMjE5LDYzIEMyMjIsOTQgMjIyLDEzMCAyMTksMTYxIEMyMTcsMTc5IDIxMCwxODYgMTkyLDE4OCBDMTUwLDE5Mi41IDEwNiwxOTIuNSA2NCwxODggQzQ2LDE4NiAzOSwxNzkgMzcsMTYxIEMzNCwxMzAgMzQsOTQgMzcsNjMgQzM5LDQ1IDQ2LDM4IDY0LDM2IFoiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzA3MGEwOCIgc3Ryb2tlLXdpZHRoPSIyLjQiLz4KICA8IS0tICM0MiBCb3R0b20gQ2hpbiBCYXI6IEJydXNoZWQgUHV0dHktU2lsdmVyIE5hbWVwbGF0ZSBMZWZ0ICsgIzMzIEVtZXJhbGQgUG93ZXIgTEVEIFJpZ2h0IC0tPgogIDxyZWN0IHg9IjQyIiB5PSIyMDUiIHdpZHRoPSI3OCIgaGVpZ2h0PSIxNSIgcng9IjMuOCIgZmlsbD0idXJsKCNpNDMtcGxhdGUpIiBzdHJva2U9IiMwMDAwMDAiIHN0cm9rZS1vcGFjaXR5PSIwLjM1IiBzdHJva2Utd2lkdGg9IjEiLz4KICA8dGV4dCB4PSI4MSIgeT0iMjE2IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmb250LWZhbWlseT0idWktbW9ub3NwYWNlLCBTRk1vbm8tUmVndWxhciwgTWVubG8sIG1vbm9zcGFjZSIgZm9udC1zaXplPSI5LjUiIGZvbnQtd2VpZ2h0PSI4MDAiIGxldHRlci1zcGFjaW5nPSIwLjgiIGZpbGw9IiMxODIwMWEiPkJFU1TCt0FnZW50PC90ZXh0PgogIDxyZWN0IHg9IjE3OCIgeT0iMjA3LjUiIHdpZHRoPSIzNCIgaGVpZ2h0PSIxMCIgcng9IjUiIGZpbGw9IiMwZDEyMGUiLz4KICA8cmVjdCB4PSIxODAiIHk9IjIwOSIgd2lkdGg9IjMwIiBoZWlnaHQ9IjciIHJ4PSIzLjUiIGZpbGw9IiMyMmM1NWUiIGZpbHRlcj0idXJsKCNpNDMtZ2xvdykiLz4KICA8cmVjdCB4PSIxLjUiIHk9IjEuNSIgd2lkdGg9IjI1MyIgaGVpZ2h0PSIyNTMiIHJ4PSI1NS41IiBmaWxsPSJub25lIiBzdHJva2U9IiNmZmZmZmYiIHN0cm9rZS1vcGFjaXR5PSIwLjc4IiBzdHJva2Utd2lkdGg9IjIuMiIvPgo8L3N2Zz4="

export const agent = {
  id: "best-agent",
  name: "Best Agent",
  icon: ICON,
  bin: "best-agent",
  dir: "~/.best-agent",
  config: "~/.best-agent/provider.json",
  model: "model",
  prefix: "",
  effort: true,
  notice: "Best Agent reads ~/.best-agent/provider.json when a session starts: restart running sessions to pick up the new model.",
}

const MAX_U32 = 0xffffffff

const SERVICE_HOSTS = [
  ["api.openai.com", "OpenAI"],
  ["api.anthropic.com", "Anthropic"],
  ["generativelanguage.googleapis.com", "Google"],
  ["openrouter.ai", "OpenRouter"],
  ["api.deepseek.com", "DeepSeek"],
  ["api.moonshot.ai", "Moonshot"],
  ["api.moonshot.cn", "Moonshot"],
  ["dashscope-intl.aliyuncs.com", "Alibaba"],
  ["dashscope.aliyuncs.com", "Alibaba"],
  ["api.z.ai", "Z.ai"],
  ["open.bigmodel.cn", "Zhipu"],
  ["api.minimax.io", "MiniMax"],
  ["api.minimax.cn", "MiniMax"],
  ["api.x.ai", "xAI"],
  ["api.groq.com", "Groq"],
  ["api.mistral.ai", "Mistral"],
]

const PROVIDER_LABELS = {
  "openai-codex": "OpenAI Codex",
  "dim-oauth": "DimAgent",
  "grok-build": "Grok Build",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  ollama: "Ollama",
  "lm-studio": "LM Studio",
}

function isPositiveSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function isPositiveU32(value) {
  return isPositiveSafeInt(value) && value <= MAX_U32
}

function hostOf(url) {
  const m = /^https?:\/\/([^/:?#]+)/i.exec(String(url || "").trim())
  return m ? m[1].toLowerCase() : ""
}

function isMagpieConfig(config) {
  if (!config || typeof config !== "object") return false
  if (typeof config.providerId === "string" && config.providerId.trim().toLowerCase() === "magpie") {
    return true
  }
  if (typeof config.apiKey === "string" && config.apiKey.startsWith("magpie-")) {
    return true
  }
  return false
}

function directVendor(config) {
  if (!config || typeof config !== "object") return ""
  if (config.transportProfile === "dim-oauth") return "DimAgent"
  const providerId = typeof config.providerId === "string" ? config.providerId.trim().toLowerCase() : ""
  if (providerId && PROVIDER_LABELS[providerId]) {
    return PROVIDER_LABELS[providerId]
  }
  const host = hostOf(config.baseURL)
  if (host) {
    for (const [known, vendor] of SERVICE_HOSTS) {
      if (host === known || host.endsWith("." + known)) return vendor
    }
    return ""
  }
  const kind = typeof config.kind === "string" ? config.kind.trim().toLowerCase() : ""
  if (kind && PROVIDER_LABELS[kind]) {
    return PROVIDER_LABELS[kind]
  }
  return ""
}

export function own({ config, model } = {}) {
  const current = typeof model === "string" ? model.trim() : ""
  if (!current) return []
  if (isMagpieConfig(config)) return []
  const direct = directVendor(config)
  return [direct ? { value: current, model: current, direct } : { value: current, model: current }]
}

export function connect({ gateway, model } = {}) {
  return {
    kind: "openai",
    providerId: "magpie",
    baseURL: gateway?.v1 ?? null,
    apiKey: gateway?.key ?? null,
    compatibilityMode: "compatible",
    credentialRef: null,
    keychainRef: null,
    transportProfile: null,
    accountId: null,
    reasoningEffort: null,
    maxPromptTokens: null,
    contextWindowTokens: isPositiveSafeInt(model?.context) ? model.context : null,
    maxOutputTokens: isPositiveU32(model?.output) ? model.output : null,
  }
}
