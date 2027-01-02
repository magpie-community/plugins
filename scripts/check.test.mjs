import { expect, test } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { agentKindProblems, codePorts, ownOnlyProblems, declaredPorts, portProblems, providerProblems, registryProblems, ships, sourceFiles, undeclaredPortProblems, framingProblems, FRAMED_BY } from "./registry.mjs"

const spawnTimeout = 30_000

// Exercise the checker in a tiny independent repository, without loading any
// real plugin, credential file or network client.
const okRegistry = JSON.stringify({ version: 1, plugins: [{ package: "fixture", name: "Fixture", community: true, summary: { en: "A fixture.", zh: "示例。" } }] })

function checkRepo(registry, packages) {
  const dir = mkdtempSync(join(tmpdir(), "magpie-check-test-"))
  try {
    mkdirSync(join(dir, "scripts"))
    copyFileSync(new URL("./check.mjs", import.meta.url), join(dir, "scripts", "check.mjs"))
    copyFileSync(new URL("./registry.mjs", import.meta.url), join(dir, "scripts", "registry.mjs"))
    copyFileSync(new URL("./opencode2.mjs", import.meta.url), join(dir, "scripts", "opencode2.mjs"))
    if (registry !== null) writeFileSync(join(dir, "registry.json"), registry)
    for (const [folder, { source, pkg = { main: "index.mjs" }, files = {} }] of Object.entries(packages)) {
      mkdirSync(join(dir, "packages", folder), { recursive: true })
      writeFileSync(join(dir, "packages", folder, "package.json"), JSON.stringify({ name: folder, ...pkg }))
      for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, "packages", folder, f), body)
      writeFileSync(join(dir, "packages", folder, "index.mjs"), source)
    }
    const result = Bun.spawnSync([process.execPath, join(dir, "scripts", "check.mjs")])
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function check(source, registry = okRegistry, pkg = { main: "index.mjs" }, files = {}) {
  return checkRepo(registry, { fixture: { source, pkg, files } })
}

const tool = `{search: {description: "Search the web", args: {type: "object"}, execute() {}}}`
const auth = `{provider: "fixture", methods: [{type: "api", label: "API key"}]}`

test("check accepts tools with sign-in and no chat models or loader", () => {
  const result = check(`export const Plugin = async () => ({
    auth: ${auth}, tool: ${tool},
    config: async (cfg) => { cfg.provider.fixture = {name: "Fixture", models: {}} }
  })`)
  expect(result.code).toBe(0)
  expect(result.output).toContain("✓ fixture")
}, spawnTimeout)

test("check still checks tool definitions and auth methods together", () => {
  const result = check(`export const Plugin = async () => ({
    auth: {provider: "fixture", methods: [{type: "unknown"}]},
    tool: {search: {args: {type: "object"}}}
  })`)
  expect(result.code).toBe(1)
  expect(result.output).toContain("search has no execute")
  expect(result.output).toContain("search has no description")
  expect(result.output).toContain("method type unknown")
}, spawnTimeout)

test.each([
  ["without tools", ""],
  ["with tools", `tool: ${tool},`],
])("check still requires a loader for a provider %s", (_name, tools) => {
  const result = check(`export const Plugin = async () => ({
    auth: ${auth}, ${tools}
    config: async (cfg) => { cfg.provider.fixture = {npm: "@ai-sdk/openai", models: {example: {}}} }
  })`)
  expect(result.code).toBe(1)
  expect(result.output).toContain("auth.loader")
}, spawnTimeout)

test("check accepts account-scoped models without signing in or fetching them", () => {
  const result = check(`export const Plugin = async () => ({
    auth: {...${auth}, loader: async () => ({})},
    config: async (cfg) => { cfg.provider.fixture = {npm: "@ai-sdk/openai", models: {}} },
    provider: {id: "fixture", models() { throw new Error("must not ask for credentials") }}
  })`, okRegistry,
  { main: "./index.mjs", exports: { ".": "./opencode2.mjs" }, files: ["index.mjs", "opencode.mjs", "opencode2.mjs"] },
  { "opencode.mjs": 'export { Plugin } from "./index.mjs"\n', "opencode2.mjs": adapter })
  expect(result.code).toBe(0)
  expect(result.output).toContain("✓ fixture")
}, spawnTimeout)

