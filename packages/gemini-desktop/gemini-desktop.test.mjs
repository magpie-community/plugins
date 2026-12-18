import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  buildProfiledBrief,
  collectJobs,
  CORE_DIR,
  dispatchAsync,
  dispatchSync,
  getPoolStatus,
  getStats,
  parseTrailingJson,
  PKG_ROOT,
  runDoctor,
  upsertJobRecord,
} from "./lib/runtime.mjs"
import { ensureMountUnderLimit } from "./lib/cache-guard.mjs"
import { isInteractiveDesktopEnv, planOnboardingActions } from "./lib/onboarding.mjs"
import { inferProfileAndHeavy, routeIntent } from "./lib/router.mjs"
import { DEFAULT_ROUTING_SWITCHES, loadRoutingConfig, updateRoutingConfig } from "./lib/routing-config.mjs"
import { detectInstalledClients, resolveMagpieMcpUrl, RULE_START, SLASH_MARKER, wireClients } from "./lib/client-wire.mjs"
import { buildGuidePayload, formatCliQuickstartBanner, QUICKSTART_EXAMPLES } from "./lib/quickstart.mjs"
import { compareSemver, evaluateUpdateState, getCachedUpdateNotice, writeUpdateCache } from "./lib/updater.mjs"
import { runSmokeTest } from "./lib/smoke.mjs"
import { reapDeadPoolLeases, selectPoolCandidates, selectRetiredToDelete } from "./lib/pool-heal.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = __dirname
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"))

