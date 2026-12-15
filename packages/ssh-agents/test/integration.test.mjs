import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createService } from "../lib/service.mjs"
import { localTransport } from "../lib/remote.mjs"
import { getTopLevelValue, tableEntries } from "../lib/toml.mjs"

const MODELS = [
  {
    id: "prov/model-one",
    label: "Model One · Prov",
    name: "Model One",
    provider: "prov",
    context: 1000000,
    maxOutput: 100000,
    reasoning: true,
    reasoningLevels: ["low", "high"],
    type: "model",
  },
  {
    id: "prov/model-two",
    label: "Model Two · Prov",
    name: "Model Two",
    provider: "prov",
    context: 200000,
    maxOutput: 64000,
    reasoning: true,
    reasoningLevels: ["low", "high", "max"],
    type: "model",
  },
]

function genFiles(agent, gateway, key, model) {
  if (agent === "claude") {
    return [
      { path: ".claude.json", content: JSON.stringify({ hasCompletedOnboarding: true }) + "\n", mode: "0666" },
      {
        path: ".claude/settings.json",
        content:
          JSON.stringify({
            modelPicker: { options: [{ model: `${model}[1m]`, label: "M1" }] },
            model: `${model}[1m]`,
            env: {
              CLAUDE_CODE_MODEL_CAPABILITIES: "x",
              ANTHROPIC_DEFAULT_HAIKU_MODEL: `${model}[1m]`,
              ANTHROPIC_AUTH_TOKEN: key,
              ANTHROPIC_BASE_URL: gateway,
            },
          }) + "\n",
        mode: "0666",
      },
    ]
  }
  if (agent === "codex") {
    return [
      {
        path: ".codex/config.toml",
        content: `# generated
model_provider = "magpie"
model_catalog_json = "magpie-models.json"
model = "${model}"
openai_base_url = "${gateway}/backend-api/codex"
[model_providers.magpie]
name = "magpie"
base_url = "${gateway}/v1"
wire_api = "responses"
experimental_bearer_token = "${key}"
http_headers = { "x-openai-actor-authorization" = "magpie" }

[desktop]
enabled-reasoning-efforts = ["low", "medium", "high", "max"]
`,
        mode: "0666",
      },
      { path: ".codex/magpie-models.json", content: JSON.stringify({ models: [{ slug: model, gateway }] }) + "\n", mode: "0666" },
    ]
  }
  if (agent === "opencode") {
    return [
      {
        path: ".config/opencode/opencode.json",
        content:
          JSON.stringify({
            model: `magpie/${model}`,
            provider: {
              magpie: {
                models: { [model]: { name: model } },
                name: "magpie",
                npm: "@ai-sdk/openai-compatible",
                options: { apiKey: key, baseURL: `${gateway}/v1`, setCacheKey: true },
              },
            },
          }) + "\n",
        mode: "0666",
      },
    ]
  }
  if (agent === "dsh") {
    return [
      { path: ".dsh/.credentials.yaml", content: `version: 1\nrefs:\n  MAGPIE_GATEWAY_KEY: ${key}\n`, mode: "0666" },
      { path: ".dsh/.env", content: `MAGPIE_GATEWAY_KEY=${key}\n`, mode: "0666" },
      {
        path: ".dsh/profiles/web/cordis.patch.yml",
        content: `- id: llm-pi-ai\n  name: "@deepseek-ai/dsh-llm-pi-ai"\n  config:\n    providers:\n      magpie:\n        displayName: Magpie\n        apiKeyEnv: MAGPIE_GATEWAY_KEY\n        api: openai-completions\n        baseURL: ${gateway}/v1\n`,
        mode: "0666",
      },
      {
        path: ".dsh/settings.yaml",
        content: `llm-pi-ai:\n  providers:\n    magpie:\n      displayName: Magpie\n      apiKeyEnv: MAGPIE_GATEWAY_KEY\n      api: openai-completions\n      baseURL: ${gateway}/v1\n`,
        mode: "0666",
      },
    ]
  }
  return []
}

let tmp
let homeDir
let dataDir
let cfgDir
let service
let http
let baseUrl
let mockGateway
let mockUrl
const calls = []
let serverId

const AUTH = () => ({ "x-magpie-ssh-token": service.token, "content-type": "application/json" })
async function api(pathname, body) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: AUTH(),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {}
  return { status: res.status, data, text }
}

