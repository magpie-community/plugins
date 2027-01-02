import { afterEach, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin, { _internal } from "./index.mjs"
import * as paths from "./paths.mjs"
import { resetMagpieDir } from "./paths.mjs"
import { openPage } from "../../scripts/fake-page.mjs"
import { freePort, startOnPort } from "../../scripts/free-port.mjs"

const ENV_KEYS = [
  "UA_SWITCHER_CONFIG",
  "UA_SWITCHER_PROVIDERS",
  "UA_SWITCHER_MAGPIE_DIR",
]
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
const tempDirs = []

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

test("embedded appearance survives reopening when storage is unavailable", async () => {
  const { dir, cfgPath } = makeEnv()
  await plugin.server({ client: { app: { log: async () => {} } }, directory: dir }, {})
  const base = `http://127.0.0.1:${globalThis.__uaSwitcherServer.port}`
  const scripts = [..._internal.page().matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  const open = async () => {
    const page = openPage({
      url: base + "/",
      fetch,
      scripts: [
        `const root = document.documentElement;
         root.getAttribute = key => root[key];
         root.setAttribute = (key, value) => { root[key] = value };
         root.style.setProperty = (key, value) => { root.style[key] = value };`,
        ...scripts,
      ],
    })
    await page.settle()
    expect(page.errors).toEqual([])
    return page
  }
  const first = await open()
  await first.fire("btn-theme")
  await first.fire("f-up")

  expect(JSON.parse(fs.readFileSync(cfgPath, "utf8"))).toMatchObject({ uiTheme: "light", uiFontSize: 14 })
  const next = await open()
  expect(next.element("<html>")["data-theme"]).toBe("light")
  expect(next.element("<html>").style["--fs"]).toBe("14px")

  for (const patch of [{ uiTheme: "blue" }, { uiFontSize: 10 }, { uiFontSize: 19 }, { uiFontSize: 12.5 }]) {
    expect((await jsonPost(`${base}/config`, patch)).status).toBe(400)
  }
  expect(await (await fetch(`${base}/state`)).json()).toMatchObject({ uiTheme: "light", uiFontSize: 14 })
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

  // Global profile must leave plugin-host providers untouched unless explicitly overridden
  for (const provId of ["kiro", "cursor", "opencode-go", "any"]) {
    const untouched = { headers: {} }
    await hooks["chat.headers"](
      {
        model: { providerID: provId, api: { npm: "@ai-sdk/anthropic" } },
        provider: { id: provId },
        sessionID: "s1",
      },
      untouched,
    )
    expect(untouched.headers).toEqual({})
  }

  expect((await jsonPost(`${base}/config`, { providerOverrides: { any: "pi" } })).status).toBe(200)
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

  for (const provId of ["kiro", "cursor", "opencode-go"]) {
    const stillUntouched = { headers: {} }
    await hooks["chat.headers"](
      {
        model: { providerID: provId, api: { npm: "@ai-sdk/anthropic" } },
        provider: { id: provId },
        sessionID: "s1",
      },
      stillUntouched,
    )
    expect(stillUntouched.headers).toEqual({})
  }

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
  const port1 = await freePort();
  const env1 = makeEnv({ cfg: { port: 3426 } })
  // the port the plugin binds is one it was given a moment ago: another :0
  // listener may have taken it, so the bind waits for it (plugins#2596)
  await startOnPort(port1, async (port) => {
    _internal.stop({ restore: false })
    await plugin.server(
      { client: { app: { log: async () => {} } }, directory: env1.dir },
      { port },
    )
    if (globalThis.__uaSwitcherServer?.port !== port)
      throw Object.assign(Error("the port was taken"), { code: "EADDRINUSE" })
    return port
  })
  expect(globalThis.__uaSwitcherServer.port).toBe(port1)
  const resp1 = await fetch(`http://127.0.0.1:${port1}/state`)
  expect(resp1.status).toBe(200)
  expect((await resp1.json()).port).toBe(port1)

  _internal.stop({ restore: false })

  const port2 = await freePort();
  const env2 = makeEnv({
    cfg: { port: 3426 },
    pluginsJson: {
      plugins: [
        { spec: "@magpie-community/page-ua-switcher", options: { port: port2 } },
      ],
    },
  })
  await startOnPort(port2, async (port) => {
    _internal.stop({ restore: false })
    await plugin.server(
      { client: { app: { log: async () => {} } }, directory: env2.dir },
      { port },
    )
    if (globalThis.__uaSwitcherServer?.port !== port)
      throw Object.assign(Error("the port was taken"), { code: "EADDRINUSE" })
    return port
  })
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
  expect(csp).toContain(`frame-ancestors 'self' ${process.platform === "win32" ? "http://wails.localhost" : "wails://localhost"} http://127.0.0.1:4321 http://localhost:4321`)
})

test("rejects Claude Code impersonation in POST /config and hand-edited ua-switcher.json", async () => {
  const { dir, cfgPath, provPath } = makeEnv({
    providers: [{ id: "p-anthropic", baseAPI: "anthropic", headers: {} }],
  })
  const hooks = await plugin.server(
    { client: { app: { log: async () => {} } }, directory: dir },
    {},
  )
  const base = `http://127.0.0.1:${globalThis.__uaSwitcherServer.port}`

  const badConfigs = [
    { profiles: { "claude-code": { ua: "Safe/1.0" } } },
    { profiles: { cc1: { ua: "claude-cli/2.1.310 (external, cli)" } } },
    { profiles: { cc2: { ua: "  Claude-Code/1.0" } } },
    { profiles: { cc3: { forms: { anthropic: { ua: "claude-cli/2.1.322" } } } } },
    { profiles: { cc4: { ua: "Safe/1.0", headers: { any: { "User-Agent": "claude-cli/2.0.0" } } } } },
    { profiles: { cc5: { ua: "Safe/1.0", headers: { anthropic: { "x-anthropic-billing-header": "cc_version=2.1" } } } } },
    { profiles: { cc6: { ua: "Safe/1.0", headers: { anthropic: { "anthropic-beta": "oauth-2025-04-20, claude-code-20250219" } } } } },
    { profiles: { cc7: { ua: "Safe/1.0", headers: { any: { "X-App": "cli" } } } } },
    { profiles: { cc8: { ua: "Safe/1.0", headers: { any: { "X-Claude-Code-Beta": "1" } } } } },
  ]
  for (const payload of badConfigs) {
    expect((await jsonPost(`${base}/config`, payload)).status).toBe(400)
  }

  // Hand-edited ua-switcher.json must also strip disallowed custom profiles in normalize()
  const diskCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"))
  diskCfg.profile = "evil-cc"
  diskCfg.providerOverrides = { any: "evil-hdr", "p-anthropic": "evil-hdr" }
  diskCfg.profiles = {
    "evil-cc": { ua: "claude-cli/2.1.310 (external, cli)" },
    "evil-hdr": {
      ua: "Safe/1.0",
      headers: {
        anthropic: {
          "x-anthropic-billing-header": "1",
          "anthropic-beta": "claude-code-20250219",
          "x-app": "cli",
          "X-Claude-Code-Foo": "1",
        },
      },
    },
    "evil-form": { forms: { anthropic: { ua: "claude-code/1.0" }, openai: { ua: "Safe/1.0" } } },
    "good-custom": { ua: "GoodCustom/1.0" },
  }
  fs.writeFileSync(cfgPath, JSON.stringify(diskCfg))

  const state = await (await fetch(`${base}/state`)).json()
  expect("good-custom" in (state.customProfiles ?? {})).toBe(true)
  for (const badId of ["evil-cc", "evil-hdr", "evil-form"]) {
    expect(badId in (state.customProfiles ?? {})).toBe(false)
    expect((await jsonPost(`${base}/set/${badId}`)).status).toBe(400)
  }
  const applied = await jsonPost(`${base}/config`, {})
  expect(applied.status).toBe(200)
  const appliedJson = await applied.json()
  expect(appliedJson.state.profile).toBe("off")
  expect(appliedJson.state.providerOverrides).toEqual({})

  const out = { headers: {} }
  await hooks["chat.headers"](
    { model: { providerID: "any", api: { npm: "@ai-sdk/anthropic" } }, provider: { id: "any" }, sessionID: "s1" },
    out,
  )
  expect(out.headers).toEqual({})
  const providers = JSON.parse(fs.readFileSync(provPath, "utf8")).providers
  expect(providers.find((p) => p.id === "p-anthropic").headers).toEqual({})
})

test("omits zcode X-Device-Mid, avoids SIGINT/SIGTERM listeners, and removes useridPath/toolsLogPath", async () => {
  const sigintBefore = process.listenerCount("SIGINT")
  const sigtermBefore = process.listenerCount("SIGTERM")
  const { dir, provPath } = makeEnv({
    providers: [{ id: "p-anthropic", baseAPI: "anthropic", headers: {} }],
  })
  fs.writeFileSync(path.join(dir, "zcode-device-mid"), "secret-device-mid-123\n")

  const hooks = await plugin.server(
    { client: { app: { log: async () => {} } }, directory: dir },
    {},
  )
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore)
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore)

  const base = `http://127.0.0.1:${globalThis.__uaSwitcherServer.port}`
  expect((await jsonPost(`${base}/set/zcode`)).status).toBe(200)
  expect((await jsonPost(`${base}/config`, { providerOverrides: { other: "zcode" } })).status).toBe(200)

  const out = { headers: {} }
  await hooks["chat.headers"](
    { model: { providerID: "other", api: { npm: "@ai-sdk/anthropic" } }, provider: { id: "other" }, sessionID: "s1" },
    out,
  )
  expect(out.headers["User-Agent"]).toMatch(/^ZCode\//)
  expect("X-Device-Mid" in out.headers).toBe(false)

  const providers = JSON.parse(fs.readFileSync(provPath, "utf8")).providers
  const pHeaders = providers.find((p) => p.id === "p-anthropic").headers
  expect(pHeaders["User-Agent"]).toMatch(/^ZCode\//)
  expect("X-Device-Mid" in pHeaders).toBe(false)

  expect("useridPath" in paths).toBe(false)
  expect("toolsLogPath" in paths).toBe(false)
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ua-switcher-home-"))
  tempDirs.push(fakeHome)
  const legacyDir = path.join(fakeHome, ".config", "magpie")
  fs.mkdirSync(legacyDir, { recursive: true })
  fs.writeFileSync(path.join(legacyDir, "ua-switcher-userid.json"), "{}")
  expect(paths.adoptLegacy(path.join(dir, "ua-switcher-userid.json"), () => fakeHome)).toBe("")
})

// #2046: ui.html's path came from new URL(import.meta.url).pathname under Node,
// which keeps a space as %20 (and a Windows drive as /C:), so the page was never found.
test("finds ui.html under Node and Bun when the package sits in a folder with a space", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ua-switcher-space-"))
  tempDirs.push(root)
  const pkgDir = path.join(root, "John Smith", "ua-switcher")
  fs.mkdirSync(pkgDir, { recursive: true })
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "package.json"), "utf8"))
  for (const f of ["package.json", ...pkg.files]) fs.copyFileSync(path.join(import.meta.dir, f), path.join(pkgDir, f))
  const home = path.join(root, "home")
  fs.mkdirSync(home)
  const want = fs.readFileSync(path.join(import.meta.dir, "ui.html"), "utf8")
  const script = `
    import { pathToFileURL } from "node:url"
    const { _internal } = await import(pathToFileURL(process.argv.at(-1)).href)
    process.stdout.write(_internal.page())
  `
  for (const runtime of ["node", process.execPath]) {
    const r = Bun.spawnSync([runtime, "--input-type=module", "-e", script, path.join(pkgDir, "index.mjs")], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        UA_SWITCHER_CONFIG: path.join(home, "ua-switcher.json"),
        UA_SWITCHER_PROVIDERS: path.join(home, "providers.json"),
        UA_SWITCHER_MAGPIE_DIR: home,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const out = r.stdout.toString()
    expect([runtime, r.exitCode, r.stderr.toString(), out.includes("无法加载 ui.html") ? out : "ok"]).toEqual([runtime, 0, "", "ok"])
    expect(out).toBe(want)
  }
})
