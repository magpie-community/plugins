import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "./index.mjs"

const DASHSCOPE_REPLY = {
  output: { choices: [{ message: { content: [{ type: "image", image: "https://oss.example/x.png" }] } }] },
  request_id: "r1",
}

test("config declares the image models with an image output", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  const m = config.provider["qwencloud-plus"].models["qwen-image-3.0-pro"]
  expect(m).toBeTruthy()
  expect(m.modalities.output).toContain("image")
})

test("loader.fetch answers /images/generations from the dashscope endpoint", async () => {
  let seen
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), body: init?.body }
    return { ok: true, status: 200, json: async () => DASHSCOPE_REPLY }
  }
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, fetchImpl })
  const opts = await plugin.auth.loader(async () => ({ type: "oauth", cookie: "c", key: "sk-acc" }))
  const res = await opts.fetch("http://gateway/v1/images/generations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "qwencloud-plus/qwen-image-3.0-pro", prompt: "a red apple", size: "1024x1024" }),
  })
  const out = await res.json()
  expect(seen.url).toContain("/api/v1/services/aigc/multimodal-generation/generation")
  expect(seen.body).toContain("a red apple")
  expect(out.data[0].url).toBe("https://oss.example/x.png")
})

test("loader.fetch still passes chat requests through to the compatible endpoint", async () => {
  let seen
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), auth: new Headers(init?.headers).get("authorization") }
    return { ok: true, status: 200, json: async () => ({ choices: [] }) }
  }
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, fetchImpl })
  const opts = await plugin.auth.loader(async () => ({ type: "oauth", key: "sk-acc" }))
  await opts.fetch("http://gateway/v1/chat/completions", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })
  expect(seen.url).toContain("compatible-mode/v1/chat/completions")
  expect(seen.auth).toBe("Bearer sk-acc")
})