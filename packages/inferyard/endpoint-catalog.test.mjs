import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildCatalog, discoverCatalog } from "./catalog.mjs"
import {
  ENDPOINT_ENV_VAR,
  normalizeServiceBaseUrl,
  readEndpointRecord,
  resolveEndpointPath,
  validateLoopbackHttpUrl,
} from "./endpoint.mjs"
import { createMcpClient, sendJsonRpc } from "./mcp.mjs"

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "inferyard-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe("resolveEndpointPath", () => {
  test("prefers explicit path over env and OS default", () => {
    const res = resolveEndpointPath("/custom/ep.json", {
      platform: "darwin",
      homeDir: "/Users/alice",
      env: { [ENDPOINT_ENV_VAR]: "/env/ep.json" },
    })
    expect(res).toBe("/custom/ep.json")
  })

  test("prefers INFERYARD_STUDIO_MCP_ENDPOINT over OS default", () => {
    const res = resolveEndpointPath("", {
      platform: "linux",
      homeDir: "/home/alice",
      env: { [ENDPOINT_ENV_VAR]: "~/override/mcp-endpoint.json" },
    })
    expect(res).toBe("/home/alice/override/mcp-endpoint.json")
  })

  test("resolves macOS, Windows, and Linux defaults matching Studio os.UserConfigDir", () => {
    expect(resolveEndpointPath("", { platform: "darwin", homeDir: "/Users/alice", env: {} })).toBe(
      "/Users/alice/Library/Application Support/InferYard Studio/mcp-endpoint.json",
    )
    expect(
      resolveEndpointPath("", {
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: { APPDATA: "C:\\Users\\alice\\CustomRoaming" },
      }),
    ).toBe("C:\\Users\\alice\\CustomRoaming\\InferYard Studio\\mcp-endpoint.json")
    expect(resolveEndpointPath("", { platform: "win32", homeDir: "C:\\Users\\alice", env: {} })).toBe(
      "C:\\Users\\alice\\AppData\\Roaming\\InferYard Studio\\mcp-endpoint.json",
    )
    expect(
      resolveEndpointPath("", {
        platform: "linux",
        homeDir: "/home/alice",
        env: { XDG_CONFIG_HOME: "/xdg/cfg" },
      }),
    ).toBe("/xdg/cfg/InferYard Studio/mcp-endpoint.json")
    expect(resolveEndpointPath("", { platform: "linux", homeDir: "/home/alice", env: {} })).toBe(
      "/home/alice/.config/InferYard Studio/mcp-endpoint.json",
    )
  })
})

describe("readEndpointRecord & URL validation", () => {
  test("rejects missing file without creating any directory or file", () => {
    const dir = makeTempDir()
    const missingDir = join(dir, "InferYard Studio")
    const missingFile = join(missingDir, "mcp-endpoint.json")
    expect(() => readEndpointRecord(missingFile)).toThrow(/InferYard Studio is not running/)
    expect(existsSync(missingDir)).toBe(false)
    expect(existsSync(missingFile)).toBe(false)
  })

  test("rejects symlinks and non-regular files", () => {
    const dir = makeTempDir()
    const target = join(dir, "real.json")
    const link = join(dir, "link.json")
    const subdir = join(dir, "dir.json")
    writeFileSync(target, JSON.stringify({ url: "http://127.0.0.1:48857/mcp", token: "tok-1" }))
    symlinkSync(target, link)
    mkdirSync(subdir)

    expect(() => readEndpointRecord(link)).toThrow(/symlink/i)
    expect(() => readEndpointRecord(subdir)).toThrow(/non-regular/i)
  })

  test("rejects malformed JSON, missing fields, non-loopback URLs, https, and userinfo", () => {
    const dir = makeTempDir()
    const badJson = join(dir, "bad.json")
    writeFileSync(badJson, "{not-json")
    expect(() => readEndpointRecord(badJson)).toThrow(/invalid JSON/i)

    const cases = [
      { url: "http://example.com:48857/mcp", token: "secret-abc" },
      { url: "http://192.168.1.50:48857/mcp", token: "secret-abc" },
      { url: "http://0.0.0.0:48857/mcp", token: "secret-abc" },
      { url: "https://127.0.0.1:48857/mcp", token: "secret-abc" },
      { url: "http://user:pass@127.0.0.1:48857/mcp", token: "secret-abc" },
      { url: "http://@127.0.0.1:48857/mcp", token: "secret-abc" },
      { url: "http://127.0.0.1:0/mcp", token: "secret-abc" },
      { url: "http://127.0.0.1:48857/mcp", token: "" },
    ]
    for (const [i, payload] of cases.entries()) {
      const f = join(dir, `case-${i}.json`)
      writeFileSync(f, JSON.stringify(payload))
      try {
        readEndpointRecord(f)
        throw new Error(`case ${i} should have failed`)
      } catch (error) {
        expect(error.message).not.toContain("secret-abc")
      }
    }
  })

  test("accepts 127.0.0.1, localhost, and [::1] and normalizes 0.0.0.0 / [::] for local services", () => {
    expect(validateLoopbackHttpUrl("http://127.0.0.1:48857/mcp").href).toBe("http://127.0.0.1:48857/mcp")
    expect(validateLoopbackHttpUrl("http://localhost:48857/mcp").href).toBe("http://localhost:48857/mcp")
    expect(validateLoopbackHttpUrl("http://[::1]:48857/mcp").href).toBe("http://[::1]:48857/mcp")

    expect(normalizeServiceBaseUrl("http://0.0.0.0:8080", { allowWildcard: true })).toEqual({
      baseURL: "http://127.0.0.1:8080/v1",
      port: 8080,
    })
    expect(normalizeServiceBaseUrl("http://[::]:8081/v1/", { allowWildcard: true })).toEqual({
      baseURL: "http://127.0.0.1:8081/v1",
      port: 8081,
    })
    expect(() => normalizeServiceBaseUrl("http://0.0.0.0:8080", { allowWildcard: false })).toThrow(/non-loopback/i)
  })
})

