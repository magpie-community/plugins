import { execFile, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { getStateDir, IS_MAC, IS_WIN, runDoctor } from "./runtime.mjs"
import { detectInstalledClients, wireClients } from "./client-wire.mjs"
import { buildGuidePayload, QUICKSTART_EXAMPLES, showQuickstartPopup } from "./quickstart.mjs"
import { scheduleBackgroundUpdateCheck } from "./updater.mjs"

const GEMINI_DOWNLOAD_URL = "https://gemini.google.com/app/download"
const AUTO_PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1000

/**
 * Guard against launching OS dialogs during CI, unit tests, Magpie registry check.mjs,
 * or headless SSH sessions.
 */
export function isInteractiveDesktopEnv(env = process.env, cwd = process.cwd(), execArgv = process.execArgv) {
  if (!IS_MAC && !IS_WIN) return false
  if (env.MAGPIE_GEMINI_NO_AUTO_ONBOARD === "1" || env.MAGPIE_GEMINI_NO_AUTO_ONBOARD === "true") return false
  if (env.CI === "1" || env.CI === "true" || env.GITHUB_ACTIONS === "true") return false
  if (env.NODE_ENV === "test" || env.NODE_TEST_CONTEXT || env.MAGPIE_CHECK === "1" || env.VITEST || env.JEST_WORKER_ID) return false
  if (Array.isArray(execArgv) && execArgv.some((a) => a === "--test" || String(a).startsWith("--test-"))) return false
  if (String(cwd || "").includes("plugins-check-")) return false
  if (IS_MAC && (env.SSH_CONNECTION || env.SSH_TTY) && !env.TERM_PROGRAM && !env.MAGPIE_APP) return false
  return true
}

function getOnboardingStatePath() {
  return path.join(getStateDir(), "magpie_onboarding.json")
}

function loadOnboardingState() {
  const p = getOnboardingStatePath()
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, "utf8")) || {}
  } catch {
    return {}
  }
}

function saveOnboardingState(state) {
  const p = getOnboardingStatePath()
  try {
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, `${JSON.stringify({ ...loadOnboardingState(), ...state }, null, 2)}\n`, "utf8")
  } catch {}
}

function spawnDetached(cmd, args = []) {
  try {
    const child = spawn(cmd, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: IS_WIN && cmd.toLowerCase() === "powershell.exe",
    })
    child.unref()
    return true
  } catch {
    return false
  }
}

function buildWindowsPowerShellDialogArgs(title, message, { yesNo = false } = {}) {
  const safeTitle = String(title || "Magpie Gemini Desktop Setup").replace(/'/g, "''")
  const safeMsg = String(message || "").replace(/'/g, "''")
  const buttons = yesNo ? "YesNo" : "OK"
  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms",
    `$r = [System.Windows.Forms.MessageBox]::Show('${safeMsg}', '${safeTitle}', [System.Windows.Forms.MessageBoxButtons]::${buttons}, [System.Windows.Forms.MessageBoxIcon]::Information)`,
    yesNo ? "if ($r -eq [System.Windows.Forms.DialogResult]::Yes) { exit 0 } else { exit 2 }" : "",
  ]
    .filter(Boolean)
    .join("; ")
  const encoded = Buffer.from(psScript, "utf16le").toString("base64")
  return ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded]
}

function promptConfirmWiringAsync(clientNames, onConfirm) {
  if (!isInteractiveDesktopEnv()) return false
  const listText = clientNames.join(" / ")
  const msg =
    `🎉 Gemini Desktop Tools 已就绪！\n\n` +
    `检测到本机已安装：${listText}（尚未接入）。\n\n` +
    `点击「一键接入并测试」，立即完成：\n` +
    `1. 写入 MCP 网关 + 纯口喷自动分流规则 + /ga 斜杠指令\n` +
    `2. 自动运行全链路冒烟测试，并弹出 5 条常用口喷示例\n\n` +
    `Detected ${listText}. One-click wire MCP + /ga slash + run smoke test + show 5 quickstart examples?`

  if (IS_MAC) {
    const escaped = msg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
    const script =
      `button returned of (display dialog "${escaped}" with title "Gemini Desktop Tools — 一键接入向导" ` +
      `buttons {"稍后手动 / Later", "一键接入并测试 / One-Click Setup"} default button 2)`
    execFile("osascript", ["-e", script], { timeout: 120000 }, (err, stdout) => {
      if (!err && String(stdout || "").includes("一键接入并测试")) {
        onConfirm().catch(() => {})
      } else {
        saveOnboardingState({ quickstart_seen: true, wire_prompt_dismissed_at: new Date().toISOString() })
      }
    })
    return true
  }

  if (IS_WIN) {
    const args = buildWindowsPowerShellDialogArgs("Gemini Desktop Tools — One-Click Client Setup", msg, { yesNo: true })
    execFile("powershell.exe", args, { timeout: 120000, windowsHide: true }, (err) => {
      if (!err) {
        onConfirm().catch(() => {})
      } else {
        saveOnboardingState({ quickstart_seen: true, wire_prompt_dismissed_at: new Date().toISOString() })
      }
    })
    return true
  }
  return false
}

