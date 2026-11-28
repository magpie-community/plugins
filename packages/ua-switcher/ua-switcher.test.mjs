import { afterEach, expect, test } from "bun:test"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import plugin, { _internal } from "./index.mjs"
import { resetMagpieDir } from "./paths.mjs"

const ENV_KEYS = [
  "UA_SWITCHER_CONFIG",
  "UA_SWITCHER_PROVIDERS",
  "UA_SWITCHER_MAGPIE_DIR",
]
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
const tempDirs = []

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address()
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function makeEnv({ cfg = {}, providers = [], settings = null, pluginsJson = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ua-switcher-pkg-"))
  tempDirs.push(dir)
  const cfgPath = path.join(dir, "ua-switcher.json")
  const provPath = path.join(dir, "providers.json")
  fs.writeFileSync(cfgPath, JSON.stringify({ profile: "off", port: 0, autoVersions: false, ...cfg }))
  fs.writeFileSync(provPath, JSON.stringify({ providers }))
  if (settings) fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings))
  if (pluginsJson) fs.writeFileSync(path.join(dir, "plugins.json"), JSON.stringify(pluginsJson))
  process.env.UA_SWITCHER_CONFIG = cfgPath
  process.env.UA_SWITCHER_PROVIDERS = provPath
  process.env.UA_SWITCHER_MAGPIE_DIR = dir
  resetMagpieDir()
  return { dir, cfgPath, provPath }
}

