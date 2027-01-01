import { expect, test } from "bun:test"
import { agent, connect } from "./minimax-design.agent.js"

const gateway = { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-minimax-design" }
const model = (id, extra = {}) => ({ id, context: 1000000, output: 128000, efforts: ["low", "high"], ...extra })

test("says where macOS Design keeps its custom models", () => {
  expect(agent).toMatchObject({
    id: "minimax-design",
    name: "MiniMax Design",
    config: "~/Library/Application Support/@hilo/desktop/hub-config.json",
    format: "json",
    dir: "/Applications/MiniMax Design.app",
  })
  expect(agent.model).toBeUndefined()
  expect(agent.notice).toContain("Quit MiniMax Design")
})

test("shows Design's own icon, as the package gives it", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  expect(agent.icon).toBe("https://design.minimax.io/favicon.ico")
  expect(pkg.magpie.icon).toBe(agent.icon)
})

test("writes the entry as one key holding the whole object", () => {
  const out = connect({ gateway, models: [model("x")] })
  expect(Object.keys(out)).toEqual(["config.customModels.user-custom-magpie"])
  expect(out["config.customModels.user-custom-magpie"]).toEqual({
    protocol: "openai-compatible",
    providerName: "Magpie",
    baseUrl: "http://127.0.0.1:3425/v1",
    apiKey: "magpie-minimax-design",
    models: [{ id: "x", contextWindow: 1000000, maxOutputTokens: 128000, reasoningLevels: ["low", "high"] }],
  })
})

test("maps magpie's model fields onto Design's", () => {
  const out = connect({
    gateway,
    models: [{ id: "workbuddy/deepseek-v4.1-flash", context: 1000000, output: 128000, efforts: ["low", "high", "max"] }],
  })
  expect(out["config.customModels.user-custom-magpie"].models).toEqual([
    { id: "workbuddy/deepseek-v4.1-flash", contextWindow: 1000000, maxOutputTokens: 128000, reasoningLevels: ["low", "high", "max"] },
  ])
})

test("drops reasoning levels Design doesn't know, and omits the field when nothing is left", () => {
  const out = connect({
    gateway,
    models: [
      model("a", { efforts: ["none", "minimal", "xhigh"] }),
      model("b", { efforts: ["none"] }),
    ],
  })
  const models = out["config.customModels.user-custom-magpie"].models
  expect(models[0]).toEqual({ id: "a", contextWindow: 1000000, maxOutputTokens: 128000, reasoningLevels: ["xhigh"] })
  expect(models[1]).toEqual({ id: "b", contextWindow: 1000000, maxOutputTokens: 128000 })
})

test("drops models without an id, and null or missing model entries", () => {
  const out = connect({
    gateway,
    models: [null, {}, { id: "" }, model("kept"), undefined],
  })
  expect(out["config.customModels.user-custom-magpie"].models).toEqual([
    { id: "kept", contextWindow: 1000000, maxOutputTokens: 128000, reasoningLevels: ["low", "high"] },
  ])
})

test("models: undefined throws rather than writing an invalid empty provider", () => {
  expect(() => connect({ gateway, models: undefined })).toThrow(/valid ID/)
})

test("omits models Design's validator would reject", () => {
  const out = connect({
    gateway,
    models: [
      { id: "no-limits" }, { id: "zero", context: 0, output: 10 },
      { id: "too-large", context: 10, output: 11 }, { id: "fraction", context: 100, output: 1.5 },
      { id: "bad id", context: 100, output: 10 }, { id: "__hub_reasoning__x", context: 100, output: 10 },
      model("ok"),
    ],
  })
  expect(out["config.customModels.user-custom-magpie"].models.map((m) => m.id)).toEqual(["ok"])
})

test("splits a catalogue past Design's 50-model limit without truncation", () => {
  const models = Array.from({ length: 101 }, (_, i) => model(`vendor/model-${i}`))
  const out = connect({ gateway, models })
  expect(Object.keys(out)).toEqual([
    "config.customModels.user-custom-magpie",
    "config.customModels.user-custom-magpie-2",
    "config.customModels.user-custom-magpie-3",
  ])
  expect(Object.values(out).map((e) => e.models.length)).toEqual([50, 50, 1])
  expect(Object.values(out).flatMap((e) => e.models.map((m) => m.id))).toEqual(models.map((m) => m.id))
})

test("throws when no eligible model remains", () => {
  expect(() => connect({ gateway, models: [{ id: "no-limits" }] })).toThrow(/valid ID/)
})
