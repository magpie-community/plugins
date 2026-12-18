import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import * as pluginEntry from "./index.mjs"
import { ensureMountUnderLimit } from "./lib/cache-guard.mjs"
import { parseTrailingJson } from "./lib/helper-rpc.mjs"
import { routeIntent } from "./lib/router.mjs"
import { DEFAULT_ROUTING_SWITCHES } from "./lib/routing-config.mjs"
import { buildProfiledBrief } from "./lib/runtime.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = __dirname
const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"))

function createMockHelperScript(dir, { slowMs = 0 } = {}) {
  const isWin = process.platform === "win32"
  const scriptPath = path.join(dir, isWin ? "mock-helper.cmd" : "mock-helper.sh")
  const nodeScript = path.join(dir, "mock-helper.mjs")
  writeFileSync(
    nodeScript,
    `import fs from "node:fs"
import path from "node:path"
const args = process.argv.slice(2)
const cmd = args[0] || ""
if (cmd === "check") {
  console.log(JSON.stringify({ ok: true, running: true, trusted: true, active_user: "testuser", connected_folders: [process.env.MOCK_MOUNT_DIR || process.cwd()] }))
  process.exit(0)
}
if (cmd === "resolve-mount") {
  console.log(JSON.stringify({ ok: true, folder_mode: "connected", mount_dir: process.env.MOCK_MOUNT_DIR || process.cwd(), active_user_alias: "testuser" }))
  process.exit(0)
}
if (cmd === "list-conversations") {
  console.log(JSON.stringify({ ok: true, conversations: [] }))
  process.exit(0)
}
if (cmd === "new-chat") {
  console.log(JSON.stringify({ ok: true, conv_id: "sidebar.conversation.mock_001" }))
  process.exit(0)
}
if (cmd === "send" || cmd === "followup" || cmd === "dispatch") {
  const dirIdx = args.indexOf("--dir")
  const workDir = dirIdx >= 0 ? args[dirIdx + 1] : (process.env.MOCK_MOUNT_DIR || process.cwd())
  const textIdx = args.indexOf("--text")
  const promptIdx = args.indexOf("--prompt")
  const brief = textIdx >= 0 ? args[textIdx + 1] : (promptIdx >= 0 ? args[promptIdx + 1] : "")
  const m = brief.match(/\\.gemini-task[\\\\/]([^\\s"'\\\\/]+)[\\\\/]result\\.md/)
  const outPath = m ? path.join(workDir, ".gemini-task", m[1], "result.md") : path.join(workDir, ".gemini-task", "mock-run", "result.md")
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  setTimeout(() => {
    fs.writeFileSync(outPath, "状态: ok\\n结论: MOCK_DELIVERABLE_OK\\nDONE\\n", "utf8")
    console.log(JSON.stringify({ ok: true, conv_id: "sidebar.conversation.mock_001", result_path: outPath }))
  }, ${slowMs})
} else if (cmd === "unpause" || cmd === "dismiss-backup") {
  console.log(JSON.stringify({ ok: true, unpaused: true }))
} else {
  console.log(JSON.stringify({ ok: true, cmd }))
}
`,
    "utf8"
  )
  if (isWin) {
    writeFileSync(scriptPath, `@echo off\r\n"${process.execPath}" "${nodeScript}" %*\r\n`, "utf8")
  } else {
    writeFileSync(scriptPath, `#!/bin/sh\nexec "${process.execPath}" "${nodeScript}" "$@"\n`, "utf8")
    chmodSync(scriptPath, 0o755)
  }
  return scriptPath
}

test("Plugin entry exports only factory functions and exposes exact 10 MCP tools", async () => {
  for (const [k, v] of Object.entries(pluginEntry)) {
    assert.equal(typeof v, "function", `export '${k}' must be a function`)
  }
  const hooks = await pluginEntry.GeminiDesktopPlugin({ directory: PKG_ROOT })
  assert.ok(hooks && hooks.tool && typeof hooks.tool === "object")
  const names = Object.keys(hooks.tool).sort()
  assert.deepEqual(names, [
    "auto",
    "collect",
    "config",
    "dispatch",
    "dispatch_async",
    "doctor",
    "guide",
    "heal",
    "stats",
    "status",
  ])
  for (const [name, def] of Object.entries(hooks.tool)) {
    assert.equal(typeof def.description, "string", `${name} must have description`)
    assert.equal(typeof def.execute, "function", `${name} must have execute()`)
    assert.equal(def.args?.type, "object", `${name} must have JSON schema object args`)
  }
})