test("Magpie check.mjs contract: main exports ONLY plugin functions and valid tools", async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, pkg.main)).href)
  const entries = Object.entries(mod)
  assert.ok(entries.length >= 1, "main must export at least one plugin function")

  // OpenCode 1.x rejects non-function exports on main
  for (const [k, v] of entries) {
    assert.equal(typeof v, "function", `main export ${k} must be a function for OpenCode 1.x compatibility`)
  }

  const scratch = mkdtempSync(path.join(os.tmpdir(), "magpie-check-"))
  try {
    const client = {
      app: { log: async () => {} },
      auth: { set: async () => {} },
      tui: { showToast: async () => {} },
      config: { get: async () => ({ data: {} }) },
    }
    const hooks = await mod.GeminiDesktopTools({ client, directory: scratch, worktree: scratch, project: {} })
    assert.ok(hooks && typeof hooks === "object", "plugin must return hooks object")
    assert.equal(hooks.auth, undefined, "tools-only non-proxy plugin must NOT declare auth/provider")
    assert.ok(hooks.tool && typeof hooks.tool === "object", "plugin must expose hooks.tool")

    const toolEntries = Object.entries(hooks.tool)
    assert.equal(toolEntries.length, 14, "expected 14 MCP tools")
    for (const [name, def] of toolEntries) {
      assert.match(name, /^[A-Za-z0-9_-]{1,48}$/, `invalid tool name: ${name}`)
      assert.equal(typeof def.description, "string", `${name}: missing description`)
      assert.ok(def.description.trim().length > 10, `${name}: description too short`)
      assert.ok(def.args && typeof def.args === "object", `${name}: missing JSON Schema args`)
      assert.equal(typeof def.execute, "function", `${name}: missing execute()`)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test("Magpie page, icon & Stranger-Ready 6-piece contracts", () => {
  const pg = pkg.magpie?.page
  assert.ok(pg && pg.file && pg.icon, "magpie.page file and icon must be declared")
  const pageDir = path.posix.dirname(path.posix.normalize(pg.file))
  const iconNorm = path.posix.normalize(pg.icon)
  assert.ok(iconNorm.startsWith(pageDir + "/"), `page icon ${pg.icon} must live inside ${pageDir}/`)
  assert.ok(existsSync(path.join(ROOT, pg.file)), `missing ${pg.file}`)
  assert.ok(existsSync(path.join(ROOT, pg.icon)), `missing ${pg.icon}`)

  // Magpie store card avatar (magpie.icon) must match page/icon.svg
  const storeIcon = String(pkg.magpie?.icon || "")
  assert.ok(storeIcon.startsWith("data:image/svg+xml;base64,"), "pkg.magpie.icon must be an inline SVG data URI")
  const decodedSvg = Buffer.from(storeIcon.replace("data:image/svg+xml;base64,", ""), "base64").toString("utf8").replace(/\r\n/g, "\n")
  const diskSvg = readFileSync(path.join(ROOT, pg.icon), "utf8").replace(/\r\n/g, "\n")
  assert.equal(decodedSvg, diskSvg, "pkg.magpie.icon must stay synced with page/icon.svg")

  // Installers + VERSION + README visual assets
  assert.ok(existsSync(path.join(ROOT, "install.sh")), "missing macOS install.sh")
  assert.ok(existsSync(path.join(ROOT, "install.ps1")), "missing Windows install.ps1")
  assert.equal(readFileSync(path.join(ROOT, "VERSION"), "utf8").trim(), pkg.version, "VERSION must match package.json version")

  const readmeZh = readFileSync(path.join(ROOT, "README.md"), "utf8")
  const readmeEn = readFileSync(path.join(ROOT, "README.en.md"), "utf8")
  assert.ok(readmeZh.includes("docs/assets/hero.png") && readmeZh.includes("docs/assets/icon.png"))
  assert.ok(readmeEn.includes("docs/assets/hero.png") && readmeEn.includes("docs/assets/icon.png"))

  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("page"), "package.json files must include page")
  assert.ok(pkg.files.includes("index.mjs"), "package.json files must include index.mjs")
  assert.ok(pkg.files.includes("core"), "package.json files must include core")
  assert.ok(pkg.files.includes("VERSION") && pkg.files.includes("install.sh") && pkg.files.includes("install.ps1"))
})

test("Magpie registry.mjs contract: registry.json entry passes registryProblems rules", () => {
  const regPath = path.resolve(ROOT, "..", "..", "registry.json")
  const reg = JSON.parse(readFileSync(regPath, "utf8"))
  const entry = (reg.plugins || []).find((p) => p.package === pkg.name)
  assert.ok(entry, `registry.json must list ${pkg.name}`)
  const allowedFields = ["package", "name", "icon", "providers", "community", "replaces", "kind", "summary"]
  const allowedKinds = ["middleware", "hooks", "agent", "tools", "page", "privacy"]

  for (const k of Object.keys(entry)) {
    assert.ok(allowedFields.includes(k), `unknown registry field: ${k}`)
  }
  assert.equal(entry.package, pkg.name)
  assert.match(entry.package, /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/)
  assert.equal(entry.kind, "tools")
  assert.ok(allowedKinds.includes(entry.kind))
  assert.equal(entry.community, true)
  assert.equal(entry.providers, undefined, "kind=tools entry must not claim provider IDs")
  assert.ok(typeof entry.summary?.en === "string" && entry.summary.en.trim().length > 40)
  assert.ok(typeof entry.summary?.zh === "string" && entry.summary.zh.trim().length > 40)
})

test(".ga-brain profile pointer injection and [重] heavy prefix", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "mgd-brain-"))
  try {
    mkdirSync(path.join(tmp, ".ga-brain"), { recursive: true })
    writeFileSync(path.join(tmp, ".ga-brain", "TASTE-IMAGE.md"), "# custom image taste\n", "utf8")
    writeFileSync(path.join(tmp, ".ga-brain", "PROTOCOL.md"), "# protocol\n", "utf8")
    const nested = path.join(tmp, "sub", "app")
    mkdirSync(nested, { recursive: true })

    const out = buildProfiledBrief("Render 2K diagram", { profile: "image", dir: nested, heavy: true })
    assert.ok(out.startsWith("[重]"), "heavy=true must prepend [重]")
    assert.ok(out.includes("TASTE-IMAGE.md"), "must inject workspace TASTE-IMAGE.md pointer")
    assert.ok(out.includes("PROTOCOL.md"), "must inject workspace PROTOCOL.md pointer")
    assert.ok(out.includes("Render 2K diagram"))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test("Zero-Python native runtime & pure-Node 100k cache guard pruning/protection", () => {
  const coreFiles = readdirSync(CORE_DIR).sort()
  assert.deepEqual(coreFiles, ["ax_helper.swift", "uia_helper.cs"], "core/ must contain ONLY native Swift & C# sources (zero Python)")

  const scratch = mkdtempSync(path.join(os.tmpdir(), "mgd-cache-"))
  const stateDir = path.join(scratch, "state")
  const mountDir = path.join(scratch, "mount")
  const oldProj = path.join(mountDir, "old-proj")
  const activeProj = path.join(mountDir, "active-proj")
  const keepProj = path.join(mountDir, "keep-proj")
  mkdirSync(path.join(oldProj, "node_modules"), { recursive: true })
  mkdirSync(path.join(activeProj, "node_modules"), { recursive: true })
  mkdirSync(path.join(keepProj, "node_modules"), { recursive: true })
  writeFileSync(path.join(oldProj, "package.json"), "{}\n")
  writeFileSync(path.join(activeProj, "package.json"), "{}\n")
  writeFileSync(path.join(keepProj, "package.json"), "{}\n")
  writeFileSync(path.join(keepProj, ".keep-cache"), "")

  const oldDate = new Date(Date.now() - 10 * 86400 * 1000)
  for (let i = 0; i < 60; i += 1) {
    const f1 = path.join(oldProj, "node_modules", `f${i}.js`)
    const f2 = path.join(activeProj, "node_modules", `f${i}.js`)
    const f3 = path.join(keepProj, "node_modules", `f${i}.js`)
    writeFileSync(f1, "x")
    writeFileSync(f2, "x")
    writeFileSync(f3, "x")
    utimesSync(f1, oldDate, oldDate)
    utimesSync(f3, oldDate, oldDate)
  }
  utimesSync(path.join(oldProj, "package.json"), oldDate, oldDate)
  utimesSync(path.join(oldProj, "node_modules"), oldDate, oldDate)

  try {
    const res = ensureMountUnderLimit(mountDir, {
      activeDir: activeProj,
      mounts: [mountDir],
      highWater: 100,
      lowWater: 80,
      forceScan: true,
      checkProcesses: false,
      stateDir,
    })
    assert.equal(res.action, "pruned")
    assert.equal(existsSync(path.join(oldProj, "node_modules")), false, "oldest inactive node_modules must be pruned")
    assert.equal(existsSync(path.join(oldProj, "package.json")), true, "source/manifest files must NEVER be pruned")
    assert.equal(existsSync(path.join(activeProj, "node_modules")), true, "active workspace must be protected")
    assert.equal(existsSync(path.join(keepProj, "node_modules")), true, ".keep-cache marker must be protected")
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test("CLI --help, stats, and doctor tool execute cleanly without throwing", async () => {
  const cli = path.join(ROOT, "bin", "magpie-gemini-desktop.mjs")
  const helpOut = execFileSync(process.execPath, [cli, "--help"], { encoding: "utf8", timeout: 10000 })
  assert.ok(helpOut.includes("magpie-gemini-desktop"))

  const docRes = await runDoctor({ compile: false })
  assert.equal(typeof docRes.ok, "boolean")
  assert.equal(typeof docRes.helper_bin, "string")

  const mod = await import(pathToFileURL(path.join(ROOT, "index.mjs")).href)
  const { tool } = await mod.GeminiDesktopTools({ directory: ROOT })
  const statsJson = JSON.parse(await tool.stats.execute({ days: 7 }))
  assert.equal(typeof statsJson.total_jobs, "number")
})

test("parseTrailingJson handles nested, multiline, prefixed, and trailing-noise JSON", () => {
  assert.deepEqual(parseTrailingJson('{"a": 1}'), { a: 1 })
  assert.deepEqual(
    parseTrailingJson('warning: something happened\n{"ok": true, "nested": {"x": 1, "y": [2, 3]}}'),
    { ok: true, nested: { x: 1, y: [2, 3] } }
  )
  assert.deepEqual(
    parseTrailingJson('noise {not json}\n{\n  "ok": true,\n  "inner": {\n    "k": "v"\n  }\n}\ntrailing text'),
    { ok: true, inner: { k: "v" } }
  )
  assert.deepEqual(parseTrailingJson('{"old": 1}\n{"new": {"v": 2}}'), { new: { v: 2 } })
  assert.equal(parseTrailingJson("plain non-json text"), null)
})

test("getStats accurately reads cache_cleanup.jsonl and auto_heal.jsonl field schemas and epoch timestamps", async () => {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), "mgd-stats-state-"))
  const prevStateDir = process.env.GEMINI_APP_RUN_STATE_DIR
  process.env.GEMINI_APP_RUN_STATE_DIR = stateDir
  try {
    const nowSec = Math.floor(Date.now() / 1000)
    const oldSec = nowSec - 15 * 86400

    // Match exact schema written by core/cache_cleaner.py (ts epoch sec, files_freed, bytes_freed)
    writeFileSync(
      path.join(stateDir, "cache_cleanup.jsonl"),
      [
        JSON.stringify({ ts: oldSec, iso: "2020-01-01T00:00:00", files_freed: 9999, bytes_freed: 100 * 1048576 }),
        JSON.stringify({ ts: nowSec - 60, iso: new Date().toISOString(), files_freed: 1234, bytes_freed: 5242880 }),
      ].join("\n") + "\n",
      "utf8"
    )

    // Match exact schema written by core/auto_heal.py (ts epoch sec, actions array)
    writeFileSync(
      path.join(stateDir, "auto_heal.jsonl"),
      [
        JSON.stringify({ ts: oldSec, actions: ["reaped_dead_leases:1"] }),
        JSON.stringify({ ts: nowSec - 120, actions: ["reaped_dead_leases:2", "pruned_old_caches:1234_files"] }),
        JSON.stringify({ ts: nowSec - 30, actions: [] }),
      ].join("\n") + "\n",
      "utf8"
    )

    writeFileSync(
      path.join(stateDir, "magpie_metrics.jsonl"),
      JSON.stringify({
        ts: new Date().toISOString(),
        ok: true,
        label: "unit-test",
        duration_sec: 12.5,
        saved_tokens_est: 4200,
      }) + "\n",
      "utf8"
    )

    const stats = await getStats(7)
    assert.equal(stats.total_jobs, 1)
    assert.equal(stats.ok_jobs, 1)
    assert.equal(stats.saved_tokens_est, 4200)
    assert.equal(stats.cache_freed_files, 1234, "must read files_freed and filter out >7d epoch timestamps")
    assert.equal(stats.cache_freed_mb, 5, "must convert bytes_freed to MB")
    assert.equal(stats.heal_runs, 2, "must filter out >7d auto_heal epoch timestamps")
    assert.equal(stats.heal_recovered, 1, "must count non-empty actions arrays as recovered")
  } finally {
    if (prevStateDir === undefined) delete process.env.GEMINI_APP_RUN_STATE_DIR
    else process.env.GEMINI_APP_RUN_STATE_DIR = prevStateDir
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("pool-status --json returns structured JSON and dispatchSync/dispatchAsync work end-to-end with mock helper", async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mgd-e2e-"))
  const stateDir = path.join(scratch, "state")
  const workDir = path.join(scratch, "workspace")
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  const mockHelper = path.join(scratch, "mock-helper.mjs")
  writeFileSync(
    mockHelper,
    `import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const args = process.argv.slice(2)
const cmd = args[0] || ""
const getArg = (flag) => {
  const idx = args.indexOf(flag)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : ""
}

if (cmd === "resolve-mount") {
  const d = getArg("--dir")
  console.log(JSON.stringify({ ok: true, folder_mode: "exact", mount_dir: d, connected_folders: [d], active_user_alias: "user1" }))
} else if (cmd === "dispatch") {
  const d = getArg("--dir")
  let prompt = getArg("--prompt")
  if (!prompt) {
    const pf = getArg("--prompt-file")
    if (pf && existsSync(pf)) prompt = readFileSync(pf, "utf8")
  }
  const m = prompt.match(/\\.gemini-task[/\\\\]([^/\\\\\\s]+)[/\\\\]result\\.md/)
  const taskDir = m
    ? path.join(d, ".gemini-task", m[1])
    : path.join(d, ".gemini-task", readdirSync(path.join(d, ".gemini-task")).sort().pop())
  writeFileSync(path.join(taskDir, "result.md"), "状态: ok\\n结论: mock verified\\nDONE\\n", "utf8")
  console.log(JSON.stringify({ ok: true, conv_id: "mock-conv-001", mount_dir: d, folder_mode: "exact", dispatch_mode: "reuse", active_user_alias: "user1" }))
} else if (cmd === "conv-status") {
  console.log(JSON.stringify({ ok: true, conv_found: true, in_progress: false, needs_attention: false }))
} else if (cmd === "check") {
  console.log(JSON.stringify({ ok: true, trusted: true, gemini_running: true, active_user_alias: "user1" }))
} else {
  console.log(JSON.stringify({ ok: true }))
}
`,
    "utf8"
  )

  const prevStateDir = process.env.GEMINI_APP_RUN_STATE_DIR
  const prevHelperBin = process.env.GEMINI_APP_RUN_HELPER_BIN
  process.env.GEMINI_APP_RUN_STATE_DIR = stateDir
  process.env.GEMINI_APP_RUN_HELPER_BIN = mockHelper

  try {
    // 1. Validation checks
    const badBrief = await dispatchSync({ dir: workDir, brief_text: "   " })
    assert.equal(badBrief.ok, false)
    assert.match(badBrief.error, /brief_text/i)

    const badAsync = dispatchAsync({ dir: path.join(scratch, "does-not-exist"), brief_text: "hi" })
    assert.equal(badAsync.ok, false)
    assert.match(badAsync.error, /does not exist/i)

    // 2. Synchronous dispatch end-to-end (validates --brief flag, --json output, result.md read, conv_id)
    const syncRes = await dispatchSync({ dir: workDir, brief_text: "Write mock report", timeout: 2, label: "sync-e2e" })
    assert.equal(syncRes.ok, true, `dispatchSync failed: ${syncRes.error}`)
    assert.equal(syncRes.conv_id, "mock-conv-001")
    assert.ok(syncRes.result.includes("mock verified"))
    assert.ok(existsSync(syncRes.result_path))

    // 3. Structured pool-status --json (1-Task-1-Blank-Sheet: completed 1-turn slot auto-retires)
    const poolStatus = await getPoolStatus()
    assert.equal(poolStatus.pool.ok, true)
    assert.equal(poolStatus.pool.count, 1)
    assert.equal(poolStatus.pool.fresh_count, 0)
    assert.equal(poolStatus.pool.idle_count, 0)
    assert.equal(poolStatus.pool.retired_count, 1)
    assert.equal(poolStatus.pool.busy_count, 0)

    // 4. Async dispatch + collectJobs
    const asyncStart = dispatchAsync({ dir: workDir, brief_text: "Write async mock report", timeout: 2, label: "async-e2e" })
    assert.ok(asyncStart.job_id)
    const collected = await collectJobs({ job_id: asyncStart.job_id, wait_sec: 15 })
    assert.equal(collected.status, "done", `async job did not finish cleanly: ${JSON.stringify(collected)}`)
    assert.equal(collected.ok, true)
    assert.equal(collected.conv_id, "mock-conv-001")
    assert.ok(collected.result.includes("mock verified"))

    // 5. Concurrent-safe upsertJobRecord preserves sibling keys
    upsertJobRecord("lock-test-1", { status: "running", started_at: new Date().toISOString() })
    upsertJobRecord("lock-test-1", { pid: 12345 })
    const listed = await collectJobs({})
    assert.ok(listed.jobs.some((j) => j.job_id === "lock-test-1" && j.pid === 12345 && j.status === "running"))
  } finally {
    if (prevStateDir === undefined) delete process.env.GEMINI_APP_RUN_STATE_DIR
    else process.env.GEMINI_APP_RUN_STATE_DIR = prevStateDir
    if (prevHelperBin === undefined) delete process.env.GEMINI_APP_RUN_HELPER_BIN
    else process.env.GEMINI_APP_RUN_HELPER_BIN = prevHelperBin
    rmSync(scratch, { recursive: true, force: true })
  }
})

test("Onboarding anti-popup CI/test guard and macOS/Windows action planner", () => {
  assert.equal(isInteractiveDesktopEnv({ CI: "true" }, "/tmp", []), false)
  assert.equal(isInteractiveDesktopEnv({ NODE_ENV: "test" }, "/tmp", []), false)
  assert.equal(isInteractiveDesktopEnv({ NODE_TEST_CONTEXT: "child-v8" }, "/tmp", []), false)
  assert.equal(isInteractiveDesktopEnv({}, "/tmp", ["--test"]), false)
  assert.equal(isInteractiveDesktopEnv({ MAGPIE_CHECK: "1" }, "/tmp", []), false)
  assert.equal(isInteractiveDesktopEnv({ MAGPIE_GEMINI_NO_AUTO_ONBOARD: "1" }, "/tmp", []), false)
  assert.equal(isInteractiveDesktopEnv({}, "/tmp/plugins-check-abc123", []), false)

  const macNeedAcc = planOnboardingActions(
    { gemini_desktop_installed: true, gemini_running: true, accessibility_trusted: false, daemon_mode: false, connected_folders: [] },
    { platform: "darwin" }
  )
  assert.ok(macNeedAcc.some((a) => a.id === "open_macos_accessibility"))

  const macViaDaemon = planOnboardingActions(
    { gemini_desktop_installed: true, gemini_running: true, accessibility_trusted: true, daemon_mode: true, connected_folders: ["/work"] },
    { platform: "darwin" }
  )
  assert.equal(macViaDaemon.length, 0)

  const winMissingApp = planOnboardingActions(
    { helper_ready: true, gemini_desktop_installed: false, gemini_running: false, accessibility_trusted: true, connected_folders: [] },
    { platform: "win32" }
  )
  assert.deepEqual(winMissingApp.map((a) => a.id), ["open_gemini_download"])

  const macMissingClt = planOnboardingActions(
    { helper_ready: false, gemini_desktop_installed: true, gemini_running: true, accessibility_trusted: true, connected_folders: ["/work"] },
    { platform: "darwin" }
  )
  assert.deepEqual(macMissingClt.map((a) => a.id), ["install_macos_clt"])

  const winNeedsFolder = planOnboardingActions(
    { helper_ready: true, gemini_desktop_installed: true, gemini_running: false, accessibility_trusted: true, connected_folders: [] },
    { platform: "win32" }
  )
  assert.deepEqual(winNeedsFolder.map((a) => a.id), ["launch_gemini_app", "guide_connect_folder"])
})

test("Intent auto-router classifies image/media/ui/audit/research/code, async/heavy, and meta ops without false positives", () => {
  assert.equal(routeIntent("").action, "overview")
  assert.equal(routeIntent("看看槽位状态").action, "status")
  assert.equal(routeIntent("看下7天战报省了多少额度").action, "stats")
  assert.equal(routeIntent("清理10万文件缓存").action, "heal")
  assert.equal(routeIntent("体检一下环境").action, "doctor")
  assert.equal(routeIntent("一键接线探测客户端").action, "wire")
  assert.equal(routeIntent("job-abc123456").action, "collect")
  assert.equal(routeIntent("job-abc123456").job_id, "job-abc123456")
  assert.equal(routeIntent("mgd-20261217185835-6b351f").action, "collect")
  assert.equal(routeIntent("mgd-20261217185835-6b351f").job_id, "mgd-20261217185835-6b351f")

  const portrait = routeIntent("帮我画个美女")
  assert.equal(portrait.action, "dispatch")
  assert.equal(portrait.profile, "image")

  const img = routeIntent("帮我画一张2K科技感封面图保存到 ./cover.png")
  assert.equal(img.action, "dispatch")
  assert.equal(img.profile, "image")

  const mediaAsync = routeIntent("后台异步帮我生成一首赛博摇滚 BGM 配乐")
  assert.equal(mediaAsync.action, "dispatch_async")
  assert.equal(mediaAsync.profile, "media")

  const auditHeavy = routeIntent("后台彻底做一次全仓安全审计")
  assert.equal(auditHeavy.action, "dispatch_async")
  assert.equal(auditHeavy.profile, "audit")
  assert.equal(auditHeavy.heavy, true)

  const research = routeIntent("调研对比一下市面上主流的 MCP 网关方案")
  assert.equal(research.action, "dispatch")
  assert.equal(research.profile, "research")

  // Guard: coding prompt mentioning "status" and "doctor" must NOT be misrouted to meta-action
  const codeWithMetaWords = routeIntent("帮我写一段测试 status 和 doctor 接口的单元测试")
  assert.equal(codeWithMetaWords.action, "dispatch")
  assert.equal(codeWithMetaWords.profile, "code")

  const inferred = inferProfileAndHeavy("Refactor auth middleware and add unit tests")
  assert.equal(inferred.profile, "code")
  assert.equal(inferred.heavy, false)

  // Video/GIF, Google Search, YouTube, and 5 shared routing switches
  const gifRoute = routeIntent("帮我做一个 16:9 的动态 GIF 动图", { switches: DEFAULT_ROUTING_SWITCHES })
  assert.equal(gifRoute.action, "dispatch")
  assert.equal(gifRoute.profile, "media")
  assert.equal(gifRoute.capability, "video_gif")

  const searchRoute = routeIntent("用 Google 搜索一下最新的 Node.js LTS 版本", { switches: DEFAULT_ROUTING_SWITCHES })
  assert.equal(searchRoute.action, "dispatch")
  assert.equal(searchRoute.profile, "search")
  assert.equal(searchRoute.capability, "google_search")

  // YouTube is OFF by default for prompt-injection safety
  const ytBlocked = routeIntent("总结这个 YouTube 视频 https://youtu.be/dQw4w9WgXcQ", { switches: DEFAULT_ROUTING_SWITCHES })
  assert.equal(ytBlocked.action, "switch_disabled")
  assert.equal(ytBlocked.capability, "youtube")

  // Enabling YouTube routes to profile="youtube"
  const ytEnabled = routeIntent("搜一下 YouTube 上最新的 MCP 教程并总结", {
    switches: { ...DEFAULT_ROUTING_SWITCHES, youtube: true },
  })
  assert.equal(ytEnabled.action, "dispatch")
  assert.equal(ytEnabled.profile, "youtube")

  // Natural-language switch toggle parsing
  const toggleOn = routeIntent("开启 YouTube 路由开关")
  assert.equal(toggleOn.action, "config_set")
  assert.deepEqual(toggleOn.patch, { youtube: true })

  // Persistent config read/write in isolated temp path
  const tmpCfg = path.join(mkdtempSync(path.join(os.tmpdir(), "mgd-rcfg-")), "routing_config.json")
  try {
    assert.equal(loadRoutingConfig({ configPath: tmpCfg }).switches.youtube, false)
    const updated = updateRoutingConfig({ youtube: true, google_search: false }, { configPath: tmpCfg })
    assert.equal(updated.switches.youtube, true)
    assert.equal(updated.switches.google_search, false)
    assert.equal(loadRoutingConfig({ configPath: tmpCfg }).switches.youtube, true)
  } finally {
    rmSync(path.dirname(tmpCfg), { recursive: true, force: true })
  }
})

test("Client auto-detection, one-click wiring, idempotency, conflict protection, and unwire", () => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), "mgd-wire-home-"))
  try {
    // Prepare fake Magpie gateway on custom port 3499
    mkdirSync(path.join(fakeHome, ".config", "magpie"), { recursive: true })
    writeFileSync(path.join(fakeHome, ".config", "magpie", "gateway.json"), JSON.stringify({ addr: "[::]:3499" }))
    assert.equal(resolveMagpieMcpUrl({ homeDir: fakeHome, env: {} }), "http://127.0.0.1:3499/mcp/magpie/tools")

    // Prepare fake Claude Code, Codex, Cursor, and Antigravity installations
    writeFileSync(
      path.join(fakeHome, ".claude.json"),
      JSON.stringify({ existingKey: true, mcpServers: { other: { url: "http://localhost:9999" } } }, null, 2)
    )
    mkdirSync(path.join(fakeHome, ".claude", "commands"), { recursive: true })
    writeFileSync(path.join(fakeHome, ".claude", "CLAUDE.md"), "# User Existing Claude Rules\n")
    // User already has a custom /ga.md — must NOT be clobbered!
    writeFileSync(path.join(fakeHome, ".claude", "commands", "ga.md"), "# My Custom User /ga Command\n")

    mkdirSync(path.join(fakeHome, ".codex"), { recursive: true })
    writeFileSync(path.join(fakeHome, ".codex", "config.toml"), '[model_providers.magpie]\nname = "magpie"\n')
    writeFileSync(path.join(fakeHome, ".codex", "AGENTS.md"), "# Existing Codex Agents\n")

    mkdirSync(path.join(fakeHome, ".cursor"), { recursive: true })
    writeFileSync(path.join(fakeHome, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { rea: { command: "rea" } } }, null, 2))

    mkdirSync(path.join(fakeHome, ".gemini", "antigravity"), { recursive: true })

    const noCmd = () => false
    const detected = detectInstalledClients({ homeDir: fakeHome, env: {}, commandExists: noCmd })
    assert.deepEqual(detected.unwired_clients.sort(), ["claude-code", "codex", "cursor"])
    assert.equal(detected.clients.find((c) => c.id === "antigravity")?.native_skip, true)

    // Wire all detected clients
    const wired = wireClients({ homeDir: fakeHome, env: {}, commandExists: noCmd })
    assert.equal(wired.ok, true)
    assert.deepEqual(wired.wired_clients.sort(), ["claude-code", "codex", "cursor"])

    // Verify Claude Code: MCP merged, original key kept, CLAUDE.md appended, custom ga.md preserved!
    const claudeJson = JSON.parse(readFileSync(path.join(fakeHome, ".claude.json"), "utf8"))
    assert.equal(claudeJson.existingKey, true)
    assert.equal(claudeJson.mcpServers.other.url, "http://localhost:9999")
    assert.equal(claudeJson.mcpServers.magpie.url, "http://127.0.0.1:3499/mcp/magpie/tools")
    assert.ok(readFileSync(path.join(fakeHome, ".claude", "CLAUDE.md"), "utf8").includes(RULE_START))
    assert.ok(readFileSync(path.join(fakeHome, ".claude", "commands", "magpie-gemini-desktop.md"), "utf8").includes(SLASH_MARKER))
    assert.equal(
      readFileSync(path.join(fakeHome, ".claude", "commands", "ga.md"), "utf8"),
      "# My Custom User /ga Command\n",
      "must never overwrite a user-authored /ga.md"
    )
    const claudeEntry = wired.results.find((r) => r.id === "claude-code")
    assert.equal(claudeEntry.slash_skipped_conflicts.length, 1)

    // Verify Codex: TOML section added cleanly, AGENTS.md + skill + prompts written
    const codexToml = readFileSync(path.join(fakeHome, ".codex", "config.toml"), "utf8")
    assert.ok(codexToml.includes("[model_providers.magpie]"))
    assert.ok(codexToml.includes('[mcp_servers.magpie]\nurl = "http://127.0.0.1:3499/mcp/magpie/tools"'))
    assert.ok(readFileSync(path.join(fakeHome, ".codex", "skills", "magpie-gemini-desktop", "SKILL.md"), "utf8").includes(SLASH_MARKER))

    // Verify Cursor: mcp.json merged, .mdc rule + slash commands written
    const cursorJson = JSON.parse(readFileSync(path.join(fakeHome, ".cursor", "mcp.json"), "utf8"))
    assert.equal(cursorJson.mcpServers.rea.command, "rea")
    assert.equal(cursorJson.mcpServers.magpie.url, "http://127.0.0.1:3499/mcp/magpie/tools")
    assert.ok(readFileSync(path.join(fakeHome, ".cursor", "rules", "magpie-gemini-desktop.mdc"), "utf8").includes("alwaysApply: true"))

    // Idempotency check: second wire should change nothing
    const wiredAgain = wireClients({ homeDir: fakeHome, env: {}, commandExists: noCmd })
    assert.equal(wiredAgain.results.find((r) => r.id === "claude-code").mcp_changed, false)
    assert.equal(wiredAgain.results.find((r) => r.id === "claude-code").rules_changed, false)
    assert.equal(wiredAgain.results.find((r) => r.id === "codex").mcp_changed, false)

    // Unwire cleanly removes our blocks/files while preserving user originals
    const unwired = wireClients({ homeDir: fakeHome, env: {}, unwire: true, commandExists: noCmd })
    assert.equal(unwired.ok, true)
    assert.equal(JSON.parse(readFileSync(path.join(fakeHome, ".claude.json"), "utf8")).mcpServers.magpie, undefined)
    assert.equal(readFileSync(path.join(fakeHome, ".claude", "CLAUDE.md"), "utf8").includes(RULE_START), false)
    assert.equal(existsSync(path.join(fakeHome, ".claude", "commands", "magpie-gemini-desktop.md")), false)
    assert.equal(existsSync(path.join(fakeHome, ".claude", "commands", "ga.md")), true, "user custom ga.md must survive unwire")
    assert.equal(readFileSync(path.join(fakeHome, ".codex", "config.toml"), "utf8").includes("[mcp_servers.magpie]"), false)
    assert.equal(existsSync(path.join(fakeHome, ".cursor", "rules", "magpie-gemini-desktop.mdc")), false)

    // Standalone zero-Magpie home -> automatically falls back to zero-port stdio MCP
    const noMagpieHome = mkdtempSync(path.join(os.tmpdir(), "mgd-nomagpie-"))
    try {
      writeFileSync(path.join(noMagpieHome, ".claude.json"), JSON.stringify({ mcpServers: {} }, null, 2))
      mkdirSync(path.join(noMagpieHome, ".codex"), { recursive: true })
      writeFileSync(path.join(noMagpieHome, ".codex", "config.toml"), "")
      const stdioWire = wireClients({ homeDir: noMagpieHome, env: {}, commandExists: noCmd })
      assert.equal(stdioWire.transport, "stdio", "without Magpie installed, wire must auto-select standalone stdio MCP")
      const cj = JSON.parse(readFileSync(path.join(noMagpieHome, ".claude.json"), "utf8"))
      assert.equal(cj.mcpServers["magpie-gemini-desktop"]?.type, "stdio")
      assert.ok(cj.mcpServers["magpie-gemini-desktop"]?.args?.includes("mcp"))
      const ctoml = readFileSync(path.join(noMagpieHome, ".codex", "config.toml"), "utf8")
      assert.ok(ctoml.includes("[mcp_servers.magpie_gemini_desktop]"))
    } finally {
      rmSync(noMagpieHome, { recursive: true, force: true })
    }
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test("Quickstart 5 examples, updater SemVer notice, guide/smoke routing & standalone stdio MCP protocol", () => {
  assert.equal(QUICKSTART_EXAMPLES.length, 5)
  const guide = buildGuidePayload({ version: pkg.version })
  assert.equal(guide.ok, true)
  assert.equal(guide.examples.length, 5)
  const banner = formatCliQuickstartBanner({ installMode: "github", wiredClients: ["claude-code"], transport: "Standalone Stdio MCP", smokeOk: true })
  assert.ok(banner.includes("5 个常用示范") && banner.includes("smoke --fix --live") && banner.includes("upgrade"))

  assert.equal(routeIntent("怎么用，给我看下例子").action, "guide")
  assert.equal(routeIntent("弹窗再看一次怎么用").popup, true)
  assert.equal(routeIntent("跑一次真机冒烟测试").action, "smoke")
  assert.equal(routeIntent("跑一次真机冒烟测试").live, true)
  assert.equal(routeIntent("检查更新").action, "upgrade")
  assert.equal(routeIntent("检查更新").check_only, true)
  assert.equal(routeIntent("升级插件").check_only, false)

  assert.equal(compareSemver("1.2.0", "1.1.0"), 1)
  assert.equal(compareSemver("1.1.0", "1.1.0"), 0)
  const evalHit = evaluateUpdateState({
    localVersion: "1.1.0",
    cache: { latestVersion: "1.2.0", lastNotifiedAt: 0 },
    nowMs: 1_000_000,
  })
  assert.equal(evalHit.has_update, true)
  assert.equal(evalHit.should_notify, true)
  assert.ok(evalHit.message_zh.includes("1.2.0"))

  const tmpState = mkdtempSync(path.join(os.tmpdir(), "mgd-upd-"))
  const prevState = process.env.GEMINI_APP_RUN_STATE_DIR
  process.env.GEMINI_APP_RUN_STATE_DIR = tmpState
  try {
    writeUpdateCache({ checkedAt: Date.now(), latestVersion: "9.9.9" }, path.join(tmpState, "magpie_update_cache.json"))
    const n1 = getCachedUpdateNotice({ stateDir: tmpState, markNotified: true })
    assert.equal(n1.has_update, true)
    assert.equal(n1.should_notify, true)
    const n2 = getCachedUpdateNotice({ stateDir: tmpState, markNotified: true })
    assert.equal(n2.should_notify, false, "must respect 24h update notification cooldown")
  } finally {
    if (prevState === undefined) delete process.env.GEMINI_APP_RUN_STATE_DIR
    else process.env.GEMINI_APP_RUN_STATE_DIR = prevState
    rmSync(tmpState, { recursive: true, force: true })
  }

  // Live zero-port stdio MCP subprocess roundtrip (initialize + tools/list + prompts/list + prompts/get + tools/call guide)
  const cli = path.join(ROOT, "bin", "magpie-gemini-desktop.mjs")
  const input = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "guide", arguments: {} } }),
    JSON.stringify({ jsonrpc: "2.0", id: 4, method: "prompts/list", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "ga", arguments: { request: "怎么用" } } }),
  ].join("\n") + "\n"
  const out = execFileSync(process.execPath, [cli, "mcp"], {
    input,
    encoding: "utf8",
    timeout: 10000,
    env: { ...process.env, MAGPIE_GEMINI_NO_UPDATE_CHECK: "1" },
  })
  const responses = out.trim().split(/\r?\n/).map((line) => JSON.parse(line))
  assert.equal(responses.length, 5)
  assert.equal(responses[0].result.serverInfo.name, "magpie-gemini-desktop")
  assert.ok(responses[0].result.capabilities.prompts)
  assert.equal(responses[1].result.tools.length, 14)
  const guideOut = JSON.parse(responses[2].result.content[0].text)
  assert.equal(guideOut.examples.length, 5)
  assert.ok(responses[3].result.prompts.some((p) => p.name === "ga"))
  assert.ok(responses[4].result.messages[0].content.text.includes("怎么用"))
})