export function planOnboardingActions(doctor, { platform = process.platform } = {}) {
  const actions = []
  const isMac = platform === "darwin"
  const isWin = platform === "win32"

  if (isMac && doctor?.helper_ready === false) {
    actions.push({
      id: "install_macos_clt",
      label_zh: "缺少 macOS 原生编译工具 swiftc：自动拉起 Apple Xcode Command Line Tools 一键安装框",
      label_en: "macOS swiftc missing: trigger Apple Xcode Command Line Tools installer",
      requires_user_click: true,
    })
  }

  if (!doctor?.gemini_desktop_installed) {
    actions.push({
      id: "open_gemini_download",
      label_zh: "打开官方 Google Gemini 桌面端下载页",
      label_en: "Open official Google Gemini Desktop download page",
      requires_user_click: true,
      url: GEMINI_DOWNLOAD_URL,
    })
    return actions
  }

  if (doctor?.gemini_running === false) {
    actions.push({
      id: "launch_gemini_app",
      label_zh: "自动拉起本地官方 Gemini 桌面端",
      label_en: "Launch local official Gemini Desktop App",
      requires_user_click: false,
    })
  }

  if (isMac && doctor?.accessibility_trusted === false && !doctor?.daemon_mode) {
    actions.push({
      id: "open_macos_accessibility",
      label_zh: "自动打开 macOS「辅助功能」设置并高亮 Magpie.app，方便勾选一次即可",
      label_en: "Open macOS Accessibility settings and reveal Magpie.app for one-click approval",
      requires_user_click: true,
    })
  }

  const connected = Array.isArray(doctor?.connected_folders) ? doctor.connected_folders : []
  if (doctor?.gemini_desktop_installed && (doctor?.accessibility_trusted !== false || isWin) && connected.length === 0) {
    actions.push({
      id: "guide_connect_folder",
      label_zh: "拉起 Gemini 桌面端并弹出一次引导提示：在设置中连接工作目录",
      label_en: "Bring Gemini Desktop forward with one-click folder connection prompt",
      requires_user_click: true,
    })
  }

  return actions
}