test("Security & scope contract: zero self-update, zero agent-config writes, zero runtime compilation, zero install scripts", () => {
  assert.equal(existsSync(path.join(PKG_ROOT, "install.sh")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "install.ps1")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "core")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "bin")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "lib", "updater.mjs")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "lib", "client-wire.mjs")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "lib", "onboarding.mjs")), false)
  assert.equal(existsSync(path.join(PKG_ROOT, "lib", "daemon-client.mjs")), false)

  const forbidden = [
    /raw\.githubusercontent\.com/,
    /git\s+pull/,
    /npm\s+install\s+-g/,
    /\bswiftc\b/,
    /\bcsc\.exe\b/,
    /\.claude\.json/,
    /claude_desktop_config\.json/,
    /cordis\.patch\.yml/,
    /\/Users\/[A-Za-z0-9_-]+\//,
    /\/Volumes\/work\/antigravity/,
  ]

  const walk = (dir) => {
    const out = []
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) out.push(...walk(full))
      else out.push(full)
    }
    return out
  }

  for (const full of walk(PKG_ROOT)) {
    const rel = path.relative(PKG_ROOT, full)
    if (rel === "gemini-desktop.test.mjs") continue
    if (!/\.(mjs|js|json|html|svg)$/i.test(rel)) continue
    const txt = readFileSync(full, "utf8")
    for (const rx of forbidden) {
      assert.equal(rx.test(txt), false, `${rel} must not match forbidden pattern ${rx}`)
    }
  }

  // Verify package.json icon stays synced with page/icon.svg (CRLF normalized)
  const storeIcon = String(pkg.magpie?.icon || "")
  assert.ok(storeIcon.startsWith("data:image/svg+xml;base64,"))
  const decoded = Buffer.from(storeIcon.replace("data:image/svg+xml;base64,", ""), "base64")
    .toString("utf8")
    .replace(/\r\n/g, "\n")
  const disk = readFileSync(path.join(PKG_ROOT, "page", "icon.svg"), "utf8").replace(/\r\n/g, "\n")
  assert.equal(decoded, disk)
})