// Each fixture starts a checker process and gets its own test timeout (#2185).
test.each([
  ["missing", "undefined"],
  ["mismatched", '{id: "wrong", models() {}}'],
  ["non-callable", '{id: "fixture", models: {}}'],
])("check rejects a %s account catalog", (_name, provider) => {
  const result = check(`export const Plugin = async () => ({
    auth: {...${auth}, loader: async () => ({})},
    config: async (cfg) => { cfg.provider.fixture = {npm: "@ai-sdk/openai", models: {}} },
    provider: ${provider}
  })`)
  expect(result.code).toBe(1)
  expect(result.output).toContain("no npm or models")
}, spawnTimeout)

test.each([
  ["an auth loader", '"@ai-sdk/openai"', "undefined", "auth.loader"],
  ["an npm adapter", "undefined", "async () => ({})", "no npm or models"],
])("check still requires %s with an account catalog", (_name, npm, loader, problem) => {
  const result = check(`export const Plugin = async () => ({
    auth: {...${auth}, loader: ${loader}},
    config: async (cfg) => { cfg.provider.fixture = {npm: ${npm}, models: {}} },
    provider: {id: "fixture", models() {}}
  })`)
  expect(result.code).toBe(1)
  expect(result.output).toContain(problem)
}, spawnTimeout)


const fine = `export const Plugin = async () => ({ tool: ${tool} })`

test("check accepts quota-only providers with a loader and no model transport", () => {
  const result = check(`export const Plugin = async () => ({
    auth: {...${auth}, usage: async () => ({windows: []}), loader: async () => ({})},
    config: async (cfg) => { cfg.provider.fixture = {name: "Fixture", models: {}} }
  })`)
  expect(result.code).toBe(0)
  expect(result.output).toContain("✓ fixture")
}, spawnTimeout)

test.each([
  ["an API URL", `{models: {}, api: "https://example.invalid/v1"}`],
  ["an npm adapter", `{models: {}, npm: "@ai-sdk/openai"}`],
  ["static models", `{models: {example: {}}}`],
])("check rejects an incomplete quota provider with only %s", (_name, config) => {
  const result = check(`export const Plugin = async () => ({
    auth: {...${auth}, usage: async () => ({windows: []}), loader: async () => ({})},
    config: async (cfg) => { cfg.provider.fixture = ${config} }
  })`)
  expect(result.code).toBe(1)
  expect(result.output).toContain("no npm or models")
}, spawnTimeout)

test("check requires a loader for a quota-only provider", () => {
  const result = check(`export const Plugin = async () => ({
    auth: {...${auth}, usage: async () => ({windows: []})},
    config: async (cfg) => { cfg.provider.fixture = {models: {}} }
  })`)
  expect(result.code).toBe(1)
  expect(result.output).toContain("auth.loader")
}, spawnTimeout)

// the two pairs once let share a channel (aws-quick, scnet) were packages
// from elsewhere, gone with the rest: no pair shares one now
test("no two packages share a provider channel", () => {
  const source = readFileSync(new URL("../registry.json", import.meta.url), "utf8")
  expect(providerProblems(source)).toEqual([])
  const original = JSON.parse(source).plugins.find((entry) => entry.providers?.length)
  const extra = { package: "third", providers: [original.providers[0]] }
  expect(providerProblems(source, [extra])).toHaveLength(1)
  expect(providerProblems(JSON.stringify({ plugins: [original, extra] }))).toHaveLength(1)
})

test("check passes this repository's own registry.json", () => {
  expect(registryProblems(readFileSync(new URL("../registry.json", import.meta.url), "utf8"))).toEqual([])
})

