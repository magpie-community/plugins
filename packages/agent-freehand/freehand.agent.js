// FreeHand (https://github.com/microsoft/FreeHand) keeps its settings in
// ~/.freehand/config.json. Its "gateway" object points every model at one
// OpenAI-compatible service, and the model name picks the API: Responses for
// most ids, Messages for ids with "claude-", Chat Completions for ids with
// "gemini-". magpie's gateway serves all three.
//
// The gateway's key comes from the variable named by "gateway.api_key_env":
// from the environment, else from ~/.freehand/auth.json's api_keys, where
// `freehand login --key-env NAME` saves one (providers.api_key). freehand has
// no field for a key written into config.json. FreeHand's Anthropic provider
// refuses to send without one, so magpie starts freehand through its shell
// function with MAGPIE_GATEWAY_KEY while the agent is on a magpie model. A
// freehand started outside a shell (desktop app, IDE, a script) needs the key
// saved once with `freehand login --key-env MAGPIE_GATEWAY_KEY` for models
// whose id contains "claude-"; the other routes work without it against
// magpie's loopback gateway. Nothing secret is written into config.json.
//
// The keys are returned as paths, so the user's other gateway members and
// every other config key stay. magpie keeps what each key held before its
// first write (the user's own "model" too) and puts it back when it lets go.
//
// Connection profiles (connections.py): the top-level settings are the
// active connection, and FreeHand copies them into
// connections[active_connection].config on each of its own writes and before
// a switch (session.sync_connection). Written over the user's active profile,
// magpie's gateway would be copied into that profile and stay there after
// magpie lets go. So magpie is a connection of its own: "connections.magpie"
// (merged beside the user's, taken out again after) and active_connection
// pointing at it while FreeHand is on magpie; the user's active connection
// comes back with the rest. A switch to another connection inside FreeHand
// copies magpie's settings into magpie's profile only.
//
// MCP servers live under the root key "mcp_servers" in the same file; the
// Library writes them there with the "freehand" MCP format, beside the model
// and the gateway keys.
//
// FreeHand reads config.json when a session starts; a session already open
// keeps the settings it began with.
const KEY_ENV = "MAGPIE_GATEWAY_KEY"
// magpie's connection profile, an id FreeHand accepts ([A-Za-z0-9_-]{1,80})
const PROFILE = "magpie"