function writeHome(rel, content) {
  const p = path.join(homeDir, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content, "utf8")
  return p
}
function readHome(rel) {
  return fs.readFileSync(path.join(homeDir, rel), "utf8")
}
function existsHome(rel) {
  return fs.existsSync(path.join(homeDir, rel))
}

const ORIGINAL_CODEX = `model = "old/codex-model"
model_provider = "openai"
model_reasoning_effort = "medium"

[projects."/home/alice/code"]
trust_level = "trusted"

[mcp_servers.magpie]
url = "http://old/mcp"

[model_providers.magpie]
name = "old"
base_url = "http://old/v1"

[desktop]
enabled-reasoning-efforts = [
  "low",
]
`
const ORIGINAL_CLAUDE_SETTINGS = JSON.stringify(
  { permissions: { allow: ["Bash(git:*)"] }, env: { FOO: "1", ANTHROPIC_BASE_URL: "http://other" } },
  null,
  2
)
const ORIGINAL_CLAUDE_JSON = JSON.stringify({ theme: "dark" }, null, 2)
const ORIGINAL_OPENCODE_JSONC = `{
  // keep this comment on disk
  "$schema": "https://opencode.ai/config.json",
  "model": "acme/other-model",
  "provider": {
    "acme": { "npm": "@ai-sdk/openai-compatible", "options": { "apiKey": "keep", "baseURL": "https://api.example/v1" } }
  },
}
`
const ORIGINAL_GROK = `[models]
default = "grok-4"
default_reasoning_effort = "low"

[model."grok-4"]
model = "grok-4"
base_url = "https://api.x.ai/v1"
`

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-agents-it-"))
  homeDir = path.join(tmp, "home")
  dataDir = path.join(tmp, "data")
  cfgDir = path.join(tmp, "cfg")
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(
    path.join(cfgDir, "plugins.json"),
    JSON.stringify({ plugins: [{ spec: "keep-me" }, { spec: path.join(dataDir, "agents", "stale") }] }, null, 2)
  )

  writeHome(".codex/config.toml", ORIGINAL_CODEX)
  writeHome(".claude/settings.json", ORIGINAL_CLAUDE_SETTINGS)
  writeHome(".claude.json", ORIGINAL_CLAUDE_JSON)
  writeHome(".config/opencode/opencode.jsonc", ORIGINAL_OPENCODE_JSONC)
  writeHome(".grok/config.toml", ORIGINAL_GROK)


  mockGateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const u = new URL(req.url)
      if (req.method === "GET" && u.pathname === "/v1/models") {
        return Response.json({
          data: MODELS.map((m) => ({
            id: m.id,
            display_name: m.name,
            magpie_label: m.label,
            owned_by: m.provider,
            context_window: m.context,
            max_output_tokens: m.maxOutput,
            reasoning: m.reasoning,
            reasoning_levels: m.reasoningLevels,
            type: m.type,
          })),
        })
      }
      if (req.method === "POST" && u.pathname === "/v1/magpie/agent-config") {
        if (req.headers.get("authorization") !== "Bearer sk-test") {
          return Response.json({ error: { message: "bad key" } }, { status: 401 })
        }
        const body = await req.json()
        calls.push(body)
        return Response.json({ agent: body.agent, model: body.model, files: genFiles(body.agent, body.gateway, body.key, body.model) })
      }
      return new Response("not found", { status: 404 })
    },
  })
  mockUrl = `http://127.0.0.1:${mockGateway.port}`

  service = createService(
    { port: 0, gatewayKey: "sk-test", gatewayUrl: mockUrl },
    {
      dataDir,
      configDir: cfgDir,
      port: 0,
      transportFactory: () => localTransport(homeDir),
      candidateUrls: () => [mockUrl],
      requestAgentConfig: async ({ agent, gateway, key, model }) => {
        calls.push({ agent, gateway, key, model })
        return { agent, model, files: genFiles(agent, gateway, key, model) }
      },
      listModels: async () => ({ at: Date.now(), models: MODELS, error: "" }),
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
    mockGateway?.stop(true)
  } catch {}
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {}
})