// registry.json lists only the packages here: one from its author's own
// repository is listed by its author, through the magpie-plugin topic
// (magpie-bohr, d68d7524)
test("registry.json lists no package from outside packages/", () => {
  const entry = (pkg) => ({ package: pkg, name: pkg, kind: "tools", community: true, summary: { en: "T", zh: "T" } })
  const reg = (...names) => JSON.stringify({ version: 1, plugins: names.map(entry) })
  const here = [{ name: "@magpie-community/tools-a" }]
  expect(ownOnlyProblems(reg("@magpie-community/tools-a"), here)).toEqual([])
  const out = ownOnlyProblems(reg("@magpie-community/tools-a", "magpie-bohr", "@magpie-community/tools-gone"), here)
  expect(out).toHaveLength(2)
  expect(out[0]).toContain("magpie-bohr is not a package here")
  expect(out[0]).toContain("magpie-plugin")
  expect(out[1]).toContain("@magpie-community/tools-gone")
  const own = new URL("../packages/", import.meta.url)
  const pkgs = readdirSync(own).filter((n) => existsSync(new URL(n + "/package.json", own))).map((n) => JSON.parse(readFileSync(new URL(n + "/package.json", own), "utf8")))
  expect(ownOnlyProblems(readFileSync(new URL("../registry.json", import.meta.url), "utf8"), pkgs)).toEqual([])
})

test("check fails a registry entry for a package that isn't here", () => {
  const registry = JSON.stringify({ version: 1, plugins: [...JSON.parse(okRegistry).plugins, { package: "magpie-bohr", name: "Bohrium SciX", community: true, providers: ["bohr"], summary: { en: "B", zh: "B" } }] })
  const result = check(fine, registry)
  expect(result.code).toBe(1)
  expect(result.output).toContain("✗ registry.json")
  expect(result.output).toContain("magpie-bohr is not a package here")
}, spawnTimeout)

// a package that adds an agent is listed as one, with a Bun module
// (main) beside it or not (#737): kimi-desktop and reasonix-desktop have one
test("an agent package's entry is kind agent, main or not (#737)", () => {
  const reg = (kind) => JSON.stringify({ version: 1, plugins: [{ package: "@magpie-community/agent-deva", name: "Deva", kind, summary: { en: "D", zh: "D" } }] })
  const pkg = { name: "@magpie-community/agent-deva", main: "./index.mjs", magpie: { agent: "./deva.agent.js" } }
  expect(agentKindProblems(reg("agent"), [pkg])).toEqual([])
  expect(agentKindProblems(reg(undefined), [pkg])[0]).toContain('declares magpie.agent, but its entry\'s kind is null')
  expect(agentKindProblems(reg("tools"), [pkg])).toHaveLength(1)
  expect(agentKindProblems(reg(undefined), [{ ...pkg, magpie: {} }])).toEqual([])
  const own = new URL("../packages/", import.meta.url)
  const pkgs = ["kimi-desktop", "reasonix-desktop", "aider"].map((n) => JSON.parse(readFileSync(new URL(n + "/package.json", own), "utf8")))
  expect(pkgs.filter((p) => p.main).length).toBe(2)
  expect(agentKindProblems(readFileSync(new URL("../registry.json", import.meta.url), "utf8"), pkgs)).toEqual([])
})

