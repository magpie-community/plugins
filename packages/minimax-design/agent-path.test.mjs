import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { mediaPaths, prepareAgentPath } from "./media-sync.mjs"

test("macOS plugin starts before Design creates a configuration", { skip: process.platform !== "darwin" }, (context) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "design-startup-"))
  context.after(() => fs.rmSync(home, { recursive: true, force: true }))
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict"
    import plugin from "./index.mjs"
    const { tool } = await plugin({})
    assert.equal(tool.status.execute().path, "not_initialized")
    await assert.rejects(tool.sd_draft.execute({}), /尚未初始化/)
  `], { cwd: new URL(".", import.meta.url), env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home } })
})

for (const platform of ["darwin", "win32"]) {
  test(`${platform} shared entry edits native files and preserves existing configuration`, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "design-agent-path-"))
    try {
      const paths = mediaPaths(home, platform, path.join(home, "Roaming"))
      const entry = path.join(home, ".minimax-design")
      assert.equal(prepareAgentPath(paths, home), false)
      assert.equal(fs.existsSync(entry), false)
      fs.mkdirSync(path.dirname(paths.control), { recursive: true })
      fs.writeFileSync(paths.control, '{"theme":"original"}')
      assert.equal(prepareAgentPath(paths, home), true)
      assert.equal(prepareAgentPath(paths, home), true)
      assert.equal(fs.readFileSync(path.join(entry, "hub-config.json"), "utf8"), '{"theme":"original"}')
      const replacement = path.join(entry, "hub-config.json.tmp")
      fs.writeFileSync(replacement, '{"theme":"updated"}')
      fs.renameSync(replacement, path.join(entry, "hub-config.json"))
      assert.equal(fs.readFileSync(paths.control, "utf8"), '{"theme":"updated"}')
      const mcp = path.join(entry, "ai-runtime/config-home/opencode/opencode.json")
      fs.mkdirSync(path.dirname(mcp), { recursive: true })
      fs.writeFileSync(mcp, '{"mcp":{}}')
      assert.equal(fs.readFileSync(path.join(path.dirname(paths.control),
        "ai-runtime/config-home/opencode/opencode.json"), "utf8"), '{"mcp":{}}')
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
}

test("an occupied shared entry is never replaced", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "design-agent-collision-"))
  try {
    const paths = mediaPaths(home, "darwin")
    fs.mkdirSync(path.dirname(paths.control), { recursive: true })
    fs.writeFileSync(paths.control, "{}")
    const entry = path.join(home, ".minimax-design")
    fs.mkdirSync(entry)
    fs.writeFileSync(path.join(entry, "keep"), "original")
    assert.throws(() => prepareAgentPath(paths, home), /occupied/)
    assert.equal(fs.readFileSync(path.join(entry, "keep"), "utf8"), "original")
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test("macOS binds one initialized edition and never redirects an existing binding", { skip: process.platform === "win32" }, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "design-editions-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, "Library/Application Support/@hilo")
  const domestic = path.join(root, "desktop/hub-config.json")
  const global = path.join(root, "MiniMax Hub Global/hub-config-global.json")
  const select = (edition) => mediaPaths(home, "darwin", undefined, edition)
  const entry = path.join(home, ".minimax-design/hub-config.json")
  fs.mkdirSync(path.dirname(domestic), { recursive: true }) // Global also creates this empty folder.
  assert.equal(prepareAgentPath(select(), home), false)
  fs.mkdirSync(path.dirname(global))
  fs.writeFileSync(global, '{"edition":"global"}')
  assert.equal(select().control, global)
  assert.equal(prepareAgentPath(select("domestic"), home), false)
  fs.writeFileSync(domestic, '{"edition":"domestic"}')
  assert.throws(() => select(), /domestic or global/)
  assert.equal(fs.existsSync(path.dirname(entry)), false)
  assert.equal(select("domestic").control, domestic)
  assert.equal(prepareAgentPath(select("global"), home), true)
  assert.equal(fs.realpathSync(entry), fs.realpathSync(global))
  assert.equal(prepareAgentPath(select(), home), true)
  assert.throws(() => prepareAgentPath(select("domestic"), home), /occupied/)
  fs.writeFileSync(`${global}.tmp`, '{"edition":"updated"}')
  fs.renameSync(`${global}.tmp`, global)
  assert.equal(fs.readFileSync(entry, "utf8"), '{"edition":"updated"}')
  assert.equal(fs.readFileSync(domestic, "utf8"), '{"edition":"domestic"}')
})

test("an occupied filename in the Global data directory is not adopted", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "design-global-collision-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const paths = mediaPaths(home, "darwin", undefined, "global")
  const alias = path.join(path.dirname(paths.control), "hub-config.json")
  fs.mkdirSync(path.dirname(alias), { recursive: true })
  fs.writeFileSync(paths.control, "{}")
  fs.writeFileSync(alias, "existing")
  assert.throws(() => prepareAgentPath(paths, home), /occupied/)
  assert.equal(fs.readFileSync(alias, "utf8"), "existing")
  assert.equal(fs.existsSync(path.dirname(paths.agentControl)), false)
})
