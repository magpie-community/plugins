import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createService, startService } from "../lib/service.mjs"

const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dir, "..", "package.json"), "utf8"))
const b64 = (s) => Buffer.from(String(s ?? ""), "utf8").toString("base64")

function wrapB64(text) {
  const b = Buffer.from(text, "utf8").toString("base64")
  const out = []
  for (let i = 0; i < b.length; i += 76) out.push(b.slice(i, i + 76))
  return out
}

function probeOutput() {
  const lines = [
    "PROTO 1",
    `KV user ${b64("alice")}`,
    `KV home ${b64("/home/alice")}`,
    `KV host ${b64("fake-box")}`,
    `KV os ${b64("Test OS")}`,
    `KV kernel ${b64("Linux 6")}`,
    `KV curl ${b64("1")}`,
  ]
  for (const bin of ["claude", "codex", "opencode", "grok", "dsh"]) {
    lines.push(`BIN ${bin} ${b64(bin === "codex" ? "/usr/local/bin/codex" : "")}`)
  }
  for (const rel of [
    ".claude",
    ".claude.json",
    ".claude/settings.json",
    ".codex",
    ".codex/config.toml",
    ".config/opencode",
    ".config/opencode/opencode.json",
    ".config/opencode/opencode.jsonc",
    ".grok",
    ".grok/config.toml",
    ".dsh",
    ".dsh/settings.yaml",
    ".dsh/profiles/web/cordis.patch.yml",
  ]) {
    lines.push(`EXISTS ${rel} ${rel === ".codex" || rel === ".codex/config.toml" ? 1 : 0}`)
  }
  lines.push("FILE .codex/config.toml 1", ...wrapB64('model = "old/codex-model"\nmodel_provider = "openai"\n'), "ENDFILE")
  lines.push("FILE .claude/settings.json 0", "ENDFILE")
  lines.push("GW_BEGIN", `GW ${b64("http://192.168.1.10:3425")} ${b64("200")}`, "GW_END")
  lines.push("END")
  return lines.join("\n") + "\n"
}

const MODELS = [
  {
    id: "prov/m1",
    label: "M1",
    name: "Model 1",
    provider: "prov",
    context: 1000,
    maxOutput: 100,
    reasoning: false,
    reasoningLevels: [],
    nativeEndpoints: [],
    type: "model",
  },
]

let tmp
let dataDir
let cfgDir
let xdgDir
let sshConfigFile
let service
let http
let baseUrl
let transportCalls = 0
let failTransport = false
let listModelsCalls = []
let agentConfigCalls = 0
const savedEnv = {}

const AUTH = () => ({ "x-magpie-ssh-token": service.token, "content-type": "application/json" })
async function api(pathname, body, headers = AUTH()) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
  const text = await res.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {}
  return { status: res.status, data, text, headers: res.headers }
}

beforeAll(() => {
  for (const k of ["XDG_CONFIG_HOME", "MAGPIE_SSH_AGENTS_SSH_CONFIG", "MAGPIE_SSH_AGENTS_DATA", "MAGPIE_SSH_AGENTS_GATEWAY", "MAGPIE_ADDR"]) {
    savedEnv[k] = process.env[k]
  }
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-agents-svc-"))
  dataDir = path.join(tmp, "data")
  cfgDir = path.join(tmp, "cfg")
  xdgDir = path.join(tmp, "xdg")
  sshConfigFile = path.join(tmp, "ssh_config")
  fs.mkdirSync(path.join(xdgDir, "magpie"), { recursive: true })
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(
    path.join(xdgDir, "magpie", "settings.json"),
    JSON.stringify({ lan: true, allowIPs: ["10.0.0.5"], lanKey: "lan-key" })
  )
  fs.writeFileSync(path.join(xdgDir, "magpie", "gateway.json"), JSON.stringify({ addr: "127.0.0.1:3456" }))
  fs.writeFileSync(sshConfigFile, "Host imported-box\n  HostName 10.0.0.5\n  User alice\n")
  process.env.XDG_CONFIG_HOME = xdgDir
  process.env.MAGPIE_SSH_AGENTS_SSH_CONFIG = sshConfigFile
  delete process.env.MAGPIE_SSH_AGENTS_DATA
  delete process.env.MAGPIE_SSH_AGENTS_GATEWAY
  delete process.env.MAGPIE_ADDR

  service = createService(
    { port: 0, gatewayKey: "sk-opt", gatewayUrl: "http://192.168.1.10:3425" },
    {
      dataDir,
      configDir: cfgDir,
      port: 0,
      transportFactory: () => ({
        async run(script) {
          transportCalls++
          if (failTransport) return { code: 255, stdout: "", stderr: "Permission denied (publickey).", timedOut: false }
          if (script.includes('echo "OK"')) return { code: 0, stdout: "OK\n", stderr: "", timedOut: false }
          return { code: 0, stdout: probeOutput(), stderr: "", timedOut: false }
        },
      }),
      listModels: async (opts = {}) => {
        listModelsCalls.push(opts)
        return { at: 123, models: MODELS, error: "" }
      },
      requestAgentConfig: async ({ agent, model, gateway, key }) => {
        agentConfigCalls++
        if (agent !== "codex") return { agent, model, files: [] }
        return {
          agent,
          model,
          files: [
            {
              path: ".codex/config.toml",
              content:
                `model_provider = "magpie"\nmodel_catalog_json = "magpie-models.json"\nmodel = "${model}"\n` +
                `openai_base_url = "${gateway}/backend-api/codex"\n[model_providers.magpie]\nname = "magpie"\n` +
                `base_url = "${gateway}/v1"\nwire_api = "responses"\nexperimental_bearer_token = "${key}"\n`,
              mode: "0644",
            },
            { path: ".codex/magpie-models.json", content: "{}", mode: "0644" },
          ],
        }
      },
    }
  )
  http = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: (req) => service.handle(req) })
  service.port = http.port
  baseUrl = `http://127.0.0.1:${http.port}`
})

