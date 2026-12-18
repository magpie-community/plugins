import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { agent, connect } from "./dsh-uncensored.agent.js"
import { isAnthropicModel, pathsFor, startBridge, sync } from "./sync.mjs"

const tempDirs = []

function makeDshuDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-dsh-uncensored-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe("dsh-uncensored agent declaration", () => {
  test("exports agent metadata and connect payload", () => {
    expect(agent.id).toBe("dsh-uncensored")
    expect(agent.dir).toBe("~/.dsh-uncensored")
    expect(agent.config).toBe("~/.dsh-uncensored/magpie-state.json")
    expect(agent.format).toBe("json")
    expect(agent.model).toBe("model")

    const gateway = {
      url: "http://127.0.0.1:3425",
      v1: "http://127.0.0.1:3425/v1",
      key: "mgp-test-key",
    }
    const model = { id: "demo/deepseek-v4", name: "DeepSeek V4" }
    const models = [model, { id: "demo/claude-opus-5", name: "Claude Opus 5" }]

    expect(connect({ gateway, model, models })).toEqual({
      connected: true,
      gatewayUrl: "http://127.0.0.1:3425",
      gatewayV1: "http://127.0.0.1:3425/v1",
      gatewayKey: "mgp-test-key",
      selectedModel: model,
      models,
    })
  })
})

