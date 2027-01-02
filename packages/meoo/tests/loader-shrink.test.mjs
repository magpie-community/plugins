// tests/loader-shrink.test.mjs —— loader 里的 1 MiB 瘦身与 413 重试接线

import test from "node:test"
import assert from "node:assert/strict"

import { MeooAuthPlugin } from "../index.mjs"
import { MAX_BODY_BYTES } from "../src/body-shrink.mjs"

const auth = {
  type: "oauth",
  access: JSON.stringify({ apiKey: "dummy-personal-ak", projectAk: "meoo_project_test" }),
}

function bigChatBody() {
  // 每条 30KB（低于单条 48KB 阈值，不会触发掐头去尾），靠条数把总量推过 1 MiB；
  // 首轮瘦身只会丢最旧几条，体积仍在 450KB 以上，413 后才有「再压一半」的空间。
  const messages = []
  for (let i = 0; i < 34; i++) {
    messages.push({ role: i % 2 === 0 ? "user" : "assistant", content: `${i}:` + "c".repeat(30 * 1024) })
  }
  messages.push({ role: "user", content: "最后一个问题" })
  return JSON.stringify({ model: "qwen3.8-flash", stream: false, messages })
}

const withStubbedFetch = async (stub, fn) => {
  const original = globalThis.fetch
  globalThis.fetch = stub
  try {
    return await fn()
  } finally {
    globalThis.fetch = original
  }
}

test("chat/completions 超限先瘦身；413 后再压一半重试", async () => {
  const plugin = await MeooAuthPlugin({ client: {} })
  const loader = await plugin.auth.loader(async () => auth, { id: "meoo" })

  const bodies = []
  const stub = async (_url, init) => {
    bodies.push(init.body)
    if (bodies.length === 1) return new Response("too large", { status: 413 })
    return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } })
  }

  const res = await withStubbedFetch(stub, () =>
    loader.fetch("https://api.meoo.host/meoo-ai/compatible-mode/v1/chat/completions", {
      method: "POST",
      body: bigChatBody(),
    }),
  )

  assert.equal(res.status, 200)
  assert.equal(bodies.length, 2)
  assert.ok(Buffer.byteLength(bodies[0], "utf8") <= MAX_BODY_BYTES)
  assert.ok(Buffer.byteLength(bodies[1], "utf8") < Buffer.byteLength(bodies[0], "utf8"))
  assert.match(bodies[1], /最后一个问题/)
})

test("非 chat/completions 请求不瘦身（/models 原样转发）", async () => {
  const plugin = await MeooAuthPlugin({ client: {} })
  const loader = await plugin.auth.loader(async () => auth, { id: "meoo" })

  const body = "x".repeat(MAX_BODY_BYTES + 100)
  let seen = ""
  const stub = async (_url, init) => {
    seen = init.body
    return new Response("{}", { status: 200 })
  }

  await withStubbedFetch(stub, () =>
    loader.fetch("https://api.meoo.host/meoo-ai/compatible-mode/v1/models", { method: "POST", body }),
  )
  assert.equal(seen, body)
})

test("未超限的 chat 请求保持原字符串", async () => {
  const plugin = await MeooAuthPlugin({ client: {} })
  const loader = await plugin.auth.loader(async () => auth, { id: "meoo" })

  const body = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] })
  let seen = ""
  const stub = async (_url, init) => {
    seen = init.body
    return new Response("{}", { status: 200 })
  }

  await withStubbedFetch(stub, () =>
    loader.fetch("https://api.meoo.host/meoo-ai/compatible-mode/v1/chat/completions", { method: "POST", body }),
  )
  assert.equal(seen, body)
})