// a package's default ports are its page service's port, the default of
// the option that moves it, and every top-level *port option's default;
// two packages on one fail, whichever pair it is (plugins#1931, #1933)
test("any two packages declaring one default port fail (plugins#1931, #1933)", () => {
  const page = (name, port, options = { port }) => ({ name, magpie: { page: { file: "p.html", service: { port, option: "port" } }, options } })
  expect(declaredPorts(page("a", 3481))).toEqual([3481])
  expect(declaredPorts(page("a", 3481, { port: 3482 }))).toEqual([3481, 3482])
  expect(declaredPorts(page("a", "3481", { port: "x" }))).toEqual([3481])
  // a port option the service isn't moved by (an SMTP server's) is no listening port
  expect(declaredPorts({ name: "m", magpie: { options: { smtp: { port: 465 } } } })).toEqual([])
  expect(declaredPorts({ name: "s", magpie: { page: { service: { port: 3469 } } } })).toEqual([3469])
  // a server a package starts by itself, declared only as an option
  expect(declaredPorts({ name: "k", magpie: { options: { settingsPort: 3491, port: 3486, model: 3, name: "x" } } })).toEqual([3486, 3491])
  expect(declaredPorts({ name: "k", magpie: { options: { port: "x", importPort: 0 } } })).toEqual([])
  expect(portProblems([{ name: "gate", magpie: { options: { port: 3488 } } }, page("fp", 3488)])[0]).toStartWith("gate and fp both declare port 3488")
  expect(portProblems([page("a", 3481), page("b", 3485)])).toEqual([])
  const [two] = portProblems([page("a", 3496), page("b", 3496), page("c", 3495)])
  expect(two).toStartWith("a and b both declare port 3496")
  // an options default that differs from the service's port clashes too
  expect(portProblems([page("a", 3497), page("b", 3493, { port: 3497 })])).toHaveLength(1)
  expect(portProblems([page("a", 1), page("b", 1), page("c", 1)])[0]).toStartWith("a, b and c all declare port 1")
  // the packages here, as check.mjs reads them
  const own = new URL("../packages/", import.meta.url)
  const pkgs = readdirSync(own)
    .filter((n) => existsSync(new URL(n + "/package.json", own)))
    .map((n) => JSON.parse(readFileSync(new URL(n + "/package.json", own), "utf8")))
  expect(pkgs.filter((p) => declaredPorts(p).length).length).toBeGreaterThan(10)
  expect(portProblems(pkgs)).toEqual([])
})

// A page's service sends its token with the page, so a website that could
// put the page in a frame of its own could have its buttons clicked:
// eighteen packages here had no frame-ancestors, or *.
test("a page's service names who may frame it, and never every website", () => {
  const page = { name: "p", magpie: { page: { file: "p.html" } } }
  const serve = (csp) => [{ path: "server.mjs", text: `// frame-ancestors 'none' is said here only\nhttp.createServer((q, r) => r.writeHead(200, { "content-type": "text/html", ${csp} }))` }]
  const [line, ...rest] = framingProblems(page, serve(""))
  expect(rest).toEqual([])
  expect(line).toStartWith("p serves its page from server.mjs with no frame-ancestors")
  for (const every of ["*", "* wails:", "'self' http: https:", "https://*", "http://*:* wails:"])
    expect(framingProblems(page, serve(`csp: "default-src 'self'; frame-ancestors ${every}; base-uri 'none'"`)), every).toHaveLength(1)
  for (const own of [FRAMED_BY, "\"frame-ancestors 'none'\"", "\"default-src 'self'; frame-ancestors 'self' wails:\""])
    expect(framingProblems(page, serve(`csp: ${own}`)), own).toEqual([])
  // wails.localhost is magpie's window on Windows alone (plugins#3210)
  for (const all of ["\"frame-ancestors 'self' http://wails.localhost:* wails:\"", "\"frame-ancestors 'self' https://wails.localhost\"", "`frame-ancestors 'self' ${process.platform !== \"win32\" ? \"http://wails.localhost:*\" : \"wails:\"}`", "`frame-ancestors ${mine()}`, mine: () => [\"http://wails.localhost\"]"]) {
    const said = framingProblems(page, serve(`csp: ${all}`))
    expect(said, all).toHaveLength(1)
    expect(said[0]).toStartWith("p lets http://wails.localhost put its page in a frame on every system (server.mjs)")
  }
  // a sign-in's callback page is no page of the plugin's, and a page with
  // no service has magpie's own policy
  expect(framingProblems({ name: "p", magpie: {} }, serve(""))).toEqual([])
  expect(framingProblems(page, [{ path: "card.js", text: 'x.type === "text/html"' }])).toEqual([])
  const own = new URL("../packages/", import.meta.url)
  const dirs = readdirSync(own).filter((n) => existsSync(new URL(n + "/package.json", own)))
  expect(dirs.flatMap((n) => framingProblems(JSON.parse(readFileSync(new URL(n + "/package.json", own), "utf8")), sourceFiles(fileURLToPath(new URL(n, own)))))).toEqual([])
}, 60_000)

