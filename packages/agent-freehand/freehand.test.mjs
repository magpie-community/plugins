import { expect, test } from "bun:test"
import { agent, connect, own } from "./freehand.agent.js"

test("says where freehand keeps its model and how it is started", () => {
  expect(agent).toMatchObject({
    id: "freehand",
    name: "FreeHand",
    icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1MTIgNTEyIiB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHJvbGU9ImltZyIgYXJpYS1sYWJlbD0iRnJlZWhhbmQiPgo8dGl0bGU+RnJlZWhhbmQ8L3RpdGxlPgo8ZGVmcz4KPHJhZGlhbEdyYWRpZW50IGlkPSJiMCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGN4PSItODgiIGN5PSIzOTIiIHI9IjI4NSI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGQzQyRSIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0ZGQzQyRSIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMjU2IiBjeT0iMTk1IiByPSIyNzMiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImIyIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9IjYyNiIgY3k9IjMwNyIgcj0iMjczIj4KPHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMjJDM0YzIiBzdG9wLW9wYWNpdHk9IjEiLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMjJDM0YzIiBzdG9wLW9wYWNpdHk9IjAiLz4KPC9yYWRpYWxHcmFkaWVudD4KPHJhZGlhbEdyYWRpZW50IGlkPSJiMyIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGN4PSIyMDkiIGN5PSI0MDUiIHI9IjI3MyI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzNBNzhGRiIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzNBNzhGRiIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjQiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iNDExIiBjeT0iLTgwIiByPSIyODUiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNGRjhBMkEiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImI1IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9IjI5OSIgY3k9Ii0xNzYiIHI9IjMyMiI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGNEE0QSIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0ZGNEE0QSIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjYiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMTk0IiBjeT0iMjAiIHI9IjI4NSI+CjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGNEQ4RCIgc3RvcC1vcGFjaXR5PSIxIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0ZGNEQ4RCIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYjciIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMTI5IiBjeT0iNjAwIiByPSIyOTgiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiM3QTRERkYiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM3QTRERkYiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImI4IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9Ii0xIiBjeT0iNjgwIiByPSIzMjIiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiMzQTc4RkYiIHN0b3Atb3BhY2l0eT0iMSIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMzQTc4RkYiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8L2RlZnM+CjxyZWN0IHdpZHRoPSI1MTIiIGhlaWdodD0iNTEyIiByeD0iMTE1LjIiIGZpbGw9IiNENDNERDAiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMCkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMSkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMikiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiMykiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNCkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNSkiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNikiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiNykiLz4KPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSIxMTUuMiIgZmlsbD0idXJsKCNiOCkiLz4KPHBhdGggZmlsbD0iI0ZGRkZGRiIgZD0iTTE0NC40OCAzMjAuOTYKUTEzOC45NCAzMjIuNTcgMTMzLjg5IDMxOS43OQpRMTI4Ljg1IDMxNy4wMSAxMjcuMjQgMzExLjQ4ClExMjUuNjMgMzA1Ljk0IDEyOC40MSAzMDAuODkKUTEzMS4xOSAyOTUuODQgMTM2LjcyIDI5NC4yNQpRMTU5LjcxIDI4Ny41MyAxODUuNjQgMjcwLjQ1ClExOTMuNjkgMjY1LjE1IDIwMS41NCAyNTkuMTkKUTIwMi42OSAyMzkuMTIgMjAzLjczIDIxNS4xMgpRMjAzLjg3IDIxMS45IDIwMy45NCAyMTAuMjkKUTIwNC4wMiAyMDguNjcgMjA0LjE1IDIwNS42NApRMjA1LjQxIDE3NyAyMDYuMjcgMTYyLjY3ClEyMDYuMzYgMTYxLjE2IDIwNi41MyAxNTguMQpRMjA3Ljk3IDEzMi45NyAyMTEuMzMgMTIxLjA1ClEyMTcuODMgOTcuOTggMjMzLjc4IDg1LjUyClEyNDguMTkgNzQuMyAyNjYuMjEgNzQuOTIKUTI4NC41NSA3NS41NCAyOTcuNjggODguMTkKUTMwNy45OSA5OC4xMiAzMTIuOTQgMTE0LjA3ClEzMjMuMDggMTQ2Ljg1IDMwMi4xNyAxODYuOTYKUTI4NS4wMSAyMTkuOSAyNTMuMTYgMjUxLjIKUTI1Mi4zNCAyNjcuMTkgMjUxLjYyIDI3OC4xOQpRMjUxLjE4IDI4NC45IDI1MC42OSAyOTEuMjkKUTI2MS4yMyAyODcuMTEgMjcyLjc2IDI4My4zMQpRMzE2LjU1IDI2OC45IDM2OS41MSAyNjEuNTcKUTM3NS4yMSAyNjAuNzkgMzc5LjggMjY0LjI2ClEzODQuMzkgMjY3Ljc0IDM4NS4xOCAyNzMuNDUKUTM4NS45NiAyNzkuMTUgMzgyLjQ5IDI4My43NApRMzc5LjAxIDI4OC4zNCAzNzMuMzEgMjg5LjEzClEzMzEuMjggMjk0LjkzIDI5NS4yNSAzMDUuNQpRMjY5LjA1IDMxMy4xOCAyNDcuOCAzMjIuODMKUTI0NS40NCAzNDQuMzkgMjQyLjQxIDM2MC45MwpRMjM3LjcyIDM4Ni40IDIzMi4yMSAzOTkuOTYKUTIyNS40NyA0MTYuNTYgMjEzLjQ4IDQyNi4yOQpRMTk5LjA2IDQzOC4wMiAxODEuNjggNDM3LjAyClExNjkuMDggNDM2LjI5IDE2MC4xMyA0MjguODUKUTE0Ni40OSA0MTcuNTUgMTQ3LjE4IDM5Ni41OApRMTQ3LjcxIDM4MC4zNSAxNTYuMTEgMzYzLjcyClExNjUuNDQgMzQ1LjI3IDE4NC42OCAzMjkuMDIKUTE5MC40NiAzMjQuMTQgMTk2Ljk4IDMxOS41NApRMTk4LjExIDMwOC42OSAxOTkuMTcgMjk1LjAyClExNzEuMjkgMzEzLjEzIDE0NC40OCAzMjAuOTYKWgpNMjU1LjIgMjA3LjU1ClEyNTkuODQgMjAxLjgyIDI2NCAxOTYuMDQKUTI4Mi4wMiAxNzAuOTIgMjg3LjAzIDE0OS41MwpRMjg5LjE1IDE0MC40OSAyODguNTQgMTMzLjAyClEyODcuODMgMTI0LjQxIDI4NC4yMyAxMTYuNzQKUTI4Mi4yOSAxMTIuNTcgMjc5Ljc0IDEwOS43OApRMjczLjc4IDEwMy4yMyAyNjkuMTUgMTA3LjE5ClEyNjMuNTYgMTExLjk3IDI2MC4wMiAxMjguOTUKUTI1OC42MyAxMzUuNjIgMjU3LjkxIDE0OS41ClEyNTcuODUgMTUwLjcgMjU3LjgxIDE1MS4yOQpMMjU3LjI4IDE2MS44CkwyNTYuNjYgMTc0LjUzClEyNTYuMTcgMTg0Ljk0IDI1NS4yOCAyMDUuNzgKUTI1NS4yNCAyMDYuNyAyNTUuMiAyMDcuNTUKWgpNMTkxLjE0IDM2MS4zNgpRMTgyLjA4IDM3MS43OCAxNzguMDYgMzgzLjAzClExNzUuNTggMzg5Ljk4IDE3NS4wOCAzOTUuNzMKUTE3NC43NSAzOTkuNTQgMTc1LjQ0IDQwMi44ClExNzYuMDIgNDA1LjUyIDE3Ni44NCA0MDYuMTIKUTE3Ny4xMSA0MDUuOTQgMTc3LjUgNDA1LjU0ClExNzkuMTggNDAzLjg0IDE4MS4wNyAzOTkuODYKUTE4My42NSAzOTQuNCAxODUuNzggMzg2LjYKUTE4OC4yNyAzNzcuNTQgMTkxLjE0IDM2MS4zNgpaIi8+Cjwvc3ZnPgo=",
    bin: "freehand",
    dir: "~/.freehand",
    config: "~/.freehand/config.json",
    model: "model",
    prefix: "",
    launch: {
      env: { MAGPIE_GATEWAY_KEY: "{key}" },
      plain: ["login", "logout", "gc", "update", "--version", "--help", "-h"],
    },
    library: {
      instructions: "~/.freehand/AGENTS.md",
      mcp: "~/.freehand/config.json",
      mcpFormat: "freehand",
      skills: "~/.freehand/skills",
    },
  })
  // FreeHand's own requests carry Python-urllib/Anthropic/Python, not its
  // name; the launch key identifies the agent instead.
  expect(agent.ua).toBeUndefined()
  expect(agent.effort).toBeUndefined()
  expect(agent.wsl).toBeUndefined()
})