test("Claude Desktop (incl. Claude-3p) and DeepSeek Harness (~/.dsh) wire & unwire cleanly", () => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), "mgd-cd-dsh-"))
  try {
    const claudeDir = path.join(fakeHome, "Library", "Application Support", "Claude")
    const claude3pDir = path.join(fakeHome, "Library", "Application Support", "Claude-3p")
    const dshDesktopDir = path.join(fakeHome, ".dsh", "profiles", "desktop")
    mkdirSync(claudeDir, { recursive: true })
    mkdirSync(claude3pDir, { recursive: true })
    mkdirSync(dshDesktopDir, { recursive: true })
    writeFileSync(path.join(claude3pDir, "claude_desktop_config.json"), JSON.stringify({ mcpServers: { rea: { command: "node", args: ["rea.mjs"] } } }, null, 2))
    writeFileSync(path.join(dshDesktopDir, "cordis.patch.yml"), "- id: ui-theme\n  config:\n    preference: light\n")

    const wired = wireClients({
      homeDir: fakeHome,
      platform: "darwin",
      env: {},
      commandExists: () => false,
    })
    assert.equal(wired.ok, true)
    assert.ok(wired.wired_clients.includes("claude-desktop"))
    assert.ok(wired.wired_clients.includes("deepseek-harness"))

    const cfg3p = JSON.parse(readFileSync(path.join(claude3pDir, "claude_desktop_config.json"), "utf8"))
    assert.ok(cfg3p.mcpServers.rea, "existing Claude-3p MCP server preserved")
    assert.ok(cfg3p.mcpServers["magpie-gemini-desktop"], "Claude-3p wired with stdio MCP")
    assert.ok(existsSync(path.join(fakeHome, ".claude", "skills", "ga", "SKILL.md")))
    assert.ok(readFileSync(path.join(fakeHome, ".claude", "skills", "ga", "SKILL.md"), "utf8").includes("name: ga"))

    const dshYaml = readFileSync(path.join(dshDesktopDir, "cordis.patch.yml"), "utf8")
    assert.ok(dshYaml.includes("@deepseek-ai/dsh-mcp-client"))
    assert.ok(dshYaml.includes('serverName: "magpie-gemini-desktop"'))
    assert.ok(existsSync(path.join(fakeHome, ".dsh", "skills", "ga", "SKILL.md")))

    const det = detectInstalledClients({ homeDir: fakeHome, platform: "darwin", env: {}, commandExists: () => false })
    assert.equal(det.clients.find((c) => c.id === "claude-desktop").fully_wired, true)
    assert.equal(det.clients.find((c) => c.id === "deepseek-harness").fully_wired, true)

    const unwired = wireClients({
      homeDir: fakeHome,
      platform: "darwin",
      env: {},
      unwire: true,
      commandExists: () => false,
    })
    assert.equal(unwired.ok, true)
    const cfg3pAfter = JSON.parse(readFileSync(path.join(claude3pDir, "claude_desktop_config.json"), "utf8"))
    assert.equal(cfg3pAfter.mcpServers["magpie-gemini-desktop"], undefined)
    assert.ok(cfg3pAfter.mcpServers.rea)
    assert.ok(!readFileSync(path.join(dshDesktopDir, "cordis.patch.yml"), "utf8").includes("magpie-gemini-desktop-mcp"))
    assert.equal(existsSync(path.join(fakeHome, ".dsh", "skills", "ga", "SKILL.md")), false)
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test("1-Task-1-Blank-Sheet pool selection & Retired-5 oldest-first GC", () => {
  const mount = "/tmp/demo-mount"
  const pool = {
    conversations: {
      c_fresh_0: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "idle", turns: 0, last_used_ts: 100, last_done: true, last_outcome: "done" },
      c_used_1: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "idle", turns: 1, last_used_ts: 110, last_done: true, last_outcome: "done" },
      c_dead_busy: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "busy", busy_pid: 99999999, turns: 1, last_used_ts: 120 },
      c_ret_1: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 10 },
      c_ret_2: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 20 },
      c_ret_3: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 30 },
      c_ret_4: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 40 },
      c_ret_5: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 50 },
      c_ret_6: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 60 },
      c_ret_7: { mount_dir: mount, user_alias: "u1", owned_by_pool: true, status: "retired", turns: 1, retired_at: 70 },
      c_user_chat: { mount_dir: mount, user_alias: "u1", owned_by_pool: false, status: "retired", turns: 5, retired_at: 1 },
    },
  }
  const reaped = reapDeadPoolLeases(pool, 200)
  assert.equal(reaped.reaped, 1)
  assert.equal(pool.conversations.c_dead_busy.status, "retired")

  const cand = selectPoolCandidates(pool, mount, "u1")
  assert.deepEqual(cand.preferred, ["c_fresh_0"])
  assert.ok(cand.excluded.includes("c_used_1"))
  assert.ok(cand.excluded.includes("c_ret_1"))
  assert.ok(cand.excluded.includes("c_dead_busy"))

  // 8 pool-owned retired entries (c_ret_1..7 + c_dead_busy), maxKeep=5 -> delete 3 oldest, never touch c_user_chat
  const toDel = selectRetiredToDelete(pool, 5)
  assert.deepEqual(toDel, ["c_ret_1", "c_ret_2", "c_ret_3"])
  assert.ok(!toDel.includes("c_user_chat"))
})