export const agent = {
  id: "freehand",
  name: "FreeHand",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1MTIgNTEyIiB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHJvbGU9ImltZyIgYXJpYS1sYWJlbD0iRnJlZWhhbmQiPgo8dGl0bGU+RnJlZWhhbmQ8L3RpdGxlPgo8ZGVmcz4KPHJhZGlhbEdyYWRpZW50IGlkPSJiMCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGN4PSItODgiIGN5PSIzOTIiIHI9IjI4NSI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGQzQyRSIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0ZGQzQyRSIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMjU2IiBjeT0iMTk1IiByPSIyNzMiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImIyIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9IjYyNiIgY3k9IjMwNyIgcj0iMjczIj4KPHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMjJDM0YzIiBzdG9wLW9wYWNpdHk9IjEiLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMjJDM0YzIiBzdG9wLW9wYWNpdHk9IjAiLz4KPC9yYWRpYWxHcmFkaWVudD4KPHJhZGlhbEdyYWRpZW50IGlkPSJiMyIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGN4PSIyMDkiIGN5PSI0MDUiIHI9IjI3MyI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzNBNzhGRiIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzNBNzhGRiIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjQiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iNDExIiBjeT0iLTgwIiByPSIyODUiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImI1IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9IjI5OSIgY3k9Ii0xNzYiIHI9IjMyMiI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGNEE0QSIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0ZGNEE0QSIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjYiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMTk0IiBjeT0iMjAiIHI9IjI4NSI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGNEQ4RCIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0ZGNEQ4RCIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjciIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMTI5IiBjeT0iNjAwIiByPSIyOTgiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiM3QTRERkYiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM3QTRERkYiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImI4IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9Ii0xIiBjeT0iNjgwIiByPSIzMjIiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiMzQTc4RkYiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMzQTc4RkYiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8L2RlZnM+CjxyZWN0IHdpZHRoPSI1MTIiIGhlaWdodD0iNTEyIiByeD0iMTE1LjIiIGZpbGw9IiNENDNERDAiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMCkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMSkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMikiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMykiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNCkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNSkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNikiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNykiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiOCkiLz4KPHBhdGggZmlsbD0iI0ZGRkZGRiIgZD0iTTE0NC40OCAzMjAuOTYKUTEzOC45NCAzMjIuNTcgMTMzLjg5IDMxOS43OQpRMTI4Ljg1IDMxNy4wMSAxMjcuMjQgMzExLjQ4ClExMjUuNjMgMzA1Ljk0IDEyOC40MSAzMDAuODkKUTEzMS4xOSAyOTUuODQgMTM2LjcyIDI5NC4yNQpRMTU5LjcxIDI4Ny41MyAxODUuNjQgMjcwLjQ1ClExOTMuNjkgMjY1LjE1IDIwMS41NCAyNTkuMTkKUTIwMi42OSAyMzkuMTIgMjAzLjczIDIxNS4xMgpRMjAzLjg3IDIxMS45IDIwMy45NCAyMTAuMjkKUTIwNC4wMiAyMDguNjcgMjA0LjE1IDIwNS42NApRMjA1LjQxIDE3NyAyMDYuMjcgMTYyLjY3ClEyMDYuMzYgMTYxLjE2IDIwNi41MyAxNTguMQpRMjA3Ljk3IDEzMi45NyAyMTEuMzMgMTIxLjA1ClEyMTcuODMgOTcuOTggMjMzLjc4IDg1LjUyClEyNDguMTkgNzQuMyAyNjYuMjEgNzQuOTIKUTI4NC41NSA3NS41NCAyOTcuNjggODguMTkKUTMwNy45OSA5OC4xMiAzMTIuOTQgMTE0LjA3ClEzMjMuMDggMTQ2Ljg1IDMwMi4xNyAxODYuOTYKUTI4NS4wMSAyMTkuOSAyNTMuMTYgMjUxLjIKUTI1Mi4zNCAyNjcuMTkgMjUxLjYyIDI3OC4xOQpRMjUxLjE4IDI4NC45IDI1MC42OSAyOTEuMjkKUTI2MS4yMyAyODcuMTEgMjcyLjc2IDI4My4zMQpRMzE2LjU1IDI2OC45IDM2OS41MSAyNjEuNTcKUTM3NS4yMSAyNjAuNzkgMzc5LjggMjY0LjI2ClEzODQuMzkgMjY3Ljc0IDM4NS4xOCAyNzMuNDUKUTM4NS45NiAyNzkuMTUgMzgyLjQ5IDI4My43NApRMzc5LjAxIDI4OC4zNCAzNzMuMzEgMjg5LjEzClEzMzEuMjggMjk0LjkzIDI5NS4yNSAzMDUuNQpRMjY5LjA1IDMxMy4xOCAyNDcuOCAzMjIuODMKUTI0NS40NCAzNDQuMzkgMjQyLjQxIDM2MC45MwpRMjM3LjcyIDM4Ni40IDIzMi4yMSAzOTkuOTYKUTIyNS40NyA0MTYuNTYgMjEzLjQ4IDQyNi4yOQpRMTk5LjA2IDQzOC4wMiAxODEuNjggNDM3LjAyClExNjkuMDggNDM2LjI5IDE2MC4xMyA0MjguODUKUTE0Ni40OSA0MTcuNTUgMTQ3LjE4IDM5Ni41OApRMTQ3LjcxIDM4MC4zNSAxNTYuMTEgMzYzLjcyClExNjUuNDQgMzQ1LjI3IDE4NC42OCAzMjkuMDIKUTE5MC40NiAzMjQuMTQgMTk2Ljk4IDMxOS41NApRMTk4LjExIDMwOC42OSAxOTkuMTcgMjk1LjAyClExNzEuMjkgMzEzLjEzIDE0NC40OCAzMjAuOTYKWgpNMjU1LjIgMjA3LjU1ClEyNTkuODQgMjAxLjgyIDI2NCAxOTYuMDQKUTI4Mi4wMiAxNzAuOTIgMjg3LjAzIDE0OS41MwpRMjg5LjE1IDE0MC40OSAyODguNTQgMTMzLjAyClEyODcuODMgMTI0LjQxIDI4NC4yMyAxMTYuNzQKUTI4Mi4yOSAxMTIuNTcgMjc5Ljc0IDEwOS43OApRMjczLjc4IDEwMy4yMyAyNjkuMTUgMTA3LjE5ClEyNjMuNTYgMTExLjk3IDI2MC4wMiAxMjguOTUKUTI1OC42MyAxMzUuNjIgMjU3LjkxIDE0OS41ClEyNTcuODUgMTUwLjcgMjU3LjgxIDE1MS4yOQpMMjU3LjI4IDE2MS44CkwyNTYuNjYgMTc0LjUzClEyNTYuMTcgMTg0Ljk0IDI1NS4yOCAyMDUuNzgKUTI1NS4yNCAyMDYuNyAyNTUuMiAyMDcuNTUKWgpNMTkxLjE0IDM2MS4zNgpRMTgyLjA4IDM3MS43OCAxNzguMDYgMzgzLjAzClExNzUuNTggMzg5Ljk4IDE3NS4wOCAzOTUuNzMKUTE3NC43NSAzOTkuNTQgMTc1LjQ0IDQwMi44ClExNzYuMDIgNDA1LjUyIDE3Ni44NCA0MDYuMTIKUTE3Ny4xMSA0MDUuOTQgMTc3LjUgNDA1LjU0ClExNzkuMTggNDAzLjg0IDE4MS4wNyAzOTkuODYKUTE4My42NSAzOTQuNCAxODUuNzggMzg2LjYKUTE4OC4yNyAzNzcuNTQgMTkxLjE0IDM2MS4zNgpaIi8+Cjwvc3ZnPgo=",
  bin: "freehand",
  dir: "~/.freehand",
  config: "~/.freehand/config.json",
  model: "model",
  prefix: "",
  launch: {
    env: { [KEY_ENV]: "{key}" },
    plain: ["login", "logout", "gc", "update", "--version", "--help", "-h"],
  },
  notice: "FreeHand reads ~/.freehand/config.json when a session starts: restart it to use the new model.",
  // connections: magpie's profile beside the user's. gateway: written as
  // paths (so a hand edit shows as drift), and named here so the object goes
  // again when magpie made it and leaves it empty: FreeHand reads a "gateway"
  // of {} as one that differs from no gateway, and stops saving /model's pick
  // (session.save_session_setting).
  merge: ["connections", "gateway"],
  library: {
    instructions: "~/.freehand/AGENTS.md",
    mcp: "~/.freehand/config.json",
    mcpFormat: "freehand",
    skills: "~/.freehand/skills",
  },
}

