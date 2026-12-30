import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal } from "./index.mjs"
import * as opencode1 from "./opencode.mjs"
import opencode2Default, { setup as setupOpencode2 } from "./opencode2.mjs"

const { createPlugin, PROVIDER_ID, VIRTUAL_BASE_URL } = _internal
const MCP_TOKEN = "inferyard-mcp-secret-token-never-leak"

const tempDirs = []
function writeEndpoint(url = "http://127.0.0.1:51000/mcp", token = MCP_TOKEN) {
  const dir = mkdtempSync(join(tmpdir(), "inferyard-plugin-test-"))
  tempDirs.push(dir)
  const file = join(dir, "mcp-endpoint.json")
  writeFileSync(file, JSON.stringify({ version: "0.0.55", pid: 4242, url, token }))
  return file
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function mcpJsonResponse(id, payload) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )
}

describe("auth methods & config purity", () => {
  test("config registers inferyard without touching network or filesystem", async () => {
    let fetchCalled = false
    const hooks = createPlugin({
      fetchImpl: async () => {
        fetchCalled = true
        throw new Error("should not call fetch")
      },
      env: {},
      homeDir: "/nonexistent/home/that/must/not/be/read",
    })
    const cfg = { provider: {} }
    await hooks.config(cfg)
    expect(fetchCalled).toBe(false)
    expect(cfg.provider[PROVIDER_ID]).toEqual({
      name: "InferYard",
      npm: "@ai-sdk/openai-compatible",
      api: VIRTUAL_BASE_URL,
      models: {},
    })
  })

  test("auto-discover and custom path sign-in methods ping Studio without storing static MCP token", async () => {
    const epFile = writeEndpoint()
    const fetchMock = async (url, init) => {
      expect(url).toBe("http://127.0.0.1:51000/mcp")
      expect(init.headers.authorization).toBe(`Bearer ${MCP_TOKEN}`)
      const rpc = JSON.parse(init.body)
      expect(rpc.method).toBe("ping")
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }

    const hooks = createPlugin({
      fetchImpl: fetchMock,
      env: { INFERYARD_STUDIO_MCP_ENDPOINT: epFile },
    })

    const autoRes = await hooks.auth.methods[0].authorize({})
    expect(autoRes.type).toBe("success")
    expect(autoRes.key).toBe("auto")
    expect(JSON.stringify(autoRes)).not.toContain(MCP_TOKEN)

    const customRes = await hooks.auth.methods[1].authorize({ endpointPath: epFile })
    expect(customRes.type).toBe("success")
    expect(customRes.key).toBe(`custom:${epFile}`)
    expect(customRes.metadata.endpointPath).toBe(epFile)
    expect(JSON.stringify(customRes)).not.toContain(MCP_TOKEN)
  })

  test("auto-discover returns clear failed result when Studio is not running", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inferyard-empty-"))
    tempDirs.push(dir)
    const hooks = createPlugin({
      env: { INFERYARD_STUDIO_MCP_ENDPOINT: join(dir, "missing.json") },
    })
    const res = await hooks.auth.methods[0].authorize({})
    expect(res.type).toBe("failed")
    expect(res.error).toContain("InferYard Studio is not running")
  })
})