test("Smoke test suite runs structured checks cleanly", async () => {
  const prevState = process.env.GEMINI_APP_RUN_STATE_DIR
  const tmpState = mkdtempSync(path.join(os.tmpdir(), "mgd-smoke-"))
  process.env.GEMINI_APP_RUN_STATE_DIR = tmpState
  try {
    const res = await runSmokeTest({ dir: ROOT, fix: false, live: false, skipUpdateCheck: true })
    assert.equal(typeof res.ok, "boolean")
    assert.equal(res.total_steps, 5)
    assert.equal(res.steps[0].id, "runtime_zero_python")
    assert.equal(res.steps[0].ok, true)
  } finally {
    if (prevState === undefined) delete process.env.GEMINI_APP_RUN_STATE_DIR
    else process.env.GEMINI_APP_RUN_STATE_DIR = prevState
    rmSync(tmpState, { recursive: true, force: true })
  }
})

test("Windows uia_helper.cs compatibility guards (headless daemon, ArrayList bridge_roots, no SendKeys deadlock, v1.1 parity)", () => {
  const uiaSrc = readFileSync(path.join(ROOT, "core", "uia_helper.cs"), "utf8")
  assert.equal(/SendKeys\.SendWait/.test(uiaSrc), false, "Must use Win32 keybd_event instead of SendKeys.SendWait")
  assert.equal(/as object\[\]/.test(uiaSrc), false, "Must use System.Collections.IList for JavaScriptSerializer arrays")
  assert.match(uiaSrc, /try\s*\{\s*Console\.OutputEncoding/, "Console.OutputEncoding must be wrapped in try/catch for detached daemon")
  assert.match(uiaSrc, /try\s*\{\s*Console\.InputEncoding/, "Console.InputEncoding must be wrapped in try/catch for detached daemon")
  assert.match(uiaSrc, /GetLastInputInfo/, "Must use Win32 GetLastInputInfo for user-idle-sec")
  assert.match(uiaSrc, /case "user-idle-sec":/, "Must expose user-idle-sec subcommand")
  assert.match(uiaSrc, /case "delete-conv":/, "Must expose delete-conv subcommand")
  assert.match(uiaSrc, /"--force-new"/, "Must support dispatch --force-new")
  assert.match(uiaSrc, /"stale_conv_ids"/, "Must report stale_conv_ids in dispatch")
  assert.match(uiaSrc, /MaxAllowedServerInstances/, "Named Pipe daemon must allow concurrent instances")
  assert.match(uiaSrc, /UiWriteLock/, "Named Pipe daemon must isolate write lock from read/ping probes")

  const smokeSrc = readFileSync(path.join(ROOT, "lib", "smoke.mjs"), "utf8")
  assert.match(smokeSrc, /backend_mode === "uia_bridge"/, "smoke.mjs must handle Windows uia_bridge auto-registration")

  const healSrc = readFileSync(path.join(ROOT, "lib", "pool-heal.mjs"), "utf8")
  assert.match(healSrc, /idle_sec\s*\?\?\s*idleProbe\.data\?\.user_idle_sec/, "pool-heal must accept both idle_sec and user_idle_sec")
})

test("Zero-leak privacy scan across all repository files", () => {
  // Check tracked + untracked non-ignored files
  const out = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  })
  const files = out.split("\0").filter(Boolean)
  const forbidden = [
    /\/Users\/[A-Za-z0-9_-]+\//,
    /C:\\Users\\[A-Za-z0-9_-]+\\/i,
    /\/Volumes\/work\/antigravity/,
    /vault-cli\.mjs/,
    /@gmail\.com/i,
    /ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}/,
    /AIza[0-9A-Za-z_-]{35}/,
    /BEGIN [A-Z ]*PRIVATE KEY/,
  ]
  const leaks = []
  for (const rel of files) {
    if (rel === "test/plugin.test.mjs" || rel === "gemini-desktop.test.mjs") continue
    if (/\.(png|jpg|jpeg|webp|gif|ico)$/i.test(rel)) continue
    const full = path.join(ROOT, rel)
    if (!existsSync(full)) continue
    const content = readFileSync(full, "utf8")
    for (const rx of forbidden) {
      if (rx.test(content)) leaks.push(`${rel} matched ${rx}`)
    }
  }
  assert.deepEqual(leaks, [], `Privacy leaks found:\n${leaks.join("\n")}`)
})