// a port set in code only is one the check above can't see, so it has
// to be declared too (page-agent-console's gate on 3488, plugins#1933)
test("a port a package's shipped code sets but its package.json doesn't declare fails (plugins#1933)", () => {
  expect(codePorts("const DEFAULT_PORT = 3488;\nexport const GATE_DEFAULT_PORT = 3488\nvar SETTINGS_PORT=3491\nconst PORT_BASE = 3455")).toEqual([3455, 3488, 3491])
  // names that only contain PORT, counts and lowercase locals are not ports
  expect(codePorts("const IMPORT_MAX_FILES = 20000\nconst IMPORT_MOST = 100\nconst CALLBACK_PORT_TRIES = 20\nport = 3497\nconst MAGPIE_DEFAULT_PORTS = [3425]")).toEqual([])
  const gate = { name: "gate", magpie: { page: { file: "p.html" } } }
  const files = [{ path: "index.mjs", text: "const DEFAULT_PORT = 3488;" }, { path: "daemon/dist/main.js", text: "var GATE_DEFAULT_PORT = 3488;" }]
  const [line, ...rest] = undeclaredPortProblems(gate, files)
  expect(rest).toEqual([])
  expect(line).toStartWith("gate sets port 3488 in index.mjs but doesn't declare it")
  expect(undeclaredPortProblems({ ...gate, magpie: { ...gate.magpie, options: { port: 3488 } } }, files)).toEqual([])
  // only what npm packs counts
  expect(ships("daemon/dist/main.js", ["index.mjs", "daemon/dist"])).toBe(true)
  expect(ships("scripts/shot-v1.mjs", ["index.mjs", "daemon/dist"])).toBe(false)
  expect(ships("page/boot.js", ["page/*.js", "!page/data.js"])).toBe(true)
  expect(ships("page/data.js", ["page/*.js", "!page/data.js"])).toBe(false)
  expect(ships("anything.mjs", undefined)).toBe(true)
  // every package here. sourceFiles takes a path: a URL's pathname keeps a
  // space as %20 and on Windows starts "/C:/" (plugins#2016).
  const own = new URL("../packages/", import.meta.url)
  const dirs = readdirSync(own).filter((n) => existsSync(new URL(n + "/package.json", own)))
  const problems = dirs.flatMap((n) => undeclaredPortProblems(JSON.parse(readFileSync(new URL(n + "/package.json", own), "utf8")), sourceFiles(fileURLToPath(new URL(n, own)))))
  expect(problems).toEqual([])
  const agentConsole = sourceFiles(fileURLToPath(new URL("agent-console", own)))
  expect(agentConsole.some((f) => f.path === "daemon/dist/main.js")).toBe(true)
  expect(agentConsole.some((f) => f.path.startsWith("test/") || f.path.startsWith("scripts/"))).toBe(false)
  // It reads every package's source, over 3,000 files: about 0.1s when they
  // are cached, but 9.3s on Windows in a fresh copy, past bun's default 5s.
}, 60_000)

test("check fails a registry.json that is not JSON (#612)", () => {
  const result = check(fine, okRegistry.slice(0, -2))
  expect(result.code).toBe(1)
  expect(result.output).toContain("✗ registry.json")
  expect(result.output).toContain("not JSON")
  expect(result.output).toContain("✓ fixture")
}, spawnTimeout)

test("check fails an entry with a kind magpie doesn't know (#612)", () => {
  const r = JSON.parse(okRegistry)
  r.plugins[0].kind = "bogus"
  const result = check(fine, JSON.stringify(r))
  expect(result.code).toBe(1)
  expect(result.output).toContain('kind "bogus"')
}, spawnTimeout)

test("check fails a missing registry.json", () => {
  const result = check(fine, null)
  expect(result.code).toBe(1)
  expect(result.output).toContain("registry.json is missing")
}, spawnTimeout)

test("check passes a good registry.json and plugin", () => {
  const result = check(fine)
  expect(result.code).toBe(0)
  expect(result.output).toContain("✓ registry.json")
}, spawnTimeout)

