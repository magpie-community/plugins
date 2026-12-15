import { expect, test } from "bun:test"
import { agent, connect, own } from "./best-agent.agent.js"

// Mirrors Best Agent's Rust Config struct (#[serde(rename_all = "camelCase", deny_unknown_fields)]).
const ALLOWED_PROVIDER_KEYS = new Set([
  "kind",
  "baseURL",
  "model",
  "providerId",
  "apiKey",
  "credentialRef",
  "keychainRef",
  "transportProfile",
  "timeoutMs",
  "compatibilityMode",
  "maxOutputTokens",
  "maxPromptTokens",
  "contextWindowTokens",
  "subagentModels",
  "accountId",
  "reasoningEffort",
])

test("declares Best Agent metadata and paths", () => {
  expect(agent).toMatchObject({
    id: "best-agent",
    name: "Best Agent",
    bin: "best-agent",
    dir: "~/.best-agent",
    config: "~/.best-agent/provider.json",
    model: "model",
    prefix: "",
    effort: true,
  })
  // Best Agent's reqwest client sends no User-Agent on OpenAI-compatible
  // requests; gateway.key identifies the agent instead.
  expect(agent.ua).toBeUndefined()
  // Best Agent rejects symlinked skill directories (O_NOFOLLOW) and duplicate
  // skill names across ~/.codex/skills and ~/.agents/skills, and ~/.best-agent/mcp.json
  // uses a custom transport schema, so library is omitted.
  expect(agent.library).toBeUndefined()
  expect(agent.icon.startsWith("data:image/svg+xml;base64,")).toBe(true)
})

test("connect writes OpenAI-compatible Magpie gateway config and clears conflicting OAuth fields", () => {
  for (const v1 of ["http://127.0.0.1:3425/v1", "https://gateway.example.test/proxy/v1"]) {
    const gateway = { url: v1.slice(0, -3), v1, key: "magpie-best-agent" }
    const out = connect({
      gateway,
      model: {
        id: "raccoon/deepseek-v4.1-flash",
        context: 200000,
        output: 16384,
      },
      models: [],
    })

    expect(out).toEqual({
      kind: "openai",
      providerId: "magpie",
      baseURL: v1,
      apiKey: "magpie-best-agent",
      compatibilityMode: "compatible",
      credentialRef: null,
      keychainRef: null,
      transportProfile: null,
      accountId: null,
      reasoningEffort: null,
      maxPromptTokens: null,
      contextWindowTokens: 200000,
      maxOutputTokens: 16384,
    })

    for (const key of Object.keys(out)) {
      expect(ALLOWED_PROVIDER_KEYS.has(key)).toBe(true)
    }
  }
})

test("connect tolerates missing, non-positive or NonZeroU32-overflow token limits and empty input", () => {
  const gateway = {
    url: "https://gateway.example.test",
    v1: "https://gateway.example.test/v1",
    key: "rotated-key",
  }

  for (const [context, output] of [
    [0, 0],
    [-1, -100],
    [128.5, 4096.2],
    [null, undefined],
    [128000, 0x100000000], // exceeds Rust NonZeroU32
  ]) {
    const out = connect({ gateway, model: { id: "provider/model", context, output } })
    expect(out.baseURL).toBe(gateway.v1)
    expect(out.apiKey).toBe(gateway.key)
    expect(out.contextWindowTokens).toBe(context === 128000 ? 128000 : null)
    expect(out.maxOutputTokens).toBeNull()
  }

  expect(connect({ gateway }).contextWindowTokens).toBeNull()
  expect(connect({ gateway }).maxOutputTokens).toBeNull()
  expect(() => connect()).not.toThrow()
})

test("own lists Best Agent's non-Magpie model with vendor and hides Magpie-wired config", () => {
  expect(
    own({
      config: {
        kind: "openai-codex",
        providerId: "openai-codex",
        credentialRef: "oauth:1234",
      },
      model: "gpt-6.1-sol",
    }),
  ).toEqual([{ value: "gpt-6.1-sol", model: "gpt-6.1-sol", direct: "OpenAI Codex" }])

  expect(
    own({
      config: {
        kind: "openai",
        transportProfile: "dim-oauth",
        credentialRef: "oauth:5678",
      },
      model: "deepseek-v4-flash",
    }),
  ).toEqual([{ value: "deepseek-v4-flash", model: "deepseek-v4-flash", direct: "DimAgent" }])

  expect(
    own({
      config: {
        kind: "anthropic",
        apiKey: "sk-ant-test",
      },
      model: "claude-opus-4-5",
    }),
  ).toEqual([{ value: "claude-opus-4-5", model: "claude-opus-4-5", direct: "Anthropic" }])

  expect(
    own({
      config: {
        kind: "openai",
        baseURL: "https://api.deepseek.com/v1",
        apiKey: "sk-ds-test",
      },
      model: "deepseek-chat",
    }),
  ).toEqual([{ value: "deepseek-chat", model: "deepseek-chat", direct: "DeepSeek" }])

  expect(
    own({
      config: {
        kind: "openai",
        baseURL: "https://custom.relay.internal/v1",
        apiKey: "sk-relay",
      },
      model: "custom-model",
    }),
  ).toEqual([{ value: "custom-model", model: "custom-model" }])

  expect(
    own({
      config: {
        kind: "openai",
        providerId: "magpie",
        baseURL: "http://127.0.0.1:3425/v1",
        apiKey: "magpie-best-agent",
      },
      model: "raccoon/deepseek-v4.1-flash",
    }),
  ).toEqual([])

  expect(own({ config: {}, model: "" })).toEqual([])
  expect(own()).toEqual([])
})

test("publishes a declarative moejs agent package with matching inline SVG icons", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  const svg = (await Bun.file(new URL("./icon.svg", import.meta.url)).text()).trim()
  const expectedUri = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`

  expect(pkg.name).toBe("@magpie-community/agent-best-agent")
  expect(pkg.magpie.agent).toBe("./best-agent.agent.js")
  expect(svg).not.toMatch(/<filter\b|<feGaussianBlur\b|<text\b/)
  expect(pkg.magpie.icon).toBe(expectedUri)
  expect(agent.icon).toBe(expectedUri)
  expect(pkg).not.toHaveProperty("main")
  expect(pkg).not.toHaveProperty("dependencies")
})