const SERVICE_HOSTS = [
  ["api.openai.com", "OpenAI"],
  ["api.anthropic.com", "Anthropic"],
  ["api.githubcopilot.com", "GitHub Copilot"],
  ["openrouter.ai", "OpenRouter"],
  ["generativelanguage.googleapis.com", "Google"],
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

function hostOf(url) {
  const m = /^https?:\/\/([^/:?#]+)/i.exec(String(url || "").trim())
  return m ? m[1].toLowerCase() : ""
}

// The vendor FreeHand sends a non-magpie model to, matching FreeHand's built-in
// presets and default providers; empty when unknown (e.g. a custom proxy).
function directVendor(config) {
  const host = hostOf(config?.gateway?.api_base || config?.api_base)
  if (host) {
    for (const [known, vendor] of SERVICE_HOSTS) {
      if (host === known || host.endsWith("." + known)) return vendor
    }
    return ""
  }
  const p = String(config?.provider || "").toLowerCase()
  if (p === "copilot") return "GitHub Copilot"
  if (p === "anthropic") return "Anthropic"
  if (p === "openai-responses" || !p) return "OpenAI"
  return ""
}

// The user's own non-magpie model for the picker, hidden while config.json
// points at magpie's gateway key variable.
export function own({ config, model } = {}) {
  const current = typeof model === "string" ? model.trim() : ""
  if (!current) return []
  const gwEnv = typeof config?.gateway?.api_key_env === "string" ? config.gateway.api_key_env.trim() : ""
  if (gwEnv === KEY_ENV) return []
  const direct = directVendor(config)
  return [direct ? { value: current, model: current, direct } : { value: current, model: current }]
}

// The model key is written by magpie. These paths make freehand reach
// magpie's gateway instead of the vendor's own endpoint, and leave the rest
// of the user's "gateway" object in place. magpie's profile holds the same
// connection settings, so the top level and the active profile agree.
export function connect({ gateway, model } = {}) {
  const out = {
    "gateway.api_base": gateway.v1,
    "gateway.api_key_env": KEY_ENV,
  }
  const config = { gateway: { api_base: gateway.v1, api_key_env: KEY_ENV } }
  if (typeof model?.id === "string" && model.id) config.model = model.id
  if (typeof model?.context === "number" && Number.isSafeInteger(model.context) && model.context > 0) {
    out.context_window = model.context
    config.context_window = model.context
  }
  out.active_connection = PROFILE
  out.connections = { [PROFILE]: { name: "magpie", config } }
  return out
}