// each of these loses the entry, or every entry, in magpie's reader
test("registry entries are held to what magpie's market reads", () => {
  const base = { package: "@magpie-community/opencode-acme-auth", name: "Acme", community: true, providers: ["acme"], summary: { en: "Acme.", zh: "Acme。" } }
  const of = (...plugins) => registryProblems(JSON.stringify({ version: 1, plugins }))
  expect(of(base, { ...base, package: "tools-x", kind: "tools", providers: undefined })).toEqual([])
  for (const kind of ["middleware", "hooks", "agent", "tools", "page", "privacy"]) expect(of({ ...base, kind })).toEqual([])
  const cases = [
    [{ ...base, package: "Acme" }, "not an npm package name"],
    [{ ...base, package: "@scope" }, "not an npm package name"],
    [{ ...base, package: "a b" }, "not an npm package name"],
    [{ ...base, package: undefined }, "not an npm package name"],
    [{ ...base, name: "" }, "no name"],
    [{ ...base, kind: "provider" }, 'kind "provider"'],
    [{ ...base, community: "true" }, "community is not true or false"],
    [{ ...base, providers: "acme" }, "providers is not a list"],
    [{ ...base, providers: [] }, "providers is not a list"],
    [{ ...base, icon: "http://acme.example/i.svg" }, "is not https or data:image"],
    [{ ...base, summary: { en: "Acme." } }, "no summary.zh"],
    [{ ...base, summary: undefined }, "no summary"],
    [{ ...base, kinds: "tools" }, 'unknown field "kinds"'],
    [{ ...base, replaces: 3 }, "replaces is not"],
  ]
  for (const [entry, want] of cases) {
    const got = of(JSON.parse(JSON.stringify(entry)))
    expect(got.join("\n")).toContain(want)
  }
  expect(of(base, { ...base, name: "Again" }).join("\n")).toContain("package listed again (first at plugins[0])")
  expect(registryProblems(JSON.stringify({ version: 1, plugins: [] }))).toEqual(["plugins is not a list of entries"])
  expect(registryProblems(JSON.stringify({ version: 2, plugins: [base] }))).toEqual(["version 2, not 1"])
  expect(registryProblems("[]")).toEqual(["registry.json is not an object"])
})

// a provider id belongs to its package, named in its registry entry, in
// its own auth hook, or both; a second package claiming it is a clash
// (plugins#2469)
test("two packages on one provider id fail with both names, a shared owner does not (#2469)", () => {
  const entry = (pkg, name, providers) => ({ package: pkg, name, providers, community: true, summary: { en: "A plugin.", zh: "一个插件。" } })
  const reg = (...plugins) => JSON.stringify({ version: 1, plugins })
  const deveco = entry("@magpie-community/opencode-deveco-auth", "DevEco Code", ["deveco"])
  const acme = entry("@magpie-community/opencode-acme-auth", "Acme", ["acme"])
  const declared = (e, providers = e.providers) => ({ package: e.package, name: e.name, providers })

  // the same package may name its id in its registry entry and its auth hook
  expect(providerProblems(reg(deveco), [declared(deveco)])).toEqual([])
  // one package may own several ids, in either source
  const codearts = entry("@magpie-community/opencode-codearts-auth", "CodeArts / OfficeAce", ["codearts", "officeace"])
  expect(providerProblems(reg(codearts), [declared(codearts, ["officeace", "codearts"])])).toEqual([])

  // two distinct registry entries
  const [registryClash] = providerProblems(reg(deveco, { ...acme, name: "Another DevEco", providers: ["deveco"] }), [])
  expect(registryClash).toContain('"deveco"')
  expect(registryClash).toContain("DevEco Code")
  expect(registryClash).toContain("Another DevEco")

  // one package's entry and another package's auth hook
  const [hookClash] = providerProblems(reg(deveco, acme), [declared(acme, ["deveco"])])
  expect(hookClash).toContain('"deveco"')
  expect(hookClash).toContain("DevEco Code")
  expect(hookClash).toContain("Acme")

  // malformed text and fields are left to registryProblems, or ignored
  expect(providerProblems("{not json", [declared(deveco)])).toEqual([])
  expect(providerProblems("[]", [declared(deveco)])).toEqual([])
  expect(providerProblems(reg({ ...deveco, providers: "deveco" }), [{ package: acme.package, providers: {} }, { package: deveco.package, providers: ["deveco", null, 3, ""] }])).toEqual([])
  expect(providerProblems(reg(deveco), { package: acme.package, providers: ["deveco"] })).toEqual([])
})

