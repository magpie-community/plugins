import { expect, test } from "bun:test"
import { dirOf, entryOf, kindOf } from "./tagged-kind.mjs"

// The manifests #1200 lists from dist/tagged.json, cut to what decides.
test("an agent plugin that keeps a module of its own is an agent (#1200)", () => {
  const enhanced = { main: "./control/host.js", magpie: { agent: "./agent.js" } } // cursor-bridge-enhanced 0.2.17
  const deva = { main: "./index.mjs", magpie: { agent: "deva.agent.js" } }
  const kiki = { main: "./kiki.host.js", magpie: { agent: "./kiki.agent.js" } }
  const plain = { magpie: { agent: "./agent.js" } } // cursor-bridge 0.2.7
  for (const pj of [enhanced, deva, kiki, plain]) expect(kindOf(pj)).toBe("agent")
  // the file it loads is its module, as magpie's readTagged checks it
  expect(entryOf(kiki, "agent", true)).toBe("./kiki.host.js")
  expect(entryOf(plain, "agent", true)).toBe("./agent.js")
})

test("hooks alone are a hooks plugin, and their file is the one to find", () => {
  const pj = { magpie: { hooks: "./model-watch.hooks.js" } }
  expect(kindOf(pj)).toBe("hooks")
  expect(entryOf(pj, "hooks", true)).toBe("./model-watch.hooks.js")
})

test("a page stays a page when it also has a module and service", () => {
  for (const mg of [{ middleware: "m.js" }, { hooks: "h.js" }]) {
    expect(kindOf({ main: "index.mjs", magpie: mg })).toBe("")
    expect(kindOf({ exports: { ".": "./i.mjs" }, magpie: mg })).toBe("")
  }
  const page = { main: "server/index.mjs", keywords: ["magpie-page"], magpie: { page: { file: "page/index.html", service: { port: 3489 } } } }
  expect(kindOf(page)).toBe("page")
  expect(entryOf(page, "page", true)).toBe("server/index.mjs")
  expect(kindOf({ main: "index.mjs" })).toBe("")
  expect(kindOf({ magpie: { middleware: "m.js" } })).toBe("middleware")
  expect(kindOf({ magpie: { page: { file: "p.html" } } })).toBe("page")
  // installed from npm, a provider loads npm's index file
  expect(entryOf({ main: "index.mjs" }, "", false)).toBe("index.js")
  expect(entryOf({ exports: { ".": { bun: "./b.mjs" } } }, "", true)).toBe("./b.mjs")
})

test("a page with main needs the magpie-page keyword", () => {
  const page = { main: "server/index.mjs", magpie: { page: { file: "page/index.html" } } }
  expect(kindOf(page)).toBe("")
})

test("a privacy model without a module is kind privacy and needs no JS entry", () => {
  const priv = { magpie: { privacyModels: { command: "./bin/serve", args: ["--stdio"] } } }
  expect(kindOf(priv)).toBe("privacy")
  expect(entryOf(priv, "privacy", true)).toBe("")
  expect(entryOf(priv, "privacy", false)).toBe("")
  expect(kindOf({ main: "index.mjs", magpie: priv.magpie })).toBe("")
})

// as magpie's manifestKind.kind reads it (internal/plugin/npmkind.go, #10170)
test("a rule pack without a module is kind privacy, beside a privacy model too", () => {
  const cat = [{ id: "uscc", name: "USCC", label: "USCC" }]
  const rules = { magpie: { privacyRules: { command: "bin/detect", categories: cat } } }
  expect(kindOf(rules)).toBe("privacy")
  expect(entryOf(rules, "privacy", true)).toBe("")
  // magpie-privacy-cn declares both
  expect(kindOf({ magpie: { privacyModels: { command: "bin/detect" }, privacyRules: { command: "bin/detect", categories: cat } } })).toBe("privacy")
  // a module of its own makes it a provider, as for a privacy model
  expect(kindOf({ main: "index.mjs", magpie: rules.magpie })).toBe("")
  // a pack with no command or no categories is no rule pack, and beside a
  // privacy model it still decides: magpie lists such a package as a provider
  expect(kindOf({ magpie: { privacyRules: { command: "bin/detect", categories: [] } } })).toBe("")
  expect(kindOf({ magpie: { privacyRules: { categories: cat } } })).toBe("")
  expect(kindOf({ magpie: { privacyRules: 7 } })).toBe("")
  expect(kindOf({ magpie: { privacyModels: { command: "bin/detect" }, privacyRules: { command: " " } } })).toBe("")
  expect(kindOf({ magpie: { privacyModels: { command: "bin/detect" }, privacyRules: null } })).toBe("privacy")
})

// as magpie's pluginDir reads it (internal/plugin/github_dir_test.go TestPluginDir)
test("magpie-plugin.json names a folder inside the repository (#2727)", () => {
  const good = {
    "extensions/magpie": "extensions/magpie",
    "extensions/magpie/": "extensions/magpie",
    "extensions/magpie/package.json": "extensions/magpie",
    " ./a/./b ": "a/b",
    "a/../b": "b",
    "@scope/pkg+x_y-z.1": "@scope/pkg+x_y-z.1",
    ".": "",
    "package.json": "",
  }
  for (const [path, want] of Object.entries(good)) expect(dirOf({ path })).toBe(want)
  for (const path of ["", "/etc", "..", "../x", "a/../../x", "a b", "a\\b", "a?b", "a#b", "a%2fb", "a".repeat(201), 1, null]) expect(dirOf({ path })).toBeNull()
  for (const said of [{}, [], null, "x", 1]) expect(dirOf(said)).toBeNull()
})

test("a tool plugin with a host module uses its declared keyword", () => {
  expect(kindOf({ main: "index.js", keywords: ["magpie-tools"] })).toBe("tools")
  expect(kindOf({ main: "index.js", keywords: [" MAGPIE-TOOLS "] })).toBe("tools")
  expect(kindOf({ main: "index.js" })).toBe("")
  expect(kindOf({ keywords: ["magpie-tools"] })).toBe("")
  expect(kindOf({ main: "index.js", keywords: ["magpie-tools"], magpie: { agent: "agent.js" } })).toBe("agent")
})
