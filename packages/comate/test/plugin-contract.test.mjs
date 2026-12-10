import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

test("index.mjs strictly exports only BaiduComateBridgePlugin function", async () => {
  const mod = await import("../index.mjs")
  assert.deepEqual(Object.keys(mod), ["BaiduComateBridgePlugin"])
  assert.equal(typeof mod.BaiduComateBridgePlugin, "function")
})

test("package.json has valid magpie metadata with bilingual risk summaries", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.equal(pkg.type, "module")
  assert.equal(pkg.main, "./opencode.mjs")
  assert.equal(pkg.exports?.["."], "./opencode2.mjs")
  assert.ok(pkg.magpie?.name)
  assert.ok(pkg.magpie?.icon?.startsWith("data:image/"))
  assert.match(pkg.magpie?.summary?.en || "", /unofficial|risk/i)
  assert.match(pkg.magpie?.summary?.zh || "", /非官方|风险/)
})

test("auth.options keys match Magpie lowercase snake_case contract", async () => {
  const { BaiduComateBridgePlugin } = await import("../index.mjs")
  const hooks = await BaiduComateBridgePlugin()
  assert.ok(Array.isArray(hooks.auth.options))
  assert.ok(hooks.auth.options.length >= 2)
  for (const opt of hooks.auth.options) {
    assert.match(opt.key, /^[a-z0-9_-]{1,40}$/)
  }
})

test("config and chat.headers hooks behave cleanly", async () => {
  const { BaiduComateBridgePlugin } = await import("../index.mjs")
  const hooks = await BaiduComateBridgePlugin()
  const cfg = {}
  await hooks.config(cfg)
  assert.equal(cfg.provider.comate.npm, "@ai-sdk/openai-compatible")

  const out = {}
  await hooks["chat.headers"]({ model: { providerID: "comate" }, sessionID: "sess-123" }, out)
  assert.equal(out.headers["x-magpie-session"], "sess-123")

  const otherOut = {}
  await hooks["chat.headers"]({ model: { providerID: "other" }, sessionID: "sess-123" }, otherOut)
  assert.equal(otherOut.headers, undefined)
})

test("magpie options are read dynamically per request", async () => {
  const { BaiduComateBridgePlugin } = await import("../index.mjs")
  let mcpEnabled = false
  const capturedBodies = []
  const fakeFetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/v2/conversation")) {
      return new Response(JSON.stringify({ code: 200, data: { id: "conv-1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/task")) {
      return new Response(JSON.stringify({ code: 200, data: { taskId: "task-1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/execute")) {
      capturedBodies.push(JSON.parse(init.body))
      const sse = `data: ${JSON.stringify({ content: { type: "ANSWER", detail: { delta: "ok" } } })}\n\n`
      return new Response(sse, { headers: { "content-type": "text/event-stream" } })
    }
    if (u.includes("/models/available")) {
      return new Response(JSON.stringify({ status: "OK", data: [] }), {
        headers: { "content-type": "application/json" },
      })
    }
    throw new Error(`Unexpected url: ${u}`)
  }

  const hooks = await BaiduComateBridgePlugin(
    {
      magpie: {
        option: (_pid, key) => (key === "mcp_tool_mode" ? mcpEnabled : false),
      },
    },
    { fetchImpl: fakeFetch },
  )
  const loader = hooks.auth.loader(async () => ({ type: "oauth", license: "lic-test-1234" }))
  const reqBody = {
    model: "glm-5.3",
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "bash", parameters: { type: "object" } } }],
  }

  const res1 = await loader.fetch("https://comate.baidu.com/baidu-comate-bridge/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify(reqBody),
  })
  assert.equal(res1.status, 200)
  assert.equal(capturedBodies[0].hasMcp, false)

  // Toggle option dynamically without re-initializing plugin
  mcpEnabled = true
  const res2 = await loader.fetch("https://comate.baidu.com/baidu-comate-bridge/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify(reqBody),
  })
  assert.equal(res2.status, 200)
  assert.equal(capturedBodies[1].hasMcp, true)
})

test("provider.models supports Magpie (provider, { auth }) signature", async () => {
  const { BaiduComateBridgePlugin } = await import("../index.mjs")
  const fakeFetch = async (url) => {
    assert.match(String(url), /\/api\/v2\/api\/models\/available/)
    return new Response(
      JSON.stringify({
        status: "OK",
        data: [
          {
            modelId: "glm-5.3_xyz",
            displayName: "GLM-5.3",
            maxContextWindow: 1000,
            ratio: "1x",
            supportThinking: true,
            supportImage: false,
          },
        ],
      }),
      { headers: { "content-type": "application/json" } },
    )
  }

  const hooks = await BaiduComateBridgePlugin({}, { fetchImpl: fakeFetch })
  const models = await hooks.provider.models(
    { id: "comate", models: {} },
    { auth: { type: "oauth", license: "lic-real-123" } },
  )
  assert.ok(models["glm-5.3_xyz"])
  assert.equal(models["glm-5.3_xyz"].name, "GLM-5.3")
  assert.equal(models["glm-5.3_xyz"].rate, 1)
  assert.equal(models["glm-5.3_xyz"].limit.context, 1_000_000)
})

test("registry.json providers match config registered provider id", async () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const registryPath = join(root, "..", "..", "registry.json")
  const registry = JSON.parse(readFileSync(registryPath, "utf8"))
  const entry = registry.plugins.find((p) => p.package === pkg.name)
  assert.ok(entry, `missing ${pkg.name} in registry.json`)

  const { BaiduComateBridgePlugin } = await import("../index.mjs")
  const hooks = await BaiduComateBridgePlugin()
  const cfg = { provider: {} }
  await hooks.config(cfg)
  assert.deepEqual(entry.providers, Object.keys(cfg.provider))
  assert.equal(hooks.auth.provider, entry.providers[0])
})