test("Each of the 10 MCP tools executes cleanly and enforces its contract", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "mgd-tools-test-"))
  const stateDir = path.join(tmp, "state")
  const workDir = path.join(tmp, "workspace")
  const cfgFile = path.join(tmp, "routing_config.json")
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  const mockHelper = createMockHelperScript(tmp, { slowMs: 50 })
  const prevEnv = {
    GEMINI_APP_RUN_STATE_DIR: process.env.GEMINI_APP_RUN_STATE_DIR,
    GEMINI_DESKTOP_HELPER_BIN: process.env.GEMINI_DESKTOP_HELPER_BIN,
    MAGPIE_GEMINI_ROUTING_CONFIG: process.env.MAGPIE_GEMINI_ROUTING_CONFIG,
    MOCK_MOUNT_DIR: process.env.MOCK_MOUNT_DIR,
  }
  process.env.GEMINI_APP_RUN_STATE_DIR = stateDir
  process.env.GEMINI_DESKTOP_HELPER_BIN = mockHelper
  process.env.MAGPIE_GEMINI_ROUTING_CONFIG = cfgFile
  process.env.MOCK_MOUNT_DIR = workDir

  try {
    const { tool } = await pluginEntry.GeminiDesktopPlugin({ directory: workDir })

    // 1. guide
    const guideRes = JSON.parse(await tool.guide.execute({}))
    assert.equal(guideRes.ok, true)
    assert.equal(guideRes.examples.length, 5)

    // 2. config (default youtube=false, toggle to true, verify persistence)
    const cfg0 = JSON.parse(await tool.config.execute({}))
    assert.deepEqual(cfg0.switches, DEFAULT_ROUTING_SWITCHES)
    assert.equal(cfg0.switches.youtube, false)
    const cfg1 = JSON.parse(await tool.config.execute({ youtube: true }))
    assert.equal(cfg1.switches.youtube, true)
    const cfg2 = JSON.parse(await tool.config.execute({ youtube: false }))
    assert.equal(cfg2.switches.youtube, false)

    // 3. doctor (read-only)
    const doc = JSON.parse(await tool.doctor.execute({}))
    assert.equal(doc.helper_ready, true)
    assert.equal(doc.runtime, "pure-node-oneshot")
    assert.deepEqual(doc.connected_folders, [workDir])

    // 4. status
    const st = JSON.parse(await tool.status.execute({}))
    assert.equal(st.ok, true)
    assert.equal(st.helper_ready, true)
    assert.equal(st.active_user, "testuser")

    // 5. auto (dry_run routing + switch_disabled guard for youtube + portrait image match)
    const autoDry = JSON.parse(await tool.auto.execute({ text: "帮我画个美女", dry_run: true }))
    assert.equal(autoDry.routing.profile, "image")
    assert.equal(autoDry.routing.action, "dispatch")
    const autoYtBlocked = JSON.parse(await tool.auto.execute({ text: "总结这个视频 https://youtu.be/dQw4w9WgXcQ" }))
    assert.equal(autoYtBlocked.blocked_by_switch, true)
    assert.equal(autoYtBlocked.capability, "youtube")

    // 6. dispatch_async + 7. collect
    const asyncJob = JSON.parse(await tool.dispatch_async.execute({ dir: workDir, brief_text: "Write unit tests", profile: "code" }))
    assert.equal(asyncJob.ok, true)
    assert.ok(asyncJob.job_id.startsWith("mgd-"))
    const collected = JSON.parse(await tool.collect.execute({ job_id: asyncJob.job_id, wait_sec: 10 }))
    assert.equal(collected.status, "done")
    assert.equal(collected.ok, true)
    assert.ok(collected.result.includes("MOCK_DELIVERABLE_OK"))

    // 8. dispatch (35s MCP shield fast-path completion)
    const syncRes = JSON.parse(await tool.dispatch.execute({ dir: workDir, brief_text: "Audit security", profile: "audit" }))
    assert.equal(syncRes.ok, true)
    assert.equal(syncRes.status, "done")

    // 9. stats
    const statsRes = JSON.parse(await tool.stats.execute({ days: 7 }))
    assert.equal(statsRes.ok, true)
    assert.ok(statsRes.total_jobs >= 2)
    assert.equal(statsRes.succeeded_jobs, statsRes.total_jobs)

    // 10. heal + cache-guard
    const healRes = JSON.parse(await tool.heal.execute({ dir: workDir, force_cache: true, unpause: true }))
    assert.equal(typeof healRes.ok, "boolean")
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(tmp, { recursive: true, force: true })
  }
})

test("parseTrailingJson, buildProfiledBrief, routeIntent, and cache-guard edge cases", () => {
  assert.deepEqual(parseTrailingJson('noise line\n{"ok":true,"n":1}\n'), { ok: true, n: 1 })
  const brief = buildProfiledBrief("Draw a cover", { profile: "image", dir: PKG_ROOT, heavy: true })
  assert.ok(brief.startsWith("[重] "))
  assert.ok(brief.includes("TASTE-IMAGE.md"))
  assert.ok(brief.includes("PROTOCOL.md"))

  assert.equal(routeIntent("mgd-20261217185835-6b351f").action, "collect")
  assert.equal(routeIntent("帮我画个美女", { switches: DEFAULT_ROUTING_SWITCHES }).profile, "image")
  assert.equal(routeIntent("用 Google 搜索最新 Node.js LTS", { switches: DEFAULT_ROUTING_SWITCHES }).profile, "search")

  const tmp = mkdtempSync(path.join(os.tmpdir(), "mgd-cache-"))
  try {
    const res = ensureMountUnderLimit(tmp, { dryRun: true, force: true, stateDir: path.join(tmp, "st") })
    assert.equal(res.ok, true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