describe("MCP client", () => {
  test("sends stateless POST JSON-RPC without Origin, with redirect error, and rotates seamlessly on Studio restart", async () => {
    const dir = makeTempDir()
    const epPath = join(dir, "mcp-endpoint.json")
    writeFileSync(
      epPath,
      JSON.stringify({ version: "0.0.55", url: "http://127.0.0.1:50001/mcp", token: "old-secret-token" }),
    )

    const seen = []
    const fetchMock = async (url, init) => {
      seen.push({ url, init })
      expect(init.method).toBe("POST")
      expect(init.redirect).toBe("error")
      expect(init.headers.origin).toBeUndefined()
      expect(init.headers.Origin).toBeUndefined()

      if (url === "http://127.0.0.1:50001/mcp") {
        // Simulate Studio restarting onto a new port and token mid-flight
        writeFileSync(
          epPath,
          JSON.stringify({ version: "0.0.55", url: "http://127.0.0.1:50002/mcp", token: "new-secret-token" }),
        )
        return new Response("unauthorized", { status: 401 })
      }
      expect(init.headers.authorization).toBe("Bearer new-secret-token")
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: "ping-1", result: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }

    const client = createMcpClient({ explicitPath: epPath, fetchImpl: fetchMock })
    const res = await client.ping()
    expect(res).toEqual({
      ok: true,
      endpoint: { path: epPath, url: "http://127.0.0.1:50002/mcp", version: "0.0.55" },
    })
    expect(seen).toHaveLength(2)
    expect("token" in res.endpoint).toBe(false)
  })

  test("never sends MCP token to non-loopback URL and scrubs token from errors", async () => {
    let called = false
    await expect(
      sendJsonRpc(
        { url: "http://evil.example:9000/mcp", token: "top-secret-token-999" },
        { jsonrpc: "2.0", id: 1, method: "ping" },
        {
          fetchImpl: async () => {
            called = true
            return new Response("{}")
          },
        },
      ),
    ).rejects.toThrow(/non-loopback/i)
    expect(called).toBe(false)

    await expect(
      sendJsonRpc(
        { url: "http://127.0.0.1:50001/mcp", token: "top-secret-token-999" },
        { jsonrpc: "2.0", id: 1, method: "ping" },
        {
          fetchImpl: async () => {
            throw new Error("boom with top-secret-token-999 inside")
          },
        },
      ),
    ).rejects.toThrow(/\[REDACTED\]/)
  })
})

