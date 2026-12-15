import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  candidateGatewayUrls,
  configDir,
  dataDir,
  gatewayKey,
  lanAddresses,
  listModels,
  localGatewayBase,
  localGatewayPort,
  originOf,
  readDesktopSettings,
  requestAgentConfig,
  sameOrigin,
} from "../lib/gateway.mjs"

function withEnv(patch, fn) {
  const prev = {}
  for (const key of Object.keys(patch)) {
    prev[key] = process.env[key]
    if (patch[key] === undefined) delete process.env[key]
    else process.env[key] = patch[key]
  }
  try {
    return fn()
  } finally {
    for (const key of Object.keys(patch)) {
      if (prev[key] === undefined) delete process.env[key]
      else process.env[key] = prev[key]
    }
  }
}

async function withEnvAsync(patch, fn) {
  const prev = {}
  for (const key of Object.keys(patch)) {
    prev[key] = process.env[key]
    if (patch[key] === undefined) delete process.env[key]
    else process.env[key] = patch[key]
  }
  try {
    return await fn()
  } finally {
    for (const key of Object.keys(patch)) {
      if (prev[key] === undefined) delete process.env[key]
      else process.env[key] = prev[key]
    }
  }
}

describe("magpie config and gateway helpers", () => {
  test("reads settings, gateway port, data dir and key with option overrides", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-unit-"))
    try {
      const xdg = path.join(tmp, "xdg")
      const cfg = path.join(xdg, "magpie")
      fs.mkdirSync(cfg, { recursive: true })
      fs.writeFileSync(path.join(cfg, "settings.json"), JSON.stringify({ lanKey: "lan-key", lan: true, allowIPs: ["10.0.0.5"] }))
      fs.writeFileSync(path.join(cfg, "gateway.json"), JSON.stringify({ addr: "127.0.0.1:4567" }))
      withEnv(
        { XDG_CONFIG_HOME: xdg, MAGPIE_ADDR: "", MAGPIE_SSH_AGENTS_GATEWAY: "", MAGPIE_SSH_AGENTS_DATA: undefined },
        () => {
          expect(configDir()).toBe(cfg)
          expect(dataDir()).toBe(path.join(cfg, "ssh-agents"))
          expect(readDesktopSettings()).toEqual({ lanKey: "lan-key", lan: true, allowIPs: ["10.0.0.5"] })
          expect(localGatewayPort()).toBe(4567)
          expect(localGatewayBase()).toBe("http://127.0.0.1:4567")
          expect(gatewayKey({}, readDesktopSettings())).toEqual({ key: "lan-key", source: "lanKey" })
          expect(gatewayKey({ gatewayKey: "opt-key" }, readDesktopSettings())).toEqual({ key: "opt-key", source: "options" })
          expect(gatewayKey({}, {})).toEqual({ key: "", source: "none" })
        }
      )
      withEnv(
        {
          XDG_CONFIG_HOME: xdg,
          MAGPIE_SSH_AGENTS_DATA: path.join(tmp, "custom-data"),
          MAGPIE_SSH_AGENTS_GATEWAY: "http://127.0.0.1:9999///",
        },
        () => {
          expect(dataDir()).toBe(path.resolve(tmp, "custom-data"))
          expect(localGatewayBase()).toBe("http://127.0.0.1:9999")
        }
      )
      // No gateway.json: falls back to MAGPIE_ADDR, then to 3425.
      fs.rmSync(path.join(cfg, "gateway.json"))
      withEnv({ XDG_CONFIG_HOME: xdg, MAGPIE_ADDR: "127.0.0.1:5123" }, () => {
        expect(localGatewayPort()).toBe(5123)
      })
      withEnv({ XDG_CONFIG_HOME: xdg, MAGPIE_ADDR: "not-an-address" }, () => {
        expect(localGatewayPort()).toBe(3425)
      })
      fs.writeFileSync(path.join(cfg, "settings.json"), "{not json")
      withEnv({ XDG_CONFIG_HOME: xdg }, () => {
        expect(readDesktopSettings()).toEqual({})
      })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("candidate URLs put explicit and per-server addresses first and avoid duplicates", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-unit-"))
    try {
      const xdg = path.join(tmp, "xdg")
      fs.mkdirSync(path.join(xdg, "magpie"), { recursive: true })
      fs.writeFileSync(path.join(xdg, "magpie", "gateway.json"), JSON.stringify({ addr: "127.0.0.1:4567" }))
      withEnv({ XDG_CONFIG_HOME: xdg }, () => {
        const urls = candidateGatewayUrls(
          { gatewayUrl: "http://override:3425/" },
          { gatewayUrl: "http://server-gw:3425" },
          {}
        )
        expect(urls.slice(0, 2)).toEqual(["http://server-gw:3425", "http://override:3425"])
        expect(new Set(urls).size).toBe(urls.length)
        const same = candidateGatewayUrls({ gatewayUrl: "http://one:3425" }, { gatewayUrl: "http://one:3425" }, {})
        expect(same[0]).toBe("http://one:3425")
        expect(same.filter((u) => u === "http://one:3425")).toHaveLength(1)
        const ips = lanAddresses()
        expect(Array.isArray(ips)).toBe(true)
        expect(new Set(ips).size).toBe(ips.length)
        for (const ip of ips) expect(ip).toMatch(/^\d{1,3}(?:\.\d{1,3}){3}$/)
      })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("origin helpers reject invalid URLs and match default ports", () => {
    expect(originOf("")).toBe("")
    expect(originOf("not a url")).toBe("")
    expect(originOf("https://example.com")).toBe("https://example.com:443")
    expect(originOf("http://example.com/path")).toBe("http://example.com:80")
    expect(sameOrigin("not a url", "http://example.com")).toBe(false)
    expect(sameOrigin("https://example.com", "https://example.com:443/x")).toBe(true)
  })
})

describe("real Magpie gateway API calls", () => {
  let server
  let url
  let modelsFail = false
  let modelRequests = 0
  const configRequests = []

  const start = () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url)
        if (req.method === "GET" && u.pathname === "/v1/models") {
          modelRequests++
          if (modelsFail) return new Response("upstream down", { status: 500 })
          return Response.json({
            data: [
              {
                id: "prov/m1",
                display_name: "Model 1",
                magpie_label: "M1",
                owned_by: "prov",
                context_window: 1000,
                max_output_tokens: 100,
                reasoning: true,
                reasoning_levels: ["low", "high"],
                native_endpoints: ["/v1/responses", 42],
                type: "model",
              },
              {
                id: "prov/m2",
                supported_reasoning_levels: ["low", { effort: "high" }, 7],
                context_length: 2000,
              },
              { id: "" },
              { display_name: "no id" },
            ],
          })
        }
        if (req.method === "POST" && u.pathname === "/v1/magpie/agent-config") {
          const auth = req.headers.get("authorization") || ""
          const body = await req.json()
          configRequests.push({ auth, body })
          if (auth === "Bearer wrong-key") {
            return Response.json({ error: { message: "bad key" } }, { status: 401 })
          }
          if (body.model === "bad-shape") return Response.json({ agent: body.agent, files: "nope" })
          if (body.model === "text-error") return new Response("boom", { status: 500 })
          return Response.json({
            agent: body.agent,
            model: body.model,
            files: [{ path: `.${body.agent}/config`, content: `key=${body.key}\n`, mode: "0644" }],
          })
        }
        return new Response("not found", { status: 404 })
      },
    })
    url = `http://127.0.0.1:${server.port}`
  }

  afterAll(() => {
    try {
      server?.stop(true)
    } catch {}
  })

  test("listModels normalizes fields, filters bad entries and reports failures without losing models", async () => {
    start()
    try {
      await withEnvAsync({ MAGPIE_SSH_AGENTS_GATEWAY: url }, async () => {
        const good = await listModels({ force: true })
        expect(good.error).toBe("")
        expect(good.models).toHaveLength(2)
        expect(good.models[0]).toEqual({
          id: "prov/m1",
          label: "M1",
          name: "Model 1",
          provider: "prov",
          context: 1000,
          maxOutput: 100,
          reasoning: true,
          reasoningLevels: ["low", "high"],
          nativeEndpoints: ["/v1/responses"],
          type: "model",
        })
        expect(good.models[1]).toMatchObject({
          id: "prov/m2",
          label: "prov/m2",
          name: "prov/m2",
          provider: "prov",
          context: 2000,
          maxOutput: 0,
          reasoning: false,
          reasoningLevels: ["low", "high"],
          nativeEndpoints: [],
          type: "model",
        })
        // a fresh cache is returned without another request
        const before = modelRequests
        const cached = await listModels({ maxAgeMs: 60000 })
        expect(modelRequests).toBe(before)
        expect(cached.models).toHaveLength(2)

        modelsFail = true
        const failed = await listModels({ force: true })
        expect(failed.error).toContain("读取本机 Magpie 模型列表失败")
        expect(failed.error).toContain("500")
        expect(failed.models).toHaveLength(2)

        modelsFail = false
        const recovered = await listModels({ force: true })
        expect(recovered.error).toBe("")
        expect(recovered.models).toHaveLength(2)
      })
    } finally {
      server?.stop(true)
      server = null
    }
  })

  test("requestAgentConfig sends the generated request and surfaces API errors", async () => {
    start()
    try {
      await withEnvAsync({ MAGPIE_SSH_AGENTS_GATEWAY: `${url}/` }, async () => {
        const ok = await requestAgentConfig({
          agent: "codex",
          gateway: url,
          key: "sk-key",
          model: "prov/m1",
          authKey: "auth-key",
        })
        expect(ok.files).toHaveLength(1)
        expect(configRequests[0]).toEqual({
          auth: "Bearer auth-key",
          body: { agent: "codex", gateway: url, key: "sk-key", model: "prov/m1" },
        })

        await requestAgentConfig({ agent: "claude", gateway: url, key: "sk-key", model: "prov/m1" })
        expect(configRequests[1].auth).toBe("Bearer sk-key")

        await expect(
          requestAgentConfig({ agent: "codex", gateway: url, key: "sk-key", model: "prov/m1", authKey: "wrong-key" })
        ).rejects.toThrow("bad key")
        await expect(
          requestAgentConfig({ agent: "codex", gateway: url, key: "sk-key", model: "bad-shape" })
        ).rejects.toThrow("返回格式不正确")
        await expect(
          requestAgentConfig({ agent: "codex", gateway: url, key: "sk-key", model: "text-error" })
        ).rejects.toThrow("boom")
      })
    } finally {
      server?.stop(true)
      server = null
    }
  })
})
