import { expect, test } from "bun:test"
import { agent, connect, own } from "./reeve.agent.js"

test("exports Reeve agent metadata and icon", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  expect(agent).toMatchObject({
    id: "reeve",
    name: "Reeve",
    dir: "~/.config/reeve",
    config: "~/.config/reeve/models.json",
    format: "json",
    model: "defaultModel",
    merge: ["models"],
    ua: ["reeve"],
  })
  expect(agent.icon).toBe(pkg.magpie.icon)
})

test("extracts Reeve own models from local models.json", () => {
  const list = own({
    config: {
      models: {
        "local-1": { id: "local-1", model: "gpt-4.1-mini", vendor: "openai", source: "reeve" },
        "magpie-1": { id: "magpie-1", name: "Claude" },
      },
    },
  })
  expect(list).toEqual([{ value: "local-1", model: "gpt-4.1-mini", direct: "openai" }])
})

test("maps gateway credentials, limits, and pricing (including cache) in connect()", () => {
  const out = connect({
    gateway: {
      url: "http://127.0.0.1:3425",
      v1: "http://127.0.0.1:3425/v1",
      key: "magpie-reeve-key",
    },
    models: [
      {
        id: "anthropic/claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        context: 200000,
        output: 16384,
        pricing: {
          prompt: "0.000003",
          completion: "0.000015",
          input_cache_read: "0.0000003",
          input_cache_write: "0.00000375",
        },
      },
      {
        id: "google/gemini-2.5-pro",
        context: 1000000,
        output: 500000,
      },
      {
        id: "default/fallback-limits",
      },
      {
        id: "openai/gpt-5",
        context: 4000,
        output: 8000,
      },
      { id: "__proto__" },
      { id: "constructor" },
      { id: "" },
    ],
  })

  expect(out.gateway).toEqual({
    baseUrl: "http://127.0.0.1:3425/v1",
    apiKey: "magpie-reeve-key",
  })
  expect("gateway.baseUrl" in out).toBe(false)
  expect("gateway.apiKey" in out).toBe(false)
  expect(Object.keys(out.models)).toEqual([
    "anthropic/claude-sonnet-4-6",
    "google/gemini-2.5-pro",
    "default/fallback-limits",
    "openai/gpt-5",
  ])
  expect(out.models["anthropic/claude-sonnet-4-6"]).toEqual({
    id: "anthropic/claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    provider: "openai-compatible",
    contextWindow: 200000,
    maxOutputTokens: 16384,
    inputPrice: 3,
    outputPrice: 15,
    cacheReadPrice: 0.3,
    cacheWritePrice: 3.75,
  })
  expect(out.models["google/gemini-2.5-pro"]).toEqual({
    id: "google/gemini-2.5-pro",
    name: "google/gemini-2.5-pro",
    provider: "openai-compatible",
    contextWindow: 1000000,
    maxOutputTokens: 500000,
  })
  expect(out.models["default/fallback-limits"]).toEqual({
    id: "default/fallback-limits",
    name: "default/fallback-limits",
    provider: "openai-compatible",
    contextWindow: 256000,
    maxOutputTokens: 128000,
  })
  expect(out.models["openai/gpt-5"]).toEqual({
    id: "openai/gpt-5",
    name: "openai/gpt-5",
    provider: "openai-compatible",
    contextWindow: 4000,
    maxOutputTokens: 2000,
  })
})

test("rejects invalid gateway.v1 URLs", () => {
  expect(() => connect({ gateway: { v1: "not-a-url", key: "k" } })).toThrow()
  expect(() => connect({ gateway: { v1: "ftp://127.0.0.1:3425/v1", key: "k" } })).toThrow()
})