describe("service and SSH agent management", () => {
  test("health, auth, origin and static page", async () => {
    const health = await fetch(`${baseUrl}/api/health`)
    expect(health.status).toBe(200)
    expect((await health.json()).app).toBe("magpie-ssh-agents")

    const noAuth = await fetch(`${baseUrl}/api/bootstrap`)
    expect(noAuth.status).toBe(401)

    const evil = await fetch(`${baseUrl}/api/bootstrap`, { headers: { ...AUTH(), origin: "https://evil.example" } })
    expect(evil.status).toBe(403)

    const page = await fetch(`${baseUrl}/?theme=dark&lang=zh-CN&uiOrigin=${encodeURIComponent(baseUrl)}`)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain("window.__SSH_AGENTS__")
    expect(html).toContain(service.token)
    expect(page.headers.get("content-security-policy")).toContain("nonce-")

    const badOrigin = await fetch(`${baseUrl}/?uiOrigin=${encodeURIComponent("https://x.example/path")}`)
    expect(badOrigin.status).toBe(400)

    const js = await fetch(`${baseUrl}/app.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get("content-type")).toContain("javascript")
    expect((await fetch(`${baseUrl}/../package.json`)).status).toBe(404)
  }, 120000)

  test("servers API validates input and saves", async () => {
    const bad = await api("/api/servers", { servers: [{ host: "-oProxyCommand=x" }] })
    expect(bad.status).toBe(400)
    const ok = await api("/api/servers", { servers: [{ id: "", name: "Test box", host: "test-box", user: "", port: "", identityFile: "", gatewayUrl: "" }] })
    expect(ok.status).toBe(200)
    expect(ok.data.servers).toHaveLength(1)
    serverId = ok.data.servers[0].id
    expect(serverId).toMatch(/^[a-f0-9]{8}$/)
    const boot = await api("/api/bootstrap")
    expect(boot.data.servers[0].name).toBe("Test box")
    expect(boot.data.gateway.hasKey).toBe(true)
    expect(boot.data.models).toHaveLength(2)
  }, 120000)

  test("probe detects agents and reads their configs", async () => {
    const res = await api("/api/probe", { serverId })
    expect(res.status).toBe(200)
    expect(res.data.ok).toBe(true)
    const p = res.data.probe
    expect(p.remote.home.toLowerCase()).toContain("ssh-agents-it-")
    expect(p.exists[".codex"]).toBe(true)
    expect(p.gateway.preferred).toBe(mockUrl)
    const byId = Object.fromEntries(p.agents.map((a) => [a.id, a]))
    expect(byId.claude.detected).toBe(true)
    expect(byId.codex.detected).toBe(true)
    expect(byId.opencode.detected).toBe(true)
    expect(byId.grok.detected).toBe(true)
    expect(byId.dsh.detected).toBe(false)
    expect(byId.codex.connection).toMatchObject({ model: "old/codex-model", effort: "medium", baseUrl: "http://old/v1" })
    expect(byId.codex.linked).toBe(false)
    expect(byId.codex.managedByPlugin).toBe(false)
    expect(byId.claude.connection.baseUrl).toBe("http://other")
    expect(byId.opencode.connection.baseUrl).toBe("https://api.example/v1")
  }, 120000)

  test("codex connect merges config, backs up, updates, restores", async () => {
    calls.length = 0
    const res = await api("/api/connect", { serverId, agent: "codex", model: "prov/model-one", effort: "high" })
    expect(res.status).toBe(200)
    expect(res.data.ok).toBe(true)
    expect(res.data.gatewayUrl).toBe(mockUrl)
    expect(calls[0]).toMatchObject({ agent: "codex", gateway: mockUrl, key: "sk-test", model: "prov/model-one" })

    const text = readHome(".codex/config.toml")
    expect(getTopLevelValue(text, "model")).toBe("prov/model-one")
    expect(getTopLevelValue(text, "model_provider")).toBe("magpie")
    expect(getTopLevelValue(text, "model_reasoning_effort")).toBe("high")
    expect(getTopLevelValue(text, "model_catalog_json")).toBe("magpie-models.json")
    expect(getTopLevelValue(text, "openai_base_url")).toBe(`${mockUrl}/backend-api/codex`)
    const prov = tableEntries(text, "model_providers.magpie")
    expect(prov.base_url).toBe(`${mockUrl}/v1`)
    expect(prov.experimental_bearer_token).toBe("sk-test")
    expect(text).toContain('[projects."/home/alice/code"]\ntrust_level = "trusted"')
    expect(text).toContain('[mcp_servers.magpie]\nurl = "http://old/mcp"')
    expect(readHome(".codex/magpie-models.json")).toContain("prov/model-one")

    // backup holds the original bytes
    const manifest = JSON.parse(readHome(".magpie-ssh-agents/state.json"))
    const entry = manifest.agents.codex
    expect(entry.model).toBe("prov/model-one")
    expect(entry.effort).toBe("high")
    expect(entry.gateway).toBe(mockUrl)
    const cfgRecord = entry.files.find((f) => f.path === ".codex/config.toml")
    expect(cfgRecord.existed).toBe(true)
    expect(readHome(cfgRecord.backup)).toBe(ORIGINAL_CODEX)

    const codex = res.data.probe.agents.find((a) => a.id === "codex")
    expect(codex.linked).toBe(true)
    expect(codex.managedByPlugin).toBe(true)
    expect(codex.connection).toMatchObject({ model: "prov/model-one", effort: "high", baseUrl: `${mockUrl}/v1` })

    // changing the model reuses the same backup
    const again = await api("/api/connect", { serverId, agent: "codex", model: "prov/model-two", effort: "max" })
    expect(again.status).toBe(200)
    expect(getTopLevelValue(readHome(".codex/config.toml"), "model")).toBe("prov/model-two")
    expect(getTopLevelValue(readHome(".codex/config.toml"), "model_reasoning_effort")).toBe("max")
    const manifest2 = JSON.parse(readHome(".magpie-ssh-agents/state.json"))
    expect(manifest2.agents.codex.backupDir).toBe(entry.backupDir)
    expect(readHome(cfgRecord.backup)).toBe(ORIGINAL_CODEX)
    const dirs = fs.readdirSync(path.join(homeDir, ".magpie-ssh-agents", "backups"))
    expect(dirs).toHaveLength(1)

    const off = await api("/api/disconnect", { serverId, agent: "codex" })
    expect(off.status).toBe(200)
    expect(off.data.ok).toBe(true)
    expect(readHome(".codex/config.toml")).toBe(ORIGINAL_CODEX)
    expect(existsHome(".codex/magpie-models.json")).toBe(false)
    expect(fs.existsSync(path.join(homeDir, ".magpie-ssh-agents", "backups"))).toBe(true)
    expect(fs.readdirSync(path.join(homeDir, ".magpie-ssh-agents", "backups"))).toHaveLength(0)
    const manifest3 = JSON.parse(readHome(".magpie-ssh-agents/state.json"))
    expect(manifest3.agents.codex).toBeUndefined()
    const codexAfter = off.data.probe.agents.find((a) => a.id === "codex")
    expect(codexAfter.managedByPlugin).toBe(false)
    expect(codexAfter.connection.model).toBe("old/codex-model")
  }, 120000)

  test("claude connect merges env and onboarding, then restores", async () => {
    const res = await api("/api/connect", { serverId, agent: "claude", model: "prov/model-one" })
    expect(res.status).toBe(200)
    const settings = JSON.parse(readHome(".claude/settings.json"))
    expect(settings.permissions).toEqual({ allow: ["Bash(git:*)"] })
    expect(settings.env.FOO).toBe("1")
    expect(settings.env.ANTHROPIC_BASE_URL).toBe(mockUrl)
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe("sk-test")
    expect(settings.model).toBe("prov/model-one[1m]")
    const onboarding = JSON.parse(readHome(".claude.json"))
    expect(onboarding).toEqual({ theme: "dark", hasCompletedOnboarding: true })
    const claude = res.data.probe.agents.find((a) => a.id === "claude")
    expect(claude.linked).toBe(true)
    expect(claude.managedByPlugin).toBe(true)
    expect(claude.connection.model).toBe("prov/model-one")

    const off = await api("/api/disconnect", { serverId, agent: "claude" })
    expect(off.status).toBe(200)
    expect(readHome(".claude/settings.json")).toBe(ORIGINAL_CLAUDE_SETTINGS)
    expect(readHome(".claude.json")).toBe(ORIGINAL_CLAUDE_JSON)
  }, 120000)

  test("opencode connect keeps other providers and restores the jsonc verbatim", async () => {
    const res = await api("/api/connect", { serverId, agent: "opencode", model: "prov/model-one" })
    expect(res.status).toBe(200)
    const doc = JSON.parse(readHome(".config/opencode/opencode.jsonc"))
    expect(doc.model).toBe("magpie/prov/model-one")
    expect(doc.provider.magpie.options.baseURL).toBe(`${mockUrl}/v1`)
    expect(doc.provider.magpie.options.apiKey).toBe("sk-test")
    expect(doc.provider.acme.options.apiKey).toBe("keep")
    expect(existsHome(".config/opencode/opencode.json")).toBe(false)
    const oc = res.data.probe.agents.find((a) => a.id === "opencode")
    expect(oc.linked).toBe(true)
    expect(oc.connection.model).toBe("prov/model-one")
    expect(oc.managedByPlugin).toBe(true)

    const off = await api("/api/disconnect", { serverId, agent: "opencode" })
    expect(off.status).toBe(200)
    expect(readHome(".config/opencode/opencode.jsonc")).toBe(ORIGINAL_OPENCODE_JSONC)
  }, 120000)

  test("grok connect writes models default and model block, then restores", async () => {
    const res = await api("/api/connect", { serverId, agent: "grok", model: "prov/model-one", effort: "high" })
    expect(res.status).toBe(200)
    const text = readHome(".grok/config.toml")
    expect(tableEntries(text, "models").default).toBe("magpie/prov/model-one")
    expect(tableEntries(text, "models").default_reasoning_effort).toBe("high")
    const block = tableEntries(text, 'model."magpie/prov/model-one"')
    expect(block).toMatchObject({
      model: "prov/model-one",
      name: "Model One · Prov",
      base_url: `${mockUrl}/v1`,
      api_key: "sk-test",
      api_backend: "chat_completions",
      context_window: "1000000",
      reasoning_efforts: '["low", "high"]',
    })
    expect(text).toContain('[model."grok-4"]')
    const g = res.data.probe.agents.find((a) => a.id === "grok")
    expect(g.linked).toBe(true)
    expect(g.connection).toMatchObject({ model: "prov/model-one", effort: "high", baseUrl: `${mockUrl}/v1` })

    const off = await api("/api/disconnect", { serverId, agent: "grok" })
    expect(off.status).toBe(200)
    expect(readHome(".grok/config.toml")).toBe(ORIGINAL_GROK)
  }, 120000)

  test("dsh writes fresh config and refuses to merge an existing ~/.dsh", async () => {
    const res = await api("/api/connect", { serverId, agent: "dsh", model: "prov/model-one" })
    expect(res.status).toBe(200)
    expect(existsHome(".dsh/settings.yaml")).toBe(true)
    expect(readHome(".dsh/.env")).toContain("sk-test")
    expect(readHome(".dsh/profiles/web/cordis.patch.yml")).toContain(`${mockUrl}/v1`)
    const dsh = res.data.probe.agents.find((a) => a.id === "dsh")
    expect(dsh.detected).toBe(true)
    expect(dsh.linked).toBe(true)
    expect(dsh.managedByPlugin).toBe(true)

    const off = await api("/api/disconnect", { serverId, agent: "dsh" })
    expect(off.status).toBe(200)
    expect(existsHome(".dsh/settings.yaml")).toBe(false)
    expect(existsHome(".dsh/.env")).toBe(false)

    writeHome(".dsh/settings.yaml", "llm-pi-ai:\n  mine: true\n")
    const probe = await api("/api/probe", { serverId })
    expect(probe.data.probe.agents.find((a) => a.id === "dsh").detected).toBe(true)
    const blocked = await api("/api/connect", { serverId, agent: "dsh", model: "prov/model-one" })
    expect(blocked.status).toBe(400)
    expect(blocked.data.error).toContain("DSH")
    expect(readHome(".dsh/settings.yaml")).toBe("llm-pi-ai:\n  mine: true\n")
  }, 120000)

  test("disconnect without a backup reports an error", async () => {
    const res = await api("/api/disconnect", { serverId, agent: "claude" })
    expect(res.status).toBe(400)
    expect(res.data.error).toContain("Claude")
  }, 120000)

  test("expose: discovered agents become Magpie agents automatically; mirror changes sync to the server", async () => {
    const ex0 = await api("/api/exposed")
    expect(ex0.status).toBe(200)
    const kinds = ex0.data.exposed.map((e) => e.kind).sort()
    expect(kinds).toEqual(["claude", "codex", "dsh", "grok", "opencode"])
    const codex = ex0.data.exposed.find((e) => e.kind === "codex")
    expect(codex.id).toBe("codex-ssh")
    expect(codex.displayName).toBe("Codex · SSH Test box")
    expect(codex.serverId).toBe(serverId)
    expect(codex.icon).toBe("codex")
    expect(codex.current).toBeNull()
    expect(codex.error).toBe("")

    // generated package, mirror seeded from the remote config, registered in plugins.json
    const dir = path.join(dataDir, "agents", "codex-ssh")
    expect(fs.existsSync(path.join(dir, "agent.js"))).toBe(true)
    expect(fs.existsSync(path.join(dir, "package.json"))).toBe(true)
    const agentJs = fs.readFileSync(path.join(dir, "agent.js"), "utf8")
    expect(agentJs).toContain('id: "codex-ssh"')
    expect(agentJs).toContain('name: "Codex · SSH Test box"')
    expect(agentJs).toContain('icon: "data:image/svg+xml;base64,')
    expect(agentJs).toContain("mirror.json")
    expect(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).magpie.agent).toBe("./agent.js")
    const mirror = path.join(dir, "mirror.json")
    expect(JSON.parse(fs.readFileSync(mirror, "utf8")).model).toBe("old/codex-model")
    const pluginsDoc = JSON.parse(fs.readFileSync(path.join(cfgDir, "plugins.json"), "utf8"))
    expect(pluginsDoc.plugins.some((p) => p.spec === "keep-me")).toBe(true)
    expect(pluginsDoc.plugins.filter((p) => String(p.spec).startsWith(path.join(dataDir, "agents")))).toHaveLength(5)
    // discovery alone changes nothing on the server
    expect(readHome(".codex/config.toml")).toBe(ORIGINAL_CODEX)

    // Magpie connects codex-ssh to a model: connect() keys + model written into the mirror
    fs.writeFileSync(
      mirror,
      JSON.stringify(
        {
          selectedModel: "prov/model-one",
          gatewayUrl: "http://127.0.0.1:3425",
          gatewayV1: "http://127.0.0.1:3425/v1",
          gatewayKey: "magpie-codex-ssh",
          model: "prov/model-one",
        },
        null,
        2
      )
    )
    await service.exposeTick({ force: true })
    let ex = (await api("/api/exposed")).data.exposed.find((e) => e.kind === "codex")
    expect(ex.current).toMatchObject({ serverId, connected: true, model: "prov/model-one" })
    expect(ex.error).toBe("")
    let text = readHome(".codex/config.toml")
    expect(getTopLevelValue(text, "model")).toBe("prov/model-one")
    expect(getTopLevelValue(text, "model_provider")).toBe("magpie")
    expect(tableEntries(text, "model_providers.magpie").base_url).toBe(`${mockUrl}/v1`)
    expect(tableEntries(text, "model_providers.magpie").experimental_bearer_token).toBe("sk-test")
    expect(text).toContain('[projects."/home/alice/code"]')
    expect(readHome(".magpie-ssh-agents/state.json")).toContain("prov/model-one")

    // switching the model in Magpie rewrites the mirror; the tick updates the remote
    fs.writeFileSync(mirror, JSON.stringify({ selectedModel: "prov/model-two", gatewayKey: "magpie-codex-ssh", model: "prov/model-two" }))
    await service.exposeTick({ force: true })
    expect(getTopLevelValue(readHome(".codex/config.toml"), "model")).toBe("prov/model-two")

    // disconnecting in Magpie restores the mirror (no gatewayKey); the remote config is restored
    fs.writeFileSync(mirror, JSON.stringify({ model: "old/codex-model" }, null, 2))
    await service.exposeTick({ force: true })
    ex = (await api("/api/exposed")).data.exposed.find((e) => e.kind === "codex")
    expect(ex.current).toMatchObject({ serverId, connected: false })
    expect(readHome(".codex/config.toml")).toBe(ORIGINAL_CODEX)
    expect(existsHome(".codex/magpie-models.json")).toBe(false)

    // removing the server removes exposures, generated packages and plugin entries
    const cleared = await api("/api/servers", { servers: [] })
    expect(cleared.status).toBe(200)
    expect(cleared.data.exposed).toEqual([])
    expect(fs.existsSync(dir)).toBe(false)
    const after = JSON.parse(fs.readFileSync(path.join(cfgDir, "plugins.json"), "utf8"))
    expect(after.plugins.map((p) => p.spec)).toEqual(["keep-me"])
  }, 120000)
})