test("check fails a provider id two packages declare, naming both (#2469)", () => {
  const entry = (pkg, name, providers) => ({ package: pkg, name, providers, community: true, summary: { en: "A plugin.", zh: "一个插件。" } })
  const deveco = entry("@magpie-community/opencode-deveco-auth", "DevEco Code", ["deveco"])
  const other = entry("@magpie-community/opencode-other-auth", "Other", ["other"])
  const registry = JSON.stringify({ version: 1, plugins: [deveco, other] })
  const signIn = (id) => `export const Plugin = async () => ({
    auth: {provider: "${id}", methods: [{type: "api", label: "API key"}]},
    tool: ${tool},
    config: async (cfg) => { cfg.provider["${id}"] = {name: "${id}", models: {}} }
  })`
  const result = checkRepo(registry, {
    deveco: { pkg: { name: deveco.package, main: "index.mjs" }, source: signIn("deveco") },
    other: { pkg: { name: other.package, main: "index.mjs" }, source: signIn("deveco") },
  })
  expect(result.code).toBe(1)
  expect(result.output).toContain("✗ registry.json")
  expect(result.output).toContain('"deveco"')
  expect(result.output).toContain("DevEco Code")
  expect(result.output).toContain("Other")
}, spawnTimeout)

// a model provider as the packages were before plugins#657: named 1.x
// exports and nothing OpenCode 2.x can load
const provider = `export const Plugin = async () => ({
  auth: {...${auth}, loader: async () => ({})},
  config: async (cfg) => { cfg.provider.fixture = {npm: "@ai-sdk/openai-compatible", models: {m: {}}} }
})`
const adapter = readFileSync(new URL("./opencode2.mjs", import.meta.url), "utf8")

test.each([
  ["only a 1.x main", { main: "index.mjs" }],
  ["a 1.x entry in exports", { main: "index.mjs", exports: "./index.mjs" }],
])("check fails an OpenCode 2.x provider with %s (plugins#657)", (_name, pkg) => {
  const result = check(provider, okRegistry, pkg)
  expect(result.code).toBe(1)
  expect(result.output).toContain("has no default {id, setup} (plugins#657)")
}, spawnTimeout)

const adapterFiles = { "opencode.mjs": 'export { Plugin } from "./index.mjs"\n', "opencode2.mjs": adapter }
const adapterPackage = { main: "./opencode.mjs", exports: { ".": "./opencode2.mjs" }, files: ["index.mjs", "opencode.mjs", "opencode2.mjs"] }

test("check passes a model provider with the 2.x adapter and a 1.x main", () => {
  const result = check(provider, okRegistry, adapterPackage, adapterFiles)
  expect(result.output).toContain("✓ fixture")
  expect(result.code).toBe(0)
}, spawnTimeout)

test("check rejects a drifted adapter omitted from the package files", () => {
  const pkg = { ...adapterPackage, files: ["index.mjs", "opencode.mjs"] }
  const files = { ...adapterFiles, "opencode2.mjs": adapter + "\n// edited\n" }
  const result = check(provider, okRegistry, pkg, files)
  expect(result.code).toBe(1)
  expect(result.output).toContain("differs from scripts/opencode2.mjs")
  expect(result.output).toContain("opencode2.mjs is not in files")
}, spawnTimeout)

test("check fails a main OpenCode 1.x refuses: an export that isn't a plugin", () => {
  const result = check(provider + "\nexport const _internal = {}\n", okRegistry, {}, {})
  expect(result.code).toBe(1)
  expect(result.output).toContain("main exports _internal")
}, spawnTimeout)