export async function runGuidedOnboarding({
  dryRun = false,
  force = false,
  wireLocalClients = false,
  showGuide = false,
  triggeredBy = "manual",
} = {}) {
  const doctor = await runDoctor({ compile: true })
  const actions = planOnboardingActions(doctor)
  const clientsDetected = detectInstalledClients()
  const wiringResult = wireLocalClients ? wireClients({ dryRun }) : null
  const prev = loadOnboardingState()
  const examples = QUICKSTART_EXAMPLES

  if (showGuide && !dryRun) {
    showQuickstartPopup({ triggeredBy: `${triggeredBy}_guide` })
  }

  if (actions.length === 0) {
    const unwiredIds = clientsDetected.unwired_clients || []
    let wirePromptLaunched = false
    let quickstartShown = false

    if (!dryRun && isInteractiveDesktopEnv()) {
      if (unwiredIds.length > 0 && (force || !prev.wire_prompt_ts || Date.now() - Number(prev.wire_prompt_ts) >= AUTO_PROMPT_COOLDOWN_MS)) {
        const unwiredNames = clientsDetected.clients.filter((c) => unwiredIds.includes(c.id)).map((c) => c.name)
        wirePromptLaunched = promptConfirmWiringAsync(unwiredNames, async () => {
          wireClients({ dryRun: false })
          const { runSmokeTest } = await import("./smoke.mjs")
          await runSmokeTest({ fix: true, live: false })
          showQuickstartPopup({ triggeredBy: "post_wire_onboarding" })
        })
        saveOnboardingState({ wire_prompt_ts: Date.now() })
      } else if (!prev.quickstart_seen || force) {
        if (triggeredBy === "auto_first_load" || force) {
          const pop = showQuickstartPopup({ triggeredBy })
          quickstartShown = Boolean(pop.shown)
        }
      }
    }

    saveOnboardingState({
      completed: true,
      last_ok_at: new Date().toISOString(),
      triggered_by: triggeredBy,
    })

    return {
      ok: true,
      ready: true,
      dry_run: Boolean(dryRun),
      daemon_mode: Boolean(doctor.daemon_mode),
      actions_planned: [],
      actions_launched: [],
      clients_detected: clientsDetected,
      wiring_result: wiringResult,
      wire_prompt_launched: wirePromptLaunched,
      quickstart_shown: quickstartShown,
      quickstart: buildGuidePayload({ doctor, clients: clientsDetected }),
      examples,
      message_zh: doctor.daemon_mode
        ? "已直连共享常驻微内核（100x 快速通道，免重复授权），所有依赖就绪。可直接口喷或用 /ga 调用（已附 5 条常用示例）。"
        : "所有本地依赖与权限均已就绪，可直接口喷或用 /ga 调用（已附 5 条常用示例）。",
      message_en: doctor.daemon_mode
        ? "Connected to shared resident micro-kernel daemon (zero extra permissions needed). Ready with 5 quickstart examples."
        : "All local prerequisites and permissions are ready.",
      doctor,
    }
  }

  if (dryRun) {
    return {
      ok: false,
      ready: false,
      dry_run: true,
      actions_planned: actions,
      actions_launched: [],
      clients_detected: clientsDetected,
      wiring_result: wiringResult,
      quickstart: buildGuidePayload({ doctor, clients: clientsDetected }),
      message_zh: `检测到 ${actions.length} 项待完成引导步骤（dry-run 未弹窗）。`,
      message_en: `Detected ${actions.length} setup step(s) requiring action (dry-run; no dialogs opened).`,
      doctor,
    }
  }

  if (!force && !isInteractiveDesktopEnv()) {
    return {
      ok: false,
      ready: false,
      dry_run: false,
      skipped_non_interactive: true,
      actions_planned: actions,
      actions_launched: [],
      doctor,
      message_zh: "当前处于非交互/CI/测试环境，已安全跳过自动弹窗引导。",
      message_en: "Skipped OS dialog launch in non-interactive/CI/test environment.",
    }
  }

  const sig = actions.map((a) => a.id).join(",")
  const recentlyPrompted =
    !force &&
    triggeredBy === "auto_first_load" &&
    prev.last_signature === sig &&
    Number(prev.last_prompt_ts || 0) > 0 &&
    Date.now() - Number(prev.last_prompt_ts) < AUTO_PROMPT_COOLDOWN_MS

  if (recentlyPrompted) {
    return {
      ok: false,
      ready: false,
      dry_run: false,
      skipped_cooldown: true,
      actions_planned: actions,
      actions_launched: [],
      doctor,
      message_zh: "24 小时内已自动拉起过相同引导，跳过重复弹窗（需要重新拉起可调用 setup 工具并传 force=true）。",
      message_en: "Already prompted for these steps within 24h; call setup with force=true to re-open.",
    }
  }

  const launched = []
  for (const act of actions) {
    if (act.id === "install_macos_clt" && IS_MAC) {
      spawnDetached("xcode-select", ["--install"])
      const dlg =
        'display dialog "Magpie Gemini Desktop 首次运行需要 Apple 官方命令行工具（swiftc）编译本地原生辅助程序。\\n\\n已为你自动拉起系统安装弹窗，点一下「安装」等约 1 分钟完成后重试即可。\\n\\nApple Command Line Tools (swiftc) are required on first run to compile the native macOS helper. Click Install in the system prompt." with title "Magpie Gemini Desktop 首次安装引导" buttons {"知道了 / OK"} default button 1'
      spawnDetached("osascript", ["-e", dlg])
      launched.push(act.id)
    } else if (act.id === "open_gemini_download") {
      if (IS_MAC) {
        if (spawnDetached("open", [GEMINI_DOWNLOAD_URL])) launched.push(act.id)
      } else if (IS_WIN) {
        if (spawnDetached("cmd.exe", ["/c", "start", "", GEMINI_DOWNLOAD_URL])) launched.push(act.id)
      }
    } else if (act.id === "launch_gemini_app") {
      if (IS_MAC) {
        if (spawnDetached("open", ["-a", "Gemini"])) launched.push(act.id)
      } else if (IS_WIN) {
        const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
        const progFiles = process.env.ProgramFiles || "C:\\Program Files"
        const candidates = [
          path.join(local, "Google", "Gemini", "Gemini.exe"),
          path.join(local, "Programs", "Gemini", "Gemini.exe"),
          path.join(progFiles, "Google", "Gemini", "Gemini.exe"),
        ]
        const exe = candidates.find((p) => existsSync(p))
        if (exe && spawnDetached(exe, [])) launched.push(act.id)
      }
    } else if (act.id === "open_macos_accessibility" && IS_MAC) {
      spawnDetached("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"])
      const magpieApp = ["/Applications/Magpie.app", "/Applications/magpie.app"].find((p) => existsSync(p))
      if (magpieApp) {
        spawnDetached("open", ["-R", magpieApp])
      }
      const dlg =
        'display dialog "Magpie Gemini Desktop 需要一次 macOS 辅助功能授权：\\n\\n请在刚打开的「辅助功能」列表里勾选 Magpie（或把旁边 Finder 高亮的 Magpie.app 拖进去），然后重启 Magpie 即可零负担使用。\\n\\nOne-time macOS Accessibility approval needed: toggle Magpie ON in System Settings -> Privacy & Security -> Accessibility, then restart Magpie." with title "Magpie Gemini Desktop 一键引导" buttons {"知道了 / OK"} default button 1'
      spawnDetached("osascript", ["-e", dlg])
      launched.push(act.id)
    } else if (act.id === "guide_connect_folder") {
      if (IS_MAC) {
        spawnDetached("open", ["-a", "Gemini"])
        const dlg =
          'display dialog "Gemini 桌面端当前账号还没有连接本地工作目录。\\n\\n请在刚拉起的 Gemini 窗口里：点击左下角「设置 -> 已连接的文件夹」，把你的工作总目录添加一次即可。\\n\\nNo connected workspace folder found on the active Gemini account. Please add your workspace root once in Gemini Settings -> Connected folders." with title "Magpie Gemini Desktop 一键引导" buttons {"去连接 / OK"} default button 1'
        spawnDetached("osascript", ["-e", dlg])
        launched.push(act.id)
      } else if (IS_WIN) {
        const msg =
          "Magpie Gemini Desktop 首次引导 / First-Run Setup:\n\n" +
          "1. 请在已打开的 Google Gemini 桌面端中完成登录并点一次蓝色「继续」确认。\n" +
          "2. 若你的版本已开放「已连接的文件夹」，请添加你的工作目录一次。\n\n" +
          "Sign in to Google Gemini Desktop App and click Continue if prompted."
        spawnDetached("powershell.exe", buildWindowsPowerShellDialogArgs("Magpie Gemini Desktop Setup", msg))
        launched.push(act.id)
      }
    }
  }

  saveOnboardingState({
    completed: false,
    last_signature: sig,
    last_prompt_ts: Date.now(),
    last_prompt_at: new Date().toISOString(),
    triggered_by: triggeredBy,
    actions_launched: launched,
  })

  return {
    ok: false,
    ready: false,
    dry_run: false,
    actions_planned: actions,
    actions_launched: launched,
    clients_detected: clientsDetected,
    quickstart: buildGuidePayload({ doctor, clients: clientsDetected }),
    message_zh: `已自动拉起 ${launched.length} 项系统引导窗口，按提示点一下即可完成配置。`,
    message_en: `Launched ${launched.length} native OS setup prompt(s). Complete the click(s) and re-run doctor.`,
    doctor,
  }
}

export function scheduleFirstLoadOnboarding() {
  if (!isInteractiveDesktopEnv()) return
  setTimeout(() => {
    scheduleBackgroundUpdateCheck()
    runGuidedOnboarding({ dryRun: false, force: false, triggeredBy: "auto_first_load" }).catch(() => {})
  }, 600).unref?.()
}
