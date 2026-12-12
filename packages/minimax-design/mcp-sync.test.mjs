import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createMcpBridge } from "./mcp-sync.mjs"

test("V3 registration survives empty native registry, isolates secrets, updates and withdraws", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "design-mcp-"))
  try {
    const file = path.join(root, "opencode.json")
    const remote = { type: "remote", url: "http://127.0.0.1:3425/mcp" }
    const write = (mcp) => {
      fs.writeFileSync(file, JSON.stringify({ mcp }))
      fs.writeFileSync(path.join(root, "library-mcp.json"), JSON.stringify({ mcp }))
    }
    write({ router: remote, docs: { type: "local", command: ["node", "mcp.js"] } })
    let servers = {}
    fs.copyFileSync(file, path.join(root, "library-mcp.json"))
    const calls = []
    const bridge = createMcpBridge({ file, directory: root, serverUrl: new URL("http://127.0.0.1:4321/"),
      env: { GATEWAY_URL: "http://127.0.0.1:8002", HILO_WORKSPACE_CLAIM: "claim", HILO_WORKSPACE_INSTANCE_ID: "instance",
        HILO_WORKSPACE_GENERATION: "1", HILO_USER_TOKEN: "private", PATH: "/bin" },
      request: async (url, options) => {
        assert.equal(options.headers["x-hilo-workspace"], "claim")
        if (url.pathname.endsWith("proxy-status")) return Response.json({ servers })
        const body = JSON.parse(options.body)
        calls.push(body)
        assert.equal(body.expectedRuntimeUrl, "http://127.0.0.1:4321")
        const status = body.config.enabled === false ? "disabled" : "connected"
        servers[body.name] = { status }
        return Response.json({ status })
      },
    })
    const config = { mcp: { router: remote, design: { type: "local", enabled: true } } }
    bridge.config(config)
    assert.equal(config.mcp.router.enabled, false)
    assert.equal(config.mcp.design.enabled, true)
    await bridge.sync()
    assert.equal(calls.length, 2)
    assert.equal(calls.find((entry) => entry.name === "docs").config.environment.HILO_USER_TOKEN, "")
    assert.equal(calls.find((entry) => entry.name === "docs").config.environment.OPENCODE_CONFIG_CONTENT, "")
    await bridge.sync()
    assert.equal(calls.length, 2)
    servers = {}
    await bridge.sync()
    assert.equal(calls.length, 4)
    write({ router: { ...remote, enabled: false } })
    await bridge.sync()
    assert.equal(servers.router.status, "disabled")
    assert.equal(servers.docs.status, "disabled")
    const before = calls.length
    await bridge.sync()
    assert.equal(calls.length, before)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test("one unreachable MCP does not prevent other native registrations", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "design-mcp-"))
  try {
    const file = path.join(root, "opencode.json")
    fs.writeFileSync(file, JSON.stringify({ mcp: {
      eagle: { type: "remote", url: "http://127.0.0.1:41596/mcp" },
      router: { type: "remote", url: "http://127.0.0.1:3425/mcp" },
    } }))
    fs.copyFileSync(file, path.join(root, "library-mcp.json"))
    const calls = []
    const bridge = createMcpBridge({ file, directory: root, serverUrl: "http://127.0.0.1:4321",
      env: { GATEWAY_URL: "http://127.0.0.1:8002", HILO_WORKSPACE_CLAIM: "claim",
        HILO_WORKSPACE_INSTANCE_ID: "instance", HILO_WORKSPACE_GENERATION: "1" },
      request: async (url, options) => {
        if (url.pathname.endsWith("proxy-status")) return Response.json({ servers: {} })
        const { name } = JSON.parse(options.body)
        calls.push(name)
        return Response.json({ status: name === "eagle" ? "failed" : "connected" })
      },
    })
    await assert.rejects(bridge.sync(), /eagle/)
    assert.deepEqual(calls.sort(), ["eagle", "router"])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test("bridge respects merged switches and retries only failed withdrawals after a lost reply", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-"))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, "opencode.json")
  const remote = { type: "remote", url: "https://example.invalid" }
  const mcp = { alpha: remote, beta: remote, off: remote, overridden: remote,
    restricted: { ...remote, headers: { "X-Project": "library" } } }
  fs.writeFileSync(file, JSON.stringify({ mcp: { ...mcp, mine: remote } }))
  fs.writeFileSync(path.join(directory, "library-mcp.json"), JSON.stringify({ mcp }))
  const servers = {}
  const calls = []
  const bridge = createMcpBridge({ directory, file, serverUrl: "http://127.0.0.1:1234",
    env: { GATEWAY_URL: "http://127.0.0.1:8002", HILO_WORKSPACE_CLAIM: "claim",
      HILO_WORKSPACE_INSTANCE_ID: "instance", HILO_WORKSPACE_GENERATION: "1" },
    request: async (url, options) => {
      if (!options.body) return Response.json({ servers })
      const { name, config } = JSON.parse(options.body)
      calls.push(name)
      if (name === "alpha" && config.enabled === false && calls.length === 4) throw new Error("retry")
      servers[name] = { status: config.enabled === false ? "disabled" : "connected" }
      if (name === "beta" && config.enabled !== false) throw new Error("lost")
      return Response.json(servers[name])
    } })
  const override = { type: "remote", url: "https://project.invalid" }
  const merged = { mcp: { ...mcp, off: { ...remote, enabled: false }, mine: remote, overridden: override, restricted: remote } }
  bridge.config(merged)
  assert.deepEqual(merged.mcp.restricted, remote)
  assert.deepEqual(merged.mcp.mine, remote)
  assert.deepEqual(merged.mcp.overridden, override)
  await assert.rejects(bridge.sync(), /lost/)
  assert.equal(servers.overridden, undefined)
  assert.equal(servers.restricted, undefined)
  assert.equal(servers.off.status, "disabled")
  assert.equal(servers.mine, undefined)
  fs.writeFileSync(file, '{"mcp":{}}')
  await assert.rejects(bridge.sync(), /retry/)
  assert.equal(servers.beta.status, "disabled")
  await bridge.sync()
  assert.deepEqual(calls, ["alpha", "beta", "off", "alpha", "beta", "alpha"])
})

test("a connected old MCP does not acknowledge a failed configuration update", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-update-"))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, "opencode.json")
  const write = url => {
    const mcp = { probe: { type: "remote", url } }
    fs.writeFileSync(file, JSON.stringify({ mcp }))
    fs.copyFileSync(file, path.join(directory, "library-mcp.json"))
  }
  const calls = []
  const bridge = createMcpBridge({ directory, file, serverUrl: "http://127.0.0.1:1234",
    env: { GATEWAY_URL: "http://127.0.0.1:8002", HILO_WORKSPACE_CLAIM: "claim",
      HILO_WORKSPACE_INSTANCE_ID: "instance", HILO_WORKSPACE_GENERATION: "1" },
    request: async (url, options) => {
      if (!options.body) return Response.json({ servers: { probe: { status: "connected" } } })
      calls.push(JSON.parse(options.body).config.url)
      if (calls.length === 2) return new Response(null, { status: 503 })
      return Response.json({ status: "connected" })
    } })
  const first = "https://old.invalid", second = "https://new.invalid"
  write(first)
  await bridge.sync()
  write(second)
  await assert.rejects(bridge.sync(), /503/)
  await bridge.sync()
  await bridge.sync()
  assert.deepEqual(calls, [first, second, second])
})