const jsonPost = (url, body = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

afterEach(() => {
  _internal.stop({ restore: false })
  resetMagpieDir()
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

test("OpenCode v1 export loads, strips Claude Code, and serves chat.headers", async () => {
  const { dir } = makeEnv()
  expect(typeof plugin.server).toBe("function")
  const hooks = await plugin.server(
    { client: { app: { log: async () => {} } }, directory: dir },
    {},
  )
  expect(typeof hooks["chat.headers"]).toBe("function")
  const base = `http://127.0.0.1:${globalThis.__uaSwitcherServer.port}`

  expect((await jsonPost(`${base}/set/claude-code`)).status).toBe(400)
  expect((await jsonPost(`${base}/set/pi`)).status).toBe(200)

  const out = { headers: {} }
  await hooks["chat.headers"](
    {
      model: { providerID: "any", api: { npm: "@ai-sdk/anthropic" } },
      provider: { id: "any" },
      sessionID: "s1",
    },
    out,
  )
  expect(out.headers["User-Agent"] ?? "").toMatch(/^pi\//)
  expect(out.headers["User-Agent"] ?? "").not.toContain("claude-cli")
  expect("anthropic-beta" in out.headers).toBe(false)

  const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  const state = await (await fetch(`${base}/state`)).json()
  expect(state.version).toBe(pkg.version)
})

test("preserves user headers on global switch, supports override, and restores on shutdown", async () => {
  const { dir, cfgPath, provPath } = makeEnv({
    providers: [
      { id: "mine", baseAPI: "openai", headers: { "User-Agent": "mine/1.0", "X-Keep": "1" } },
      { id: "relay", baseAPI: "openai", headers: { "X-Keep": "2" } },
    ],
    pluginsJson: { installed: {} },
  })
  const pluginsPath = path.join(dir, "plugins.json")
  const pluginsMtimeBefore = fs.statSync(pluginsPath).mtimeMs

  const hooks = await plugin.server(
    { client: { app: { log: async () => {} } }, directory: dir },
    {},
  )
  const base = `http://127.0.0.1:${globalThis.__uaSwitcherServer.port}`

  expect((await jsonPost(`${base}/set/codex`)).status).toBe(200)
  let providers = JSON.parse(fs.readFileSync(provPath, "utf8")).providers
  expect(providers.find((p) => p.id === "mine").headers["User-Agent"]).toBe("mine/1.0")
  expect(providers.find((p) => p.id === "relay").headers["User-Agent"]).toContain("codex_cli_rs/")
  expect(fs.statSync(pluginsPath).mtimeMs).toBe(pluginsMtimeBefore)

  const state = await (await fetch(`${base}/state`)).json()
  expect(state.skippedUserHeaders.mine).toContain("User-Agent")

  // chat.headers hook must never rewrite providers.json
  const provMtime = fs.statSync(provPath).mtimeMs
  await hooks["chat.headers"](
    { model: { providerID: "ext", api: { npm: "@ai-sdk/openai" } }, provider: { id: "ext" }, sessionID: "s2" },
    { headers: {} },
  )
  expect(fs.statSync(provPath).mtimeMs).toBe(provMtime)

  // Explicit override replaces user header and shutdown restores original headers
  expect((await jsonPost(`${base}/config`, { providerOverrides: { mine: "codex" } })).status).toBe(200)
  providers = JSON.parse(fs.readFileSync(provPath, "utf8")).providers
  expect(providers.find((p) => p.id === "mine").headers["User-Agent"]).toContain("codex_cli_rs/")

  _internal.stop({ restore: true })
  providers = JSON.parse(fs.readFileSync(provPath, "utf8")).providers
  expect(providers.find((p) => p.id === "mine").headers["User-Agent"]).toBe("mine/1.0")
  expect("User-Agent" in (providers.find((p) => p.id === "relay").headers ?? {})).toBe(false)
  expect(JSON.parse(fs.readFileSync(cfgPath, "utf8")).profile).toBe("codex")
})

test("options.port overrides persisted port and persistedPagePort recognizes community package", async () => {
  const port1 = await freePort()
  const env1 = makeEnv({ cfg: { port: 3426 } })
  await plugin.server(
    { client: { app: { log: async () => {} } }, directory: env1.dir },
    { port: port1 },
  )
  expect(globalThis.__uaSwitcherServer.port).toBe(port1)
  const resp1 = await fetch(`http://127.0.0.1:${port1}/state`)
  expect(resp1.status).toBe(200)
  expect((await resp1.json()).port).toBe(port1)

  _internal.stop({ restore: false })

  const port2 = await freePort()
  const env2 = makeEnv({
    cfg: { port: 3426 },
    pluginsJson: {
      plugins: [
        { spec: "@magpie-community/page-ua-switcher", options: { port: port2 } },
      ],
    },
  })
  await plugin.server(
    { client: { app: { log: async () => {} } }, directory: env2.dir },
    { port: port2 },
  )
  expect(_internal.persistedPagePort()).toEqual({
    found: true,
    port: port2,
    fileExists: true,
  })
  expect(globalThis.__uaSwitcherServer.port).toBe(port2)
  const resp2 = await fetch(`http://127.0.0.1:${port2}/state`)
  expect(resp2.status).toBe(200)
  expect((await resp2.json()).port).toBe(port2)
})

test("enforces POST + JSON, strict port origin check, and embedded frame-ancestors CSP", async () => {
  const { dir } = makeEnv({ settings: { port: 4321 } })
  await plugin.server(
    { client: { app: { log: async () => {} } }, directory: dir },
    {},
  )
  const port = globalThis.__uaSwitcherServer.port
  const base = `http://127.0.0.1:${port}`

  expect((await fetch(`${base}/set/codex`)).status).toBe(405)
  expect((await fetch(`${base}/set/codex`, { method: "POST" })).status).toBe(415)
  expect(
    (await fetch(`${base}/set/codex`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:9999" },
      body: "{}",
    })).status,
  ).toBe(403)
  expect(
    (await fetch(`${base}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost:9999" },
      body: JSON.stringify({ profile: "codex" }),
    })).status,
  ).toBe(403)

  const embedded = await fetch(`${base}/?embedded=1`)
  const csp = embedded.headers.get("content-security-policy") || ""
  expect(csp).toContain("frame-ancestors 'self' wails://localhost http://wails.localhost http://127.0.0.1:4321 http://localhost:4321")
})