afterAll(() => {
  try {
    http?.stop(true)
  } catch {}
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {}
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe("service HTTP surface", () => {
  test("health is public and bootstrap returns gateway, ssh hosts, models and exposed state", async () => {
    const health = await fetch(`${baseUrl}/api/health`)
    expect(health.status).toBe(200)
    const h = await health.json()
    expect(h).toMatchObject({ app: "magpie-ssh-agents", protocol: 1, version: pkg.version })
    expect(typeof h.pid).toBe("number")

    const bootRes = await api("/api/bootstrap")
    expect(bootRes.status).toBe(200)
    const boot = bootRes.data
    expect(boot.app).toBe("magpie-ssh-agents")
    expect(boot.version).toBe(pkg.version)
    expect(boot.gateway).toMatchObject({
      port: 3456,
      localBase: "http://127.0.0.1:3456",
      lan: true,
      allowIPs: ["10.0.0.5"],
      hasKey: true,
      keySource: "options",
      keyOverride: true,
      urlOverride: "http://192.168.1.10:3425",
    })
    expect(boot.gateway.candidateUrls[0]).toBe("http://192.168.1.10:3425")
    expect(boot.sshHosts).toEqual([
      { alias: "imported-box", hostname: "10.0.0.5", user: "alice", port: "", identityFile: "", proxyJump: "" },
    ])
    expect(boot.models).toEqual(MODELS)
    expect(boot.modelsError).toBe("")
    expect(boot.dataDir).toBe(dataDir)
    expect(boot.servers).toEqual([])
    expect(boot.exposed).toEqual([])
    expect(Array.isArray(boot.logs)).toBe(true)
  })

  test("host, origin, token and CORS checks guard the API", async () => {
    // invalid host is rejected before routing
    const badHost = await service.handle({
      url: `${baseUrl}/api/health`,
      method: "GET",
      headers: new Headers({ host: "evil.example" }),
    })
    expect(badHost.status).toBe(403)
    const localhostHost = await service.handle({
      url: `http://localhost:${service.port}/api/health`,
      method: "GET",
      headers: new Headers({ host: `localhost:${service.port}` }),
    })
    expect(localhostHost.status).toBe(200)

    const evilOrigin = await api("/api/bootstrap", undefined, { ...AUTH(), origin: "https://evil.example" })
    expect(evilOrigin.status).toBe(403)
    const nullOrigin = await api("/api/bootstrap", undefined, { origin: "null" })
    expect(nullOrigin.status).toBe(401)
    const localhostOrigin = await api("/api/bootstrap", undefined, { ...AUTH(), origin: `http://localhost:${service.port}` })
    expect(localhostOrigin.status).toBe(200)
    expect(localhostOrigin.headers.get("access-control-allow-origin")).toBe(`http://localhost:${service.port}`)

    const preflight = await fetch(`${baseUrl}/api/bootstrap`, {
      method: "OPTIONS",
      headers: { origin: `http://127.0.0.1:${service.port}`, "access-control-request-method": "POST" },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST")
    expect(preflight.headers.get("access-control-allow-headers")).toContain("X-Magpie-SSH-Token")

    expect((await fetch(`${baseUrl}/api/bootstrap`)).status).toBe(401)
    expect((await api("/api/bootstrap", undefined, { "x-magpie-ssh-token": "wrong" })).status).toBe(401)
    expect((await api("/api/bootstrap", undefined, { authorization: `Bearer ${service.token}` })).status).toBe(200)
  })

  test("serves the UI with nonce CSP, injected config and safe static assets", async () => {
    const page = await fetch(`${baseUrl}/?theme=dark&lang=zh-CN&uiOrigin=${encodeURIComponent("http://127.0.0.1:1111")}`)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain("window.__SSH_AGENTS__")
    expect(html).toContain(service.token)
    expect(html).toContain('"theme":"dark"')
    expect(html).toContain('"lang":"zh-CN"')
    expect(html).toContain(`"version":"${pkg.version}"`)
    expect(html).toContain('"uiOrigin":"http://127.0.0.1:1111"')
    const csp = page.headers.get("content-security-policy")
    expect(csp).toContain("nonce-")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("http://127.0.0.1:1111")
    expect(page.headers.get("x-content-type-options")).toBe("nosniff")

    expect((await fetch(`${baseUrl}/?uiOrigin=${encodeURIComponent("https://x.example/path")}`)).status).toBe(400)
    expect((await fetch(`${baseUrl}/?uiOrigin=${encodeURIComponent("javascript:alert(1)")}`)).status).toBe(400)
    expect((await fetch(`${baseUrl}/?uiOrigin=${encodeURIComponent("http://*.example")}`)).status).toBe(400)
    const langPage = await fetch(`${baseUrl}/?theme=purple&lang=${encodeURIComponent("</script><img>")}&uiOrigin=${encodeURIComponent("http://127.0.0.1:1111")}`)
    const langHtml = await langPage.text()
    expect(langHtml).not.toContain('"theme":"purple"')
    expect(langHtml).toContain('\\u003c/script>')

    const assets = [
      ["/app.js", "javascript"],
      ["/bridge.js", "javascript"],
      ["/style.css", "text/css"],
      ["/icon.svg", "image/svg+xml"],
      ["/icons/codex.svg", "image/svg+xml"],
    ]
    for (const [pathname, type] of assets) {
      const r = await fetch(`${baseUrl}${pathname}`)
      expect(r.status).toBe(200)
      expect(r.headers.get("content-type")).toContain(type)
      expect(r.headers.get("cache-control")).toBe("no-store")
    }
    expect((await fetch(`${baseUrl}/icons/unknown.svg`)).status).toBe(404)
    expect((await fetch(`${baseUrl}/missing.js`)).status).toBe(404)
    expect((await fetch(`${baseUrl}/../package.json`)).status).toBe(404)
  })

  test("API validation errors and unsupported routes return JSON errors", async () => {
    expect((await api("/api/servers", "{not json")).status).toBe(400)
    expect((await api("/api/servers", "[1,2]")).status).toBe(400)
    const huge = await api("/api/servers", JSON.stringify({ servers: [], pad: "x".repeat(300 * 1024) }))
    expect(huge.status).toBe(413)
    expect((await api("/api/nope")).status).toBe(404)
    expect((await api("/api/nope")).data.error).toBe("未找到接口")
    expect((await api("/api/probe", {})).status).toBe(400)
    expect((await api("/api/probe", { serverId: "missing" })).status).toBe(400)
    expect((await api("/api/connect", {})).status).toBe(400)
    expect((await api("/api/disconnect", { serverId: "x" })).status).toBe(400)
  })

  test("models, logs and overview endpoints", async () => {
    listModelsCalls = []
    const m1 = await api("/api/models")
    expect(m1.status).toBe(200)
    expect(m1.data).toEqual({ models: MODELS, error: "", at: 123 })
    expect(listModelsCalls.at(-1)).toEqual({ force: false })
    await api("/api/models?refresh=1")
    expect(listModelsCalls.at(-1)).toEqual({ force: true })

    const logs = await api("/api/logs")
    expect(logs.status).toBe(200)
    expect(Array.isArray(logs.data.logs)).toBe(true)
    const ov = await api("/api/overview")
    expect(ov.status).toBe(200)
    expect(ov.data).toMatchObject({ ok: true, servers: [], exposed: [] })
  })

  test("servers CRUD, probe, rescan, expose and failure states flow through the API", async () => {
    const bad = await api("/api/servers", { servers: [{ host: "-oProxyCommand=evil" }] })
    expect(bad.status).toBe(400)
    const added = await api("/api/servers", { servers: [{ name: "Fake box", host: "fake-box" }] })
    expect(added.status).toBe(200)
    expect(added.data.ok).toBe(true)
    const server = added.data.servers[0]
    expect(server.id).toMatch(/^[a-f0-9]{8}$/)
    expect(added.data.exposed).toEqual([])

    // editing preserves the id
    const renamed = await api("/api/servers", { servers: [{ ...server, name: "Fake box 2" }] })
    expect(renamed.data.servers[0].id).toBe(server.id)
    expect(renamed.data.servers[0].name).toBe("Fake box 2")
    expect(renamed.data.servers[0].createdAt).toBe(server.createdAt)

    // connect guards
    expect((await api("/api/connect", { serverId: server.id, agent: "codex", model: "prov/missing" })).status).toBe(400)
    expect(await agentConfigCalls).toBe(0)

    // successful probe discovers codex and exposes it
    transportCalls = 0
    const probed = await api("/api/probe", { serverId: server.id })
    expect(probed.status).toBe(200)
    expect(probed.data.ok).toBe(true)
    expect(transportCalls).toBe(1)
    const codex = probed.data.probe.agents.find((a) => a.id === "codex")
    expect(codex).toMatchObject({ detected: true, bin: "/usr/local/bin/codex", linked: false })
    expect(codex.connection).toMatchObject({ model: "old/codex-model", provider: "openai" })
    expect(probed.data.exposed.map((e) => e.id)).toEqual(["codex-ssh"])
    const agentDir = path.join(dataDir, "agents", "codex-ssh")
    expect(fs.existsSync(path.join(agentDir, "agent.js"))).toBe(true)
    expect(fs.existsSync(path.join(agentDir, "package.json"))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(agentDir, "mirror.json"), "utf8")).model).toBe("old/codex-model")
    const pluginsDoc = JSON.parse(fs.readFileSync(path.join(cfgDir, "plugins.json"), "utf8"))
    expect(pluginsDoc.plugins.some((p) => p.spec === agentDir)).toBe(true)

    const exposed = await api("/api/exposed")
    expect(exposed.data.exposed[0]).toMatchObject({
      id: "codex-ssh",
      kind: "codex",
      displayName: "Codex · SSH Fake box 2",
      serverId: server.id,
      error: "",
    })

    // failing probe records the failure but leaves the exposed entry in place
    failTransport = true
    const failed = await api("/api/probe", { serverId: server.id })
    expect(failed.status).toBe(200)
    expect(failed.data.ok).toBe(false)
    expect(failed.data.error).toContain("SSH 认证失败")
    const ovFailed = await api("/api/overview")
    expect(ovFailed.data.servers[0].probe.ok).toBe(false)
    expect(ovFailed.data.exposed).toHaveLength(1)
    failTransport = false

    // rescan probes again and returns servers + exposed
    transportCalls = 0
    const rescan = await api("/api/rescan", {})
    expect(rescan.status).toBe(200)
    expect(rescan.data.ok).toBe(true)
    expect(transportCalls).toBe(1)
    expect(rescan.data.servers[0].probe.ok).toBe(true)
    expect(rescan.data.exposed.map((e) => e.id)).toEqual(["codex-ssh"])

    // a connected mirror pointing at a missing model records the error; a valid one syncs and clears it
    const mirrorFile = path.join(agentDir, "mirror.json")
    fs.writeFileSync(mirrorFile, JSON.stringify({ selectedModel: "prov/missing", gatewayKey: "k", model: "prov/missing" }))
    await service.exposeTick({ force: true })
    let codexExposed = (await api("/api/exposed")).data.exposed.find((e) => e.id === "codex-ssh")
    expect(codexExposed.error).toContain("不在本机 Magpie 模型列表里")
    expect(codexExposed.current).toBeNull()
    fs.writeFileSync(mirrorFile, JSON.stringify({ selectedModel: "prov/m1", gatewayKey: "k", model: "prov/m1" }))
    await service.exposeTick({ force: true })
    codexExposed = (await api("/api/exposed")).data.exposed.find((e) => e.id === "codex-ssh")
    expect(codexExposed.error).toBe("")
    expect(codexExposed.current).toMatchObject({ serverId: server.id, connected: true, model: "prov/m1" })
    expect(agentConfigCalls).toBe(1)
    // disconnecting restores the disconnected state (the stub remote has no manifest to restore)
    fs.writeFileSync(mirrorFile, JSON.stringify({ model: "old/codex-model" }))
    await service.exposeTick({ force: true })
    codexExposed = (await api("/api/exposed")).data.exposed.find((e) => e.id === "codex-ssh")
    expect(codexExposed.current).toMatchObject({ serverId: server.id, connected: false, model: "" })
    expect(codexExposed.error).toBe("")

    // disconnect without a plugin-managed backup reports a clean error
    const off = await api("/api/disconnect", { serverId: server.id, agent: "codex" })
    expect(off.status).toBe(400)
    expect(off.data.error).toContain("Codex")

    // deleting the server cleans up exposed packages and plugins.json
    const cleared = await api("/api/servers", { servers: [] })
    expect(cleared.status).toBe(200)
    expect(cleared.data.exposed).toEqual([])
    expect(fs.existsSync(agentDir)).toBe(false)
    expect(JSON.parse(fs.readFileSync(path.join(cfgDir, "plugins.json"), "utf8")).plugins).toEqual([])
  })

  test("token persists across service instances and legacy files are cleaned up", () => {
    const tokenDir = path.join(tmp, "persist")
    fs.mkdirSync(path.join(tokenDir, "agents"), { recursive: true })
    for (const rel of ["agents/codex-ssh.json", "bridge.json", "bridge-state.json"]) {
      fs.writeFileSync(path.join(tokenDir, rel), "{}")
    }
    const mk = () =>
      createService(
        { port: 0 },
        {
          dataDir: tokenDir,
          configDir: cfgDir,
          port: 0,
          transportFactory: () => ({ run: async () => ({ code: 0, stdout: "END\n", stderr: "" }) }),
          listModels: async () => ({ models: [], error: "", at: 0 }),
          requestAgentConfig: async () => ({ files: [] }),
        }
      )
    const a = mk()
    expect(a.token).toMatch(/^[a-f0-9]{48}$/)
    for (const rel of ["agents/codex-ssh.json", "bridge.json", "bridge-state.json"]) {
      expect(fs.existsSync(path.join(tokenDir, rel))).toBe(false)
    }
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(tokenDir, "token")).mode & 0o777).toBe(0o600)
    }
    const b = mk()
    expect(b.token).toBe(a.token)
    expect(fs.readFileSync(path.join(tokenDir, "token"), "utf8").trim()).toBe(a.token)
  })
})