describe("dsh-uncensored sync bridge", () => {
  test("splits Claude and messages-only models to magpie-anthropic and dual-endpoint models to magpie", () => {
    expect(
      isAnthropicModel({
        id: "vendor/claude-sonnet-4",
        native_endpoints: ["/v1/messages", "/v1/chat/completions"],
      })
    ).toBe(true)
    expect(
      isAnthropicModel({
        id: "vendor/custom-anthropic",
        native_endpoints: ["/v1/messages"],
      })
    ).toBe(true)
    expect(
      isAnthropicModel({
        id: "vendor/deepseek-v4.1-flash",
        native_endpoints: ["/v1/chat/completions", "/v1/messages"],
      })
    ).toBe(false)
    expect(
      isAnthropicModel({
        id: "vendor/gpt-5",
        native_endpoints: ["/v1/responses", "/v1/chat/completions"],
      })
    ).toBe(false)
  })

  test("connect syncs cordis.patch.yml, .env and .credentials.yaml while preserving user config, and disconnect restores cleanly", () => {
    const dir = makeDshuDir()
    const paths = pathsFor(dir)

    // Seed pre-existing user configuration
    fs.mkdirSync(path.dirname(paths.patchFile), { recursive: true })
    fs.writeFileSync(
      paths.patchFile,
      Bun.YAML.stringify(
        [
          {
            id: "agent-default-model",
            name: "@deepseek-ai/dsh-agent-default-model",
            config: { provider: "custom", model: "my-local-model" },
          },
          {
            id: "llm-pi-ai",
            name: "@deepseek-ai/dsh-llm-pi-ai",
            config: {
              providers: {
                custom: {
                  displayName: "Custom",
                  apiKeyEnv: "CUSTOM_API_KEY",
                  api: "openai-completions",
                  baseURL: "https://example.invalid/v1",
                  models: [{ id: "my-local-model", name: "my-local-model" }],
                },
              },
            },
          },
          {
            id: "balance",
            name: "@deepseek-ai/dsh-balance",
            config: { source: "local" },
          },
        ],
        null,
        2
      ) + "\n",
      "utf8"
    )
    fs.writeFileSync(paths.envFile, "CUSTOM_API_KEY=keep-me\n", "utf8")
    fs.writeFileSync(
      paths.credFile,
      Bun.YAML.stringify({ version: 1, records: {}, refs: { CUSTOM_API_KEY: "keep-me" } }, null, 2) + "\n",
      "utf8"
    )

    // 1. Connect with an OpenAI-compatible model + a Claude model
    const state = {
      model: "vendor/deepseek-v4",
      connected: true,
      gatewayUrl: "http://127.0.0.1:3425/",
      gatewayV1: "http://127.0.0.1:3425/v1",
      gatewayKey: "mgp-secret-1",
      selectedModel: { id: "vendor/deepseek-v4", name: "DeepSeek V4" },
      models: [
        {
          id: "vendor/deepseek-v4",
          name: "DeepSeek V4",
          context: 128000,
          images: true,
          efforts: ["none", "low", "high"],
          native_endpoints: ["/v1/chat/completions", "/v1/messages"],
        },
        {
          id: "vendor/claude-opus-5",
          name: "Claude Opus 5",
          context: 200000,
          images: true,
          efforts: ["low", "max"],
          native_endpoints: ["/v1/messages"],
        },
      ],
    }
    fs.writeFileSync(paths.stateFile, JSON.stringify(state, null, 2), "utf8")
    expect(sync(paths)).toBe(true)

    const patchAfterConnect = Bun.YAML.parse(fs.readFileSync(paths.patchFile, "utf8"))
    const defaultEntry = patchAfterConnect.find((e) => e.id === "agent-default-model")
    const llmEntry = patchAfterConnect.find((e) => e.id === "llm-pi-ai")
    const balanceEntry = patchAfterConnect.find((e) => e.id === "balance")

    expect(defaultEntry.config).toEqual({
      provider: "magpie",
      model: "vendor/deepseek-v4",
    })
    expect(llmEntry.config.providers.custom.displayName).toBe("Custom")
    expect(llmEntry.config.providers.magpie.api).toBe("openai-completions")
    expect(llmEntry.config.providers.magpie.baseURL).toBe("http://127.0.0.1:3425/v1")
    expect(llmEntry.config.providers.magpie.models).toHaveLength(1)
    expect(llmEntry.config.providers.magpie.models[0].reasoningEfforts).toEqual({
      off: "none",
      low: "low",
      high: "high",
    })
    expect(llmEntry.config.providers["magpie-anthropic"].api).toBe("anthropic-messages")
    expect(llmEntry.config.providers["magpie-anthropic"].baseURL).toBe("http://127.0.0.1:3425")
    expect(llmEntry.config.providers["magpie-anthropic"].models[0].compat).toEqual({
      forceAdaptiveThinking: true,
    })
    expect(balanceEntry.config.source).toBe("local")

    expect(fs.readFileSync(paths.envFile, "utf8")).toBe(
      "CUSTOM_API_KEY=keep-me\nMAGPIE_GATEWAY_KEY=mgp-secret-1\n"
    )
    const credsAfterConnect = Bun.YAML.parse(fs.readFileSync(paths.credFile, "utf8"))
    expect(credsAfterConnect.refs).toEqual({
      CUSTOM_API_KEY: "keep-me",
      MAGPIE_GATEWAY_KEY: "mgp-secret-1",
    })

    // 2. Switch active model to the Claude model; original backup must remain intact
    state.model = "vendor/claude-opus-5"
    state.selectedModel = { id: "vendor/claude-opus-5", name: "Claude Opus 5" }
    fs.writeFileSync(paths.stateFile, JSON.stringify(state, null, 2), "utf8")
    expect(sync(paths)).toBe(true)

    const patchAfterSwitch = Bun.YAML.parse(fs.readFileSync(paths.patchFile, "utf8"))
    expect(patchAfterSwitch.find((e) => e.id === "agent-default-model").config).toEqual({
      provider: "magpie-anthropic",
      model: "vendor/claude-opus-5",
    })

    // 3. Disconnect: remove magpie providers and keys, restore original default model
    fs.writeFileSync(paths.stateFile, "{}\n", "utf8")
    expect(sync(paths)).toBe(true)

    const patchAfterDisconnect = Bun.YAML.parse(fs.readFileSync(paths.patchFile, "utf8"))
    expect(patchAfterDisconnect.find((e) => e.id === "agent-default-model").config).toEqual({
      provider: "custom",
      model: "my-local-model",
    })
    const providersAfterDisconnect = patchAfterDisconnect.find((e) => e.id === "llm-pi-ai").config.providers
    expect(providersAfterDisconnect.magpie).toBeUndefined()
    expect(providersAfterDisconnect["magpie-anthropic"]).toBeUndefined()
    expect(providersAfterDisconnect.custom).toBeDefined()

    expect(fs.readFileSync(paths.envFile, "utf8")).toBe("CUSTOM_API_KEY=keep-me\n")
    const credsAfterDisconnect = Bun.YAML.parse(fs.readFileSync(paths.credFile, "utf8"))
    expect(credsAfterDisconnect.refs).toEqual({ CUSTOM_API_KEY: "keep-me" })
  })

  test("leaves untouched files alone when disconnected before first connect and stops bridge cleanly", () => {
    const dir = makeDshuDir()
    const paths = pathsFor(dir)
    fs.writeFileSync(paths.envFile, "OTHER_VAR=1\n", "utf8")

    const stop = startBridge(paths, 60_000)
    try {
      expect(fs.readFileSync(paths.envFile, "utf8")).toBe("OTHER_VAR=1\n")
      expect(fs.existsSync(paths.patchFile)).toBe(false)
    } finally {
      stop()
    }
  })
})
