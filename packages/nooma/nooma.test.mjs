import { expect, test } from "bun:test"
import { agent, connect } from "./nooma.agent.js"

test("says where Nooma keeps magpie's settings, with no single model", () => {
  expect(agent).toMatchObject({
    id: "nooma",
    name: "Nooma",
    dir: "~/.nooma",
    config: "~/.nooma/magpie-agent.json",
    format: "json",
    ua: ["nooma"],
  })
  expect("model" in agent).toBe(false)
})

test("shows Nooma's own icon, as the package gives it", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  expect(agent.icon.startsWith("data:image/png;base64,")).toBe(true)
  expect(pkg.magpie.icon).toBe(agent.icon)
})

test("points Nooma at magpie with the gateway key and models magpie sends", () => {
  const out = connect({
    gateway: { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-key-123" },
    models: [
      { id: "deepseek/deepseek-flash", name: "DeepSeek Flash", context: 128000, output: 8192, images: false, efforts: ["low", "high"] },
      { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", context: 1000000, output: 65536, images: true, video: true, audio: true, efforts: ["medium"] },
      { id: "", name: "dropped" },
    ],
    agent: { id: "nooma", config: "/home/u/.nooma/magpie-agent.json" },
  })
  expect(out).toEqual({
    enabled: true,
    gatewayUrl: "http://127.0.0.1:3425",
    v1Url: "http://127.0.0.1:3425/v1",
    apiKey: "magpie-key-123",
    models: [
      { id: "deepseek/deepseek-flash", name: "DeepSeek Flash", context: 128000, output: 8192, images: false, efforts: ["low", "high"] },
      { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", context: 1000000, output: 65536, images: true, video: true, audio: true, efforts: ["medium"] },
    ],
  })
})

test("refuses missing gateway url or key instead of inventing a fallback key", () => {
  expect(() => connect({ gateway: { url: "http://127.0.0.1:3425", key: "" }, models: [] })).toThrow()
  expect(() => connect({ gateway: { url: "", key: "magpie-key-123" }, models: [] })).toThrow()
})