describe("startService lifecycle", () => {
  test("starts on port 0, attaches to an existing healthy instance, validates ports and closes", async () => {
    const startTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-agents-start-"))
    const prevData = process.env.MAGPIE_SSH_AGENTS_DATA
    const prevXdg = process.env.XDG_CONFIG_HOME
    process.env.MAGPIE_SSH_AGENTS_DATA = path.join(startTmp, "data")
    process.env.XDG_CONFIG_HOME = startTmp
    let first
    try {
      await expect(startService({ port: 70000 })).rejects.toThrow("Invalid port")
      await expect(startService({ port: "abc" })).rejects.toThrow("Invalid port")

      first = await startService({ port: 0 })
      expect(first.port).toBeGreaterThan(0)
      expect(typeof first.close).toBe("function")
      const health = await fetch(`http://127.0.0.1:${first.port}/api/health`)
      expect(health.status).toBe(200)
      expect((await health.json()).app).toBe("magpie-ssh-agents")

      const attached = await startService({ port: first.port })
      expect(attached.attached).toBe(true)
      expect(attached.port).toBe(first.port)
      attached.close()

      const firstPort = first.port
      first.close()
      first = null
      await expect(fetch(`http://127.0.0.1:${firstPort}/api/health`)).rejects.toThrow()
    } finally {
      try {
        first?.close()
      } catch {}
      if (prevData === undefined) delete process.env.MAGPIE_SSH_AGENTS_DATA
      else process.env.MAGPIE_SSH_AGENTS_DATA = prevData
      if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = prevXdg
      fs.rmSync(startTmp, { recursive: true, force: true })
    }
  }, 30000)
})