describe("catalog discovery & disambiguation", () => {
  test("discovers local services, normalizes 0.0.0.0, disambiguates duplicates, and filters remote tunnels", () => {
    const { models, routes } = buildCatalog({
      localServices: [
        {
          service_id: "loc-1",
          state: "running",
          served_model: "qwen3-8b",
          engine_name: "llama.cpp",
          endpoint: "http://0.0.0.0:48857/v1",
          port: 48857,
          context_size: 32768,
        },
        {
          service_id: "loc-2",
          state: "running",
          model_name: "qwen3-8b",
          engine_name: "mlx-lm",
          endpoint: "",
          port: 48858,
          context_size: 16384,
        },
        {
          service_id: "loc-3",
          state: "running",
          model: "deepseek-r1",
          engine_name: "vllm",
          endpoint: "http://127.0.0.1:48859",
          port: 48859,
          context_size: 0,
        },
        {
          service_id: "loc-4",
          state: "running",
          served_model: "qwen3-8b",
          engine_name: "llama.cpp",
          endpoint: "http://127.0.0.1:48861/v1",
          port: 48861,
        },
        {
          service_id: "loc-stopped",
          state: "stopped",
          served_model: "stopped-model",
          engine_name: "llama.cpp",
          endpoint: "http://127.0.0.1:48862/v1",
        },
        {
          service_id: "loc-bad-host",
          state: "running",
          served_model: "lan-model",
          engine_name: "llama.cpp",
          endpoint: "http://192.168.1.99:48863/v1",
        },
      ],
      nodes: [
        {
          online: true,
          record: { node_id: "node-1", display_name: "GPU Box" },
          services: [
            {
              service_id: "rem-1",
              state: "running",
              served_model: "qwen3-72b",
              engine_name: "vllm",
              port: 8000,
              context_size: 65536,
            },
            {
              service_id: "rem-no-tunnel",
              state: "running",
              served_model: "unreachable-remote",
              engine_name: "vllm",
              port: 8001,
            },
          ],
        },
        {
          online: false,
          record: { node_id: "node-off", display_name: "Offline Box" },
          services: [
            {
              service_id: "rem-off",
              state: "running",
              served_model: "offline-model",
              engine_name: "llama.cpp",
              port: 8002,
            },
          ],
        },
      ],
      tunnels: [
        {
          tunnel_id: "tun-1",
          node_id: "node-1",
          service_id: "rem-1",
          local_url: "http://127.0.0.1:18001",
          local_port: 18001,
        },
        {
          tunnel_id: "tun-off",
          node_id: "node-off",
          service_id: "rem-off",
          local_url: "http://127.0.0.1:18002",
          local_port: 18002,
        },
      ],
    })

    expect(Object.keys(models).sort()).toEqual([
      "deepseek-r1",
      "gpu-box/qwen3-72b",
      "qwen3-8b@llama-cpp@48857",
      "qwen3-8b@llama-cpp@48861",
      "qwen3-8b@mlx-lm",
    ])

    expect(models["deepseek-r1"].name).toBe("deepseek-r1 (vllm)")
    expect(models["deepseek-r1"].limit).toBeUndefined()
    expect(models["deepseek-r1"].cost).toEqual({ input: 0, output: 0, cache: { read: 0, write: 0 } })

    expect(models["qwen3-8b@llama-cpp@48857"].limit).toEqual({ context: 32768, output: 8192 })
    expect(routes.get("qwen3-8b@llama-cpp@48857")).toMatchObject({
      upstreamModel: "qwen3-8b",
      baseURL: "http://127.0.0.1:48857/v1",
    })
    expect(routes.get("qwen3-8b@mlx-lm")).toMatchObject({
      upstreamModel: "qwen3-8b",
      baseURL: "http://127.0.0.1:48858/v1",
    })

    expect(models["gpu-box/qwen3-72b"].name).toBe("[GPU Box] qwen3-72b (vllm)")
    expect(models["gpu-box/qwen3-72b"].limit).toEqual({ context: 65536, output: 16384 })
    expect(routes.get("gpu-box/qwen3-72b")).toMatchObject({
      upstreamModel: "qwen3-72b",
      baseURL: "http://127.0.0.1:18001/v1",
      scope: "remote",
    })
  })

  test("offers current through Studio's gateway, with or without a running model", () => {
    const gateway = { base_url: "http://127.0.0.1:11435/v1", current_model: "current" }
    const service = (id, model, port, context_size) => ({ service_id: id, state: "running", served_model: model, port, context_size })
    const { models, routes } = buildCatalog({
      localServices: [service("a", "qwen3-8b", 41001, 8192), service("b", "gemma-3", 41002, 32768)],
      gateway: { ...gateway, current_target: { service_id: "b", scope: "local" } },
    })
    expect(Object.keys(models)).toEqual(["current", "qwen3-8b", "gemma-3"])
    expect(models.current.limit).toEqual({ context: 32768, output: 8192 })
    expect(routes.get("current")).toMatchObject({ upstreamModel: "current", baseURL: "http://127.0.0.1:11435/v1" })

    expect(Object.keys(buildCatalog({ gateway }).models)).toEqual(["current"])
    expect(Object.keys(buildCatalog({ gateway: { ...gateway, base_url: "http://192.168.1.9:11435/v1" } }).models)).toEqual([])
    const named = buildCatalog({ localServices: [service("a", "current", 41001)], gateway })
    expect(named.routes.get("current").baseURL).toBe("http://127.0.0.1:11435/v1")
    expect(Object.keys(named.models)).toHaveLength(2)
  })

  test("degrades gracefully to local services if nodes_list or tunnels_list fails", async () => {
    const fakeMcp = {
      async callTool(name) {
        if (name === "services_list") {
          return {
            services: [
              {
                service_id: "loc-1",
                state: "running",
                served_model: "local-only",
                engine_name: "mlx",
                port: 49000,
              },
            ],
          }
        }
        throw new Error("remote node subsystem unavailable")
      },
    }
    const { models } = await discoverCatalog(fakeMcp)
    expect(Object.keys(models)).toEqual(["local-only"])
  })
})
