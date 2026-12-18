import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  applyFix,
  getSectionValue,
  getTopValue,
  inferGateway,
  inspectConfig,
  listBackups,
  revertLatest,
} from "./lib/fix.mjs"

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-history-fix-"))
  const config = `model_provider = "magpie"
model = "codearts/test"
openai_base_url = "http://127.0.0.1:4567/backend-api/codex"

[model_providers.magpie]
base_url = "http://127.0.0.1:4567/v1"

[mcp_servers.magpie]
url = "http://127.0.0.1:4567/mcp"
startup_timeout_sec = 50

[mcp_servers.playwright]
command = "npx"
args = ["-y", "@playwright/mcp@latest"]
`
  const file = path.join(home, "config.toml")
  fs.writeFileSync(file, config)
  return { home, file, config }
}

test("parses top-level and section values", () => {
  const { config } = fixture()
  expect(getTopValue(config, "model_provider")).toBe("magpie")
  expect(getSectionValue(config, "mcp_servers.magpie", "startup_timeout_sec")).toBe(50)
})

test("infers the local gateway and its chatgpt base", () => {
  const { config } = fixture()
  expect(inferGateway(config)).toEqual({
    origin: "http://127.0.0.1:4567",
    chatgptBaseUrl: "http://127.0.0.1:4567/backend-api/",
    source: "http://127.0.0.1:4567/backend-api/codex",
  })
})

test("inspects, applies and is idempotent", () => {
  const { home } = fixture()
  const before = inspectConfig({ codexHome: home })
  expect(before.applicable).toBe(true)
  expect(before.needsFix).toBe(true)
  expect(before.issues.some((issue) => issue.key === "chatgpt_base_url")).toBe(true)

  const applied = applyFix({ codexHome: home })
  expect(applied.applied).toBe(true)
  expect(applied.needsFix).toBe(false)
  const text = fs.readFileSync(path.join(home, "config.toml"), "utf8")
  expect(getTopValue(text, "chatgpt_base_url")).toBe("http://127.0.0.1:4567/backend-api/")
  expect(getSectionValue(text, "features", "apps")).toBe(false)
  expect(getSectionValue(text, "features", "remote_plugin")).toBe(false)
  expect(getSectionValue(text, "mcp_servers.magpie", "startup_timeout_sec")).toBe(15)
  expect(getSectionValue(text, "mcp_servers.playwright", "startup_timeout_sec")).toBe(15)
  expect(listBackups({ codexHome: home }).length).toBe(1)
  expect(inspectConfig({ codexHome: home }).latestBackup).toBeTruthy()

  const again = applyFix({ codexHome: home })
  expect(again.already).toBe(true)
  expect(listBackups({ codexHome: home }).length).toBe(1)
})

test("restores the latest backup", () => {
  const { home, file, config } = fixture()
  applyFix({ codexHome: home })
  const restored = revertLatest({ codexHome: home })
  expect(restored.reverted).toBe(true)
  expect(fs.readFileSync(file, "utf8")).toBe(config)
})

test("does nothing outside a magpie config", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-history-fix-"))
  fs.writeFileSync(path.join(home, "config.toml"), 'model_provider = "openai"\nmodel = "gpt-5"\n')
  const result = applyFix({ codexHome: home })
  expect(result.applicable).toBe(false)
  expect(result.applied).toBe(false)
})

test("onRequest is a pass-through", async () => {
  process.env.MAGPIE_CODEX_FIX_NO_AUTORUN = "1"
  const hooks = await import(`./hooks.mjs?test=${Date.now()}`)
  const reports = []
  const result = await hooks.onRequest({}, { report: (code) => reports.push(code) })
  expect(result).toBeUndefined()
  expect(reports).toEqual(["skipped"])
})