test("points freehand at magpie's gateway in place", () => {
  for (const v1 of ["http://127.0.0.1:3425/v1", "https://gateway.example.test/proxy/v1"]) {
    const gateway = { url: v1.slice(0, -3), v1, key: "magpie-freehand" }
    expect(connect({ gateway, model: { id: "provider/model" }, models: [] })).toEqual({
      "gateway.api_base": v1,
      "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
    })
  }
})

test("writes context_window only when the selected model reports a positive integer window", () => {
  const gateway = { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-freehand" }
  expect(connect({ gateway, model: { id: "provider/model", context: 200000 }, models: [] })).toEqual({
    "gateway.api_base": gateway.v1,
    "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
    context_window: 200000,
  })
  for (const bad of [0, -1, 128.5, null, undefined]) {
    expect(connect({ gateway, model: { id: "provider/model", context: bad }, models: [] })).toEqual({
      "gateway.api_base": gateway.v1,
      "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
    })
  }
})

test("tolerates a catalog refresh without a selected model", () => {
  expect(connect({ gateway: { v1: "http://localhost:9000/v1", key: "rotated" }, models: [] })).toEqual({
    "gateway.api_base": "http://localhost:9000/v1",
    "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
  })
})

test("a claude- model's route has a key", () => {
  const gateway = { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-freehand" }
  const out = connect({ gateway, model: { id: "anthropic/claude-sonnet-4-5" }, models: [] })
  expect(out["gateway.api_base"]).toBe(gateway.v1)
  expect(out["gateway.api_key_env"]).toBe("MAGPIE_GATEWAY_KEY")
  expect(agent.launch.env.MAGPIE_GATEWAY_KEY).toBe("{key}")
})

test("lists FreeHand's own non-magpie model with its vendor and hides magpie-wired models", () => {
  expect(own({ config: {}, model: "gpt-6.1-sol" })).toEqual([
    { value: "gpt-6.1-sol", model: "gpt-6.1-sol", direct: "OpenAI" },
  ])
  expect(own({ config: { provider: "anthropic" }, model: "claude-opus-5-5" })).toEqual([
    { value: "claude-opus-5-5", model: "claude-opus-5-5", direct: "Anthropic" },
  ])
  expect(own({ config: { provider: "copilot" }, model: "claude-sonnet-5-5" })).toEqual([
    { value: "claude-sonnet-5-5", model: "claude-sonnet-5-5", direct: "GitHub Copilot" },
  ])
  expect(own({ config: { provider: "copilot" }, model: "gemini-4-neon" })).toEqual([
    { value: "gemini-4-neon", model: "gemini-4-neon", direct: "GitHub Copilot" },
  ])
  expect(own({ config: { provider: "openai-chat", api_base: "https://api.githubcopilot.com/v1" }, model: "gpt-6.1-sol" })).toEqual([
    { value: "gpt-6.1-sol", model: "gpt-6.1-sol", direct: "GitHub Copilot" },
  ])
  expect(own({ config: { provider: "openai-chat", api_base: "https://generativelanguage.googleapis.com/v1beta/openai" }, model: "gemini-4-neon" })).toEqual([
    { value: "gemini-4-neon", model: "gemini-4-neon", direct: "Google" },
  ])
  expect(own({ config: { provider: "openai-chat", api_base: "https://openrouter.ai/api/v1" }, model: "anthropic/claude-opus-5.5" })).toEqual([
    { value: "anthropic/claude-opus-5.5", model: "anthropic/claude-opus-5.5", direct: "OpenRouter" },
  ])
  expect(own({ config: { provider: "openai-chat" }, model: "claude-opus-5-5" })).toEqual([
    { value: "claude-opus-5-5", model: "claude-opus-5-5" },
  ])
  expect(own({ config: { provider: "openai-chat" }, model: "deepseek-v4-pro" })).toEqual([
    { value: "deepseek-v4-pro", model: "deepseek-v4-pro" },
  ])
  expect(own({ config: { provider: "openai-chat", api_base: "http://localhost:11434/v1" }, model: "qwen3" })).toEqual([
    { value: "qwen3", model: "qwen3" },
  ])
  expect(own({ config: { gateway: { api_base: "https://corp.example/v1", api_key_env: "CORP_KEY" } }, model: "corp-gpt" })).toEqual([
    { value: "corp-gpt", model: "corp-gpt" },
  ])
  expect(own({
    config: {
      provider: "openai-chat",
      api_base: "https://openrouter.ai/api/v1",
      gateway: { api_base: "https://corp.example/v1", api_key_env: "CORP_KEY" },
    },
    model: "anthropic/claude-opus-5.5",
  })).toEqual([
    { value: "anthropic/claude-opus-5.5", model: "anthropic/claude-opus-5.5" },
  ])
  expect(own({ config: { gateway: { api_key_env: "MAGPIE_GATEWAY_KEY" } }, model: "provider/model" })).toEqual([])
  expect(own({ config: {}, model: "" })).toEqual([])
})
