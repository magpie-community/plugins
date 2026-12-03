import { expect, test } from "bun:test"
import { agent, connect } from "./nooma.agent.js"

test("says where Nooma keeps magpie's settings, with no single model", () => {
  expect(agent).toMatchObject({ id: "nooma", name: "Nooma", dir: "~/.nooma", config: "~/.nooma/magpie-agent.json", format: "json" })
  expect("model" in agent).toBe(false)
})

test("shows Nooma's own icon, as the package gives it", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  expect(agent.icon.startsWith("data:image/png;base64,")).toBe(true)
  expect(pkg.magpie.icon).toBe(agent.icon)
})

test("points Nooma at magpie with its own key and the models it may use", () => {
  const out = connect({
    gateway: { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-nooma" },
    model: { id: "deepseek/deepseek-flash", name: "DeepSeek Flash" },
    models: [
      { id: "deepseek/deepseek-flash", name: "DeepSeek Flash", context: 128000, output: 8192, images: false, efforts: ["low", "high"] },
      { id: "", name: "dropped" },
    ],
    agent: { id: "nooma", config: "/home/u/.nooma/magpie-agent.json" },
  })
  expect(out).toEqual({
    enabled: true,
    gatewayUrl: "http://127.0.0.1:3425",
    v1Url: "http://127.0.0.1:3425/v1",
    apiKey: "magpie-nooma",
    defaultModel: "deepseek/deepseek-flash",
    models: [
      { id: "deepseek/deepseek-flash", name: "DeepSeek Flash", context: 128000, output: 8192, images: false, efforts: ["low", "high"], nativeEndpoints: [] },
    ],
  })
})
