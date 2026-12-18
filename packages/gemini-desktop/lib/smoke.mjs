import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ensureMountUnderLimit } from "./cache-guard.mjs"
import { callDaemon } from "./daemon-client.mjs"
import { detectInstalledClients, wireClients } from "./client-wire.mjs"
import {
  CORE_DIR,
  connectFolder,
  dispatchSync,
  ensureHelperBinary,
  ensureReadyOrBootstrap,
  getStateDir,
  runAutoHeal,
  runDoctor,
} from "./runtime.mjs"
import { checkForUpdates, readLocalPluginVersion } from "./updater.mjs"
import { readdirSync, mkdirSync, writeFileSync } from "node:fs"

function writeLastSmoke(summary) {
  try {
    const p = path.join(getStateDir(), "last_smoke.json")
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, `${JSON.stringify(summary, null, 2)}\n`, "utf8")
  } catch {}
}

/**
 * 6-step deterministic + optional live end-to-end smoke test & auto-fix suite.
 */
export async function runSmokeTest({
  dir = "",
  fix = false,
  live = false,
  wireMissingClients = fix,
  skipUpdateCheck = false,
} = {}) {
  const startedAt = Date.now()
  const steps = []

  // 1. Runtime & zero-Python check
  const nodeMajor = Number(String(process.versions.node || "0").split(".")[0]) || 0
  let coreFiles = []
  try {
    coreFiles = existsSync(CORE_DIR) ? readdirSync(CORE_DIR).sort() : []
  } catch {}
  const zeroPython = !coreFiles.some((f) => f.endsWith(".py"))
  const runtimeOk = nodeMajor >= 18 && zeroPython
  steps.push({
    id: "runtime_zero_python",
    ok: runtimeOk,
    detail: `node=${process.version}, zero_python=${zeroPython}, core=[${coreFiles.join(", ")}]`,
    fix_hint_zh: runtimeOk ? "" : "请安装 Node.js >= 18 并确保 core/ 不含残留 Python 脚本。",
  })

  // 2. Native helper binary + daemon ping (compile + auto-launch Gemini Desktop if fix)
  if (fix) {
    ensureHelperBinary({ compile: true })
    await ensureReadyOrBootstrap({ dir: dir || "", launchIfStopped: true, interactivePrompt: false }).catch(() => {})
  }
  let doc = await runDoctor({ compile: Boolean(fix) })
  const pingStart = Date.now()
  const daemonPong = await callDaemon("ping", [], { timeoutMs: 1500 }).catch(() => ({ handled: false }))
  const pingLatencyMs = daemonPong?.handled ? Date.now() - pingStart : null
  const helperOk = Boolean(doc.helper_ready)
  steps.push({
    id: "native_helper_and_daemon",
    ok: helperOk,
    detail: `helper_ready=${helperOk}, daemon_mode=${Boolean(doc.daemon_mode || daemonPong?.handled)}, latency_ms=${pingLatencyMs}`,
    fix_hint_zh: helperOk ? "" : doc.helper_error || "运行 `npx magpie-gemini-desktop doctor --compile` 编译原生驱动。",
  })

  // 3. Gemini Desktop installation + accessibility + running check
  const geminiOk = Boolean(doc.gemini_desktop_installed && doc.accessibility_trusted !== false && doc.gemini_running !== false)
  steps.push({
    id: "gemini_desktop_ready",
    ok: geminiOk,
    detail: `installed=${doc.gemini_desktop_installed}, running=${doc.gemini_running}, trusted=${doc.accessibility_trusted}, active_user=${doc.active_user_alias || "unknown"}`,
    fix_hint_zh: geminiOk ? "" : (doc.manual_steps_needed || []).join("；") || "请启动官方 Gemini 桌面客户端并开启辅助功能权限。",
  })

  // 4. Connected folder + 100k file cache guard + heal
  if (fix) {
    await runAutoHeal({ dir: dir || "", forceCache: false, unpause: true }).catch(() => {})
  }
  let connected = Array.isArray(doc.connected_folders) ? doc.connected_folders : []
  const targetDir = dir ? path.resolve(dir) : connected[0] || process.cwd()
  const isWinBridge = process.platform === "win32" && doc.backend_mode === "uia_bridge"
  if (fix && connected.length === 0 && isWinBridge && existsSync(targetDir)) {
    const connRes = await connectFolder({ dir: targetDir }).catch(() => null)
    if (connRes?.ok) {
      doc = await runDoctor({ compile: false })
      connected = Array.isArray(doc.connected_folders) && doc.connected_folders.length > 0 ? doc.connected_folders : [targetDir]
    }
  }
  const cacheRes = existsSync(targetDir)
    ? ensureMountUnderLimit(targetDir, { activeDir: targetDir, dryRun: !fix, stateDir: getStateDir() })
    : { ok: true, action: "no_dir" }
  const workspaceOk = connected.length > 0 && cacheRes.action !== "blocked"
  steps.push({
    id: "workspace_and_100k_guard",
    ok: workspaceOk,
    detail: `connected_folders=${connected.length}, target=${targetDir}, cache_action=${cacheRes.action || "ok"}${isWinBridge ? ", backend=uia_bridge" : ""}`,
    fix_hint_zh: workspaceOk
      ? ""
      : isWinBridge
        ? "Windows UIA 桥接模式尚未登记工作目录，请运行 `npx magpie-gemini-desktop smoke --fix` 自动登记。"
        : "请在 Gemini 桌面端「设置 -> 已连接的文件夹」添加你的工作总目录（仅需 1 次）。",
  })

  // 5. Client detection & wiring check (auto-wire if fix)
  let clientDetection = detectInstalledClients()
  let wireResult = null
  if (wireMissingClients && clientDetection.unwired_clients.length > 0) {
    wireResult = wireClients({ dryRun: false })
    clientDetection = detectInstalledClients()
  }
  const installedThirdParty = clientDetection.clients.filter((c) => c.detected && !c.native_skip)
  const wiringOk = installedThirdParty.length === 0 || clientDetection.unwired_clients.length === 0
  steps.push({
    id: "client_wiring_and_slash",
    ok: wiringOk,
    detail: `detected=[${installedThirdParty.map((c) => `${c.id}:${c.fully_wired ? "ok" : "unwired"}(${c.transport || "none"})`).join(", ")}]`,
    fix_hint_zh: wiringOk ? "" : "运行 `npx magpie-gemini-desktop wire` 自动接好 MCP + 口喷规则 + /ga 斜杠。",
  })

  // 6. Optional live end-to-end dispatch roundtrip
  let liveDetail = "skipped (pass --live to verify live Gemini Desktop roundtrip)"
  let liveOk = true
  if (live) {
    if (!geminiOk || !workspaceOk) {
      liveOk = false
      liveDetail = "skipped_precondition_failed"
    } else {
      const liveDir = connected.find((f) => existsSync(f)) || targetDir
      const res = await dispatchSync({
        dir: liveDir,
        brief_text: "冒烟自检（禁止修改任何项目文件）：请直接写入两行文本到本任务 result.md：\nSMOKE_TEST_LIVE_OK\nDONE",
        profile: "code",
        timeout: 2,
        label: "smoke-live",
      })
      liveOk = Boolean(res.ok && String(res.result || "").includes("SMOKE_TEST_LIVE_OK"))
      liveDetail = liveOk
        ? `ok (${res.duration_sec}s, retries=${res.retries}, conv=${res.conv_id})`
        : `failed: ${res.error || "missing SMOKE_TEST_LIVE_OK"}`
    }
    steps.push({
      id: "live_gemini_roundtrip",
      ok: liveOk,
      detail: liveDetail,
      fix_hint_zh: liveOk ? "" : "实机派单失败，建议先运行 `npx magpie-gemini-desktop setup` 检查系统引导或 `heal` 清理槽位。",
    })
  }

  let updateStatus = null
  if (!skipUpdateCheck) {
    updateStatus = await checkForUpdates({ force: false }).catch(() => null)
  }

  const passedCount = steps.filter((s) => s.ok).length
  const allOk = passedCount === steps.length
  const elapsedMs = Date.now() - startedAt

  const summary = {
    ok: allOk,
    version: readLocalPluginVersion(),
    live: Boolean(live),
    fixed: Boolean(fix),
    elapsed_ms: elapsedMs,
    passed_steps: passedCount,
    total_steps: steps.length,
    steps,
    wire_applied: wireResult?.wired_clients || [],
    update: updateStatus?.has_update ? updateStatus : undefined,
    message_zh: allOk
      ? `冒烟测试全绿（${passedCount}/${steps.length} 项通过，耗时 ${elapsedMs}ms）！现在可在已接入软件里直接口喷或敲 /ga 使用。`
      : `冒烟测试有 ${steps.length - passedCount} 项未通过，请按对应 fix_hint_zh 完成一步操作后重试。`,
  }

  writeLastSmoke({ ts: new Date().toISOString(), ...summary })
  return summary
}