describe("dynamic fetch routing", () => {
  test("routes to correct port, restores upstream model name, preserves payload, strips placeholder auth, and sets redirect error", async () => {
    const epFile = writeEndpoint()
    let servicesState = [
      {
        service_id: "svc-a",
        state: "running",
        served_model: "qwen3-8b",
        engine_name: "llama.cpp",
        endpoint: "http://127.0.0.1:41001/v1",
        port: 41001,
        context_size: 32768,
      },
      {
        service_id: "svc-b",
        state: "running",
        served_model: "qwen3-8b",
        engine_name: "mlx",
        endpoint: "http://127.0.0.1:41002/v1",
        port: 41002,
      },
    ]

    const engineCalls = []
    const fetchMock = async (url, init) => {
      if (url === "http://127.0.0.1:51000/mcp") {
        const rpc = JSON.parse(init.body)
        if (rpc.params?.name === "services_list") return mcpJsonResponse(rpc.id, { services: servicesState })
        if (rpc.params?.name === "nodes_list") return mcpJsonResponse(rpc.id, { nodes: [] })
        if (rpc.params?.name === "tunnels_list") return mcpJsonResponse(rpc.id, { tunnels: [] })
        return mcpJsonResponse(rpc.id, {})
      }
      engineCalls.push({ url, init, body: JSON.parse(init.body) })
      return new Response(
        JSON.stringify({ id: "cmpl-1", object: "chat.completion", choices: [{ message: { role: "assistant", content: "ok" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }

    const hooks = createPlugin({
      fetchImpl: fetchMock,
      env: { INFERYARD_STUDIO_MCP_ENDPOINT: epFile },
    })
    const auth = { type: "api", key: "auto" }
    const models = await hooks.provider.models({ models: {} }, { auth })
    expect(Object.keys(models).sort()).toEqual(["qwen3-8b@llama-cpp", "qwen3-8b@mlx"])

    const loaded = await hooks.auth.loader(async () => auth)
    const res = await loaded.fetch(`${VIRTUAL_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer inferyard-local",
        "x-api-key": "should-be-stripped",
        "x-magpie-trace": "internal",
        origin: "https://browser.invalid",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "qwen3-8b@mlx",
        stream: true,
        reasoning_effort: "high",
        tools: [{ type: "function", function: { name: "read_file" } }],
        messages: [{ role: "user", content: "hi" }],
      }),
    })

    expect(res.status).toBe(200)
    expect(engineCalls).toHaveLength(1)
    expect(engineCalls[0].url).toBe("http://127.0.0.1:41002/v1/chat/completions")
    expect(engineCalls[0].init.redirect).toBe("error")
    expect(engineCalls[0].init.headers.get("authorization")).toBeNull()
    expect(engineCalls[0].init.headers.get("x-api-key")).toBeNull()
    expect(engineCalls[0].init.headers.get("x-magpie-trace")).toBeNull()
    expect(engineCalls[0].init.headers.get("origin")).toBeNull()
    expect(JSON.stringify(Object.fromEntries(engineCalls[0].init.headers.entries()))).not.toContain(MCP_TOKEN)
    expect(engineCalls[0].body).toEqual({
      model: "qwen3-8b",
      stream: true,
      reasoning_effort: "high",
      tools: [{ type: "function", function: { name: "read_file" } }],
      messages: [{ role: "user", content: "hi" }],
    })
  })

  test("refreshes on cache miss for newly started service, retries once on port change, and returns 503 when stopped", async () => {
    const epFile = writeEndpoint()
    let servicesState = [
      {
        service_id: "svc-1",
        state: "running",
        served_model: "llama-3",
        engine_name: "llama.cpp",
        endpoint: "http://127.0.0.1:42001/v1",
        port: 42001,
      },
    ]
    let failOldPort = false

    const fetchMock = async (url, init) => {
      if (url === "http://127.0.0.1:51000/mcp") {
        const rpc = JSON.parse(init.body)
        if (rpc.params?.name === "services_list") return mcpJsonResponse(rpc.id, { services: servicesState })
        if (rpc.params?.name === "nodes_list") return mcpJsonResponse(rpc.id, { nodes: [] })
        if (rpc.params?.name === "tunnels_list") return mcpJsonResponse(rpc.id, { tunnels: [] })
        return mcpJsonResponse(rpc.id, {})
      }
      if (url === "http://127.0.0.1:42001/v1/chat/completions" && failOldPort) {
        throw Object.assign(new Error("connect ECONNREFUSED"), { cause: { code: "ECONNREFUSED" } })
      }
      return new Response(JSON.stringify({ ok: true, hit: url }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }

    const hooks = createPlugin({
      fetchImpl: fetchMock,
      env: { INFERYARD_STUDIO_MCP_ENDPOINT: epFile },
    })
    const auth = { type: "api", key: "auto" }
    const loaded = await hooks.auth.loader(async () => auth)

    // 1. Cache miss hits MCP refresh and finds newly started service
    const r1 = await loaded.fetch(`${VIRTUAL_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "llama-3", messages: [{ role: "user", content: "ping" }] }),
    })
    expect(r1.status).toBe(200)
    expect(await r1.json()).toEqual({ ok: true, hit: "http://127.0.0.1:42001/v1/chat/completions" })

    // 2. Service restarts on a new port -> connection failure triggers refresh + 1 retry on new port
    failOldPort = true
    servicesState = [
      {
        service_id: "svc-1",
        state: "running",
        served_model: "llama-3",
        engine_name: "llama.cpp",
        endpoint: "http://127.0.0.1:42099/v1",
        port: 42099,
      },
    ]
    const r2 = await loaded.fetch(`${VIRTUAL_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "llama-3", messages: [{ role: "user", content: "after restart" }] }),
    })
    expect(r2.status).toBe(200)
    expect(await r2.json()).toEqual({ ok: true, hit: "http://127.0.0.1:42099/v1/chat/completions" })

    // 3. Service stops -> returns OpenAI JSON 503 locally without leaking MCP token
    servicesState = []
    const r3 = await loaded.fetch(`${VIRTUAL_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "nonexistent-model", messages: [{ role: "user", content: "hello" }] }),
    })
    expect(r3.status).toBe(503)
    const errBody = await r3.json()
    expect(errBody.error.code).toBe("model_not_running")
    expect(errBody.error.message).toContain("nonexistent-model")
    expect(JSON.stringify(errBody)).not.toContain(MCP_TOKEN)

    // 4. GET /v1/models handled locally via Studio MCP
    servicesState = [
      {
        service_id: "svc-2",
        state: "running",
        served_model: "gemma-3",
        engine_name: "mlx",
        port: 43000,
      },
    ]
    const r4 = await loaded.fetch(`${VIRTUAL_BASE_URL}/models`, { method: "GET" })
    expect(r4.status).toBe(200)
    expect(await r4.json()).toEqual({
      object: "list",
      data: [{ id: "gemma-3", object: "model", owned_by: "inferyard" }],
    })
  })
})

describe("current model", () => {
  test("never sends a prompt to the gateway's former port", async () => {
    const epFile = writeEndpoint()
    let port = 11435 // the former port keeps answering, as another program may take it
    let studioRunning = true
    const sent = []
    const hooks = createPlugin({
      env: { INFERYARD_STUDIO_MCP_ENDPOINT: epFile },
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body)
        if (url === "http://127.0.0.1:51000/mcp") {
          if (!studioRunning) throw new Error("connect ECONNREFUSED")
          const gateway = { base_url: `http://127.0.0.1:${port}/v1`, current_model: "current" }
          return mcpJsonResponse(body.id, { services: [], nodes: [], tunnels: [], gateway })
        }
        sent.push({ url, model: body.model })
        return new Response("{}")
      },
    })
    const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "auto" }))
    const ask = () => loaded.fetch(`${VIRTUAL_BASE_URL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "current" }) })
    expect((await ask()).status).toBe(200)
    port = 11436
    expect((await ask()).status).toBe(200)
    studioRunning = false
    expect((await ask()).status).toBe(503)
    expect(sent).toEqual([
      { url: "http://127.0.0.1:11435/v1/chat/completions", model: "current" },
      { url: "http://127.0.0.1:11436/v1/chat/completions", model: "current" },
    ])
  })
})

describe("OpenCode 1.x and 2.x entrypoints", () => {
  test("opencode.mjs exports only plugin functions", () => {
    const entries = Object.entries(opencode1)
    expect(entries.length).toBe(1)
    expect(entries[0][0]).toBe("InferYardPlugin")
    expect(typeof entries[0][1]).toBe("function")
  })

  test("opencode2.mjs default exports {id, setup} and registers methods, provider, and sdk hook", async () => {
    expect(opencode2Default.id).toBe("@magpie-community/inferyard")
    expect(typeof opencode2Default.setup).toBe("function")

    const registeredMethods = []
    const addedProviders = []
    const sdkHooks = []
    const ctx = {
      location: { directory: tmpdir() },
      integration: {
        connection: {
          active: async () => undefined,
          resolve: async () => undefined,
        },
        transform: async (fn) =>
          fn({
            update: () => {},
            method: { update: (m) => registeredMethods.push(m) },
          }),
      },
      provider: {
        transform: async (fn) => fn({ add: (p) => addedProviders.push(p) }),
        reload: async () => {},
      },
      aisdk: {
        hook: async (name, fn, filter) => sdkHooks.push({ name, fn, filter }),
      },
    }

    const dispose = await setupOpencode2(ctx, opencode1)
    expect(typeof dispose).toBe("function")
    expect(registeredMethods).toHaveLength(2)
    expect(registeredMethods[0].integrationID).toBe(PROVIDER_ID)
    expect(registeredMethods[1].method.form?.[0]?.key).toBe("endpointPath")
    expect(addedProviders.some((p) => p.info.id === PROVIDER_ID)).toBe(true)
    expect(sdkHooks.some((h) => h.name === "sdk" && h.filter?.providerID === PROVIDER_ID)).toBe(true)
    dispose()
  })
})
