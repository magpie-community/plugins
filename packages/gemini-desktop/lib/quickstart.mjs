import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export const QUICKSTART_OVERVIEW = Object.freeze({
  zh: "把重活、Nano Banana 2K 生图、Lyria 3.5 配乐/TTS、16:9 & 9:16 动效 MP4/GIF、Google 实时搜索与 YouTube 总结外包给本机官方 Gemini 桌面客户端（Gemini.app / Gemini.exe），零反代、零 Python、10 万文件防卡死自愈。",
  en: "Offload Nano Banana 2K images, Lyria 3.5 music/TTS, 16:9 & 9:16 motion MP4/GIF, Google live search, YouTube summary, and 4-slot async repo work to your local official Google Gemini Desktop App — zero reverse proxy, zero Python, built-in 100k-file cache guard.",
})

export const QUICKSTART_EXAMPLES = Object.freeze([
  {
    id: "image",
    icon: "🎨",
    title_zh: "画 2K 配图 / 架构图（Nano Banana）",
    title_en: "Nano Banana 2K Image / Cover / Diagram",
    speech_zh: "帮我画一张 2K 暖纸贴纸风封面图，保存到 ./cover.png",
    speech_en: "Draw a 2K warm paper-sticker cover image and save it to ./cover.png",
    slash: "/ga 画一张 2K 暖纸贴纸风封面图保存到 ./cover.png",
  },
  {
    id: "video_gif_music",
    icon: "🎬",
    title_zh: "做 16:9 动效 GIF / MP4 & 原创 BGM（Lyria + ffmpeg）",
    title_en: "16:9 Animated GIF / Audio MP4 & Lyria 3.5 BGM",
    speech_zh: "帮我做一个 16:9 的产品演示动图 GIF，配一段赛博摇滚 BGM 保存到 ./demo/",
    speech_en: "Create a 16:9 animated GIF showcase with a custom indie-rock Lyria BGM under ./demo/",
    slash: "/ga 做一个 16:9 产品演示 GIF 动图，配一段轻快 Lo-Fi BGM",
  },
  {
    id: "search_youtube",
    icon: "🔍",
    title_zh: "Google 实时搜索 & YouTube 视频总结（默认关·防注入）",
    title_en: "Google Live Search & Opt-in YouTube Summary",
    speech_zh: "用 Google 搜索最新 Node.js 24 发布特性并附官方来源链接",
    speech_en: "Search Google for the latest Node.js 24 release highlights with official source citations",
    slash: "/ga 开启 youtube 开关（开启后可直接发：/ga 总结这个视频 https://youtu.be/... ）",
  },
  {
    id: "async_pool",
    icon: "⚡",
    title_zh: "4 槽后台并发干重活（审计 / 写代码 / 长 PDF，不卡主窗口）",
    title_en: "4-Slot Async Repo Audit / Refactor / Tests",
    speech_zh: "后台异步帮我全仓做一次安全审计并补单元测试，你前台继续改 UI",
    speech_en: "Run a full codebase security audit and add unit tests in background async mode while we work here",
    slash: "/ga 后台异步审计整个仓库安全问题（稍后说：/ga 收结果）",
  },
  {
    id: "ops",
    icon: "🛠️",
    title_zh: "自愈 / 一键接线 / 5 开关 / 冒烟测试 / 升级",
    title_en: "Auto-Wire Clients · Switches · Smoke Test · Self-Upgrade",
    speech_zh: "帮我给本机 Claude Code、Claude Desktop、DSH、Codex、Cursor 和 Antigravity 一键接好 Gemini 桌面端，并跑一次冒烟测试",
    speech_en: "Auto-wire Claude Code, Claude Desktop, DeepSeek Harness (DSH), Codex, Cursor, OpenCode & Antigravity, then run a full smoke test",
    slash: "/ga 查看路由开关  |  /ga 冒烟测试  |  /ga 检查更新  |  /ga 升级",
  },
])

function isNonInteractive(env = process.env, cwd = process.cwd(), execArgv = process.execArgv) {
  if (env.CI === "1" || env.CI === "true" || env.GITHUB_ACTIONS === "true") return true
  if (env.NODE_ENV === "test" || env.NODE_TEST_CONTEXT || env.MAGPIE_CHECK === "1" || env.VITEST || env.JEST_WORKER_ID) return true
  if (Array.isArray(execArgv) && execArgv.some((a) => a === "--test" || String(a).startsWith("--test-"))) return true
  if (String(cwd || "").includes("plugins-check-")) return true
  return false
}

function getStateFile(stateDir) {
  const dir =
    stateDir ||
    (process.env.GEMINI_APP_RUN_STATE_DIR || "").trim() ||
    (process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || os.tmpdir(), "antigravity-turbo", "state")
      : "/tmp/gemini-app-run-state")
  return path.join(dir, "magpie_onboarding.json")
}

export function readOnboardingState(stateDir = "") {
  const p = getStateFile(stateDir)
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, "utf8")) || {}
  } catch {
    return {}
  }
}

export function markQuickstartSeen({ dismissed = true, stateDir = "" } = {}) {
  const p = getStateFile(stateDir)
  const prev = readOnboardingState(stateDir)
  const next = {
    ...prev,
    quickstart_seen: Boolean(dismissed),
    quickstart_seen_at: new Date().toISOString(),
  }
  try {
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`, "utf8")
  } catch {}
  return next
}

export function buildGuidePayload({
  version = "1.1.0",
  doctor = null,
  switches = null,
  clients = null,
  update = null,
} = {}) {
  return {
    ok: true,
    version,
    overview_zh: QUICKSTART_OVERVIEW.zh,
    overview_en: QUICKSTART_OVERVIEW.en,
    examples: QUICKSTART_EXAMPLES,
    slash_entries: [
      "/magpie-gemini-desktop <任意大白话需求>",
      "/ga <任意大白话需求>",
      "CLI: npx magpie-gemini-desktop guide --popup",
    ],
    switches: switches || undefined,
    clients: clients?.clients ? clients.clients.filter((c) => c.detected).map((c) => ({ id: c.id, name: c.name, fully_wired: c.fully_wired, transport: c.transport })) : undefined,
    doctor_ok: doctor ? Boolean(doctor.ok) : undefined,
    update_notice: update?.has_update ? update : undefined,
  }
}

export function formatCliQuickstartBanner({
  installMode = "github",
  version = "1.1.0",
  wiredClients = [],
  transport = "stdio",
  smokeOk = null,
} = {}) {
  const lines = [
    "",
    "====================================================================",
    `  magpie-gemini-desktop v${version} (${installMode === "magpie" ? "Magpie Plugin" : "GitHub Standalone"})`,
    "====================================================================",
    `[简介] ${QUICKSTART_OVERVIEW.zh}`,
    `[Overview] ${QUICKSTART_OVERVIEW.en}`,
    "",
    `[接入状态] 已配置客户端: ${wiredClients.length ? wiredClients.join(", ") : "无第三方客户端（可直接用 CLI）"} | 通道: ${transport}${smokeOk === null ? "" : ` | 冒烟测试: ${smokeOk ? "PASS" : "需要完成下方引导"}`}`,
    "",
    "[马上就能用的 5 个常用示范 — 直接在 Claude Code / Claude Desktop / DSH / Codex / Cursor / Antigravity 里口喷或打 /ga]",
  ]
  QUICKSTART_EXAMPLES.forEach((ex, i) => {
    lines.push(`  ${i + 1}. ${ex.icon} ${ex.title_zh}`)
    lines.push(`     口喷: 「${ex.speech_zh}」`)
    lines.push(`     斜杠: ${ex.slash}`)
  })
  lines.push("")
  lines.push("[常用维护命令 / Self-Check & Upgrade]")
  lines.push("  - 重看本使用示范与弹窗:  npx magpie-gemini-desktop guide --popup   (或在对话里说 /ga 怎么用)")
  lines.push("  - 运行全量冒烟测试自愈:  npx magpie-gemini-desktop smoke --fix --live")
  lines.push("  - 检测并升级 GitHub 新版: npx magpie-gemini-desktop upgrade          (或说 /ga 升级)")
  lines.push("====================================================================", "")
  return lines.join("\n")
}

export function showQuickstartPopup({ triggeredBy = "manual", stateDir = "" } = {}) {
  if (isNonInteractive()) {
    return { shown: false, reason: "non_interactive_env" }
  }
  const msgZh = [
    "🎉 Gemini Desktop Tools 已就绪！",
    "",
    "在 Claude Code / Claude Desktop / DeepSeek Harness (DSH) / Codex / Cursor / OpenCode / Antigravity 中直接口喷或敲 /ga <需求> 即可（不用背命令）：",
    "",
    ...QUICKSTART_EXAMPLES.map((ex, i) => `${i + 1}. ${ex.icon} ${ex.speech_zh}`),
    "",
    "随时查看：点击 Magpie 侧栏「Gemini 桌面算力」，或直接说「/ga 怎么用」。",
  ].join("\n")

  const msgEn = [
    "Quick examples in Claude Code / Claude Desktop / DSH / Codex / Cursor / Antigravity (speak naturally or use /ga):",
    "1) Draw 2K image  2) Make 16:9 GIF + BGM  3) Google search / YouTube  4) 4-slot async audit  5) /ga 冒烟测试",
  ].join("\n")

  try {
    if (process.platform === "darwin") {
      const escaped = `${msgZh}\n\n${msgEn}`.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      const script =
        `display dialog "${escaped}" with title "Gemini Desktop Tools — 使用速查（5 条常用示例）" ` +
        `buttons {"知道了（不再自动弹）"} default button 1`
      const child = spawn("osascript", ["-e", script], { detached: true, stdio: "ignore" })
      child.unref()
      markQuickstartSeen({ dismissed: true, stateDir })
      return { shown: true, platform: "darwin", triggered_by: triggeredBy }
    }
    if (process.platform === "win32") {
      const safeMsg = `${msgZh}\n\n${msgEn}`.replace(/'/g, "''")
      const ps = [
        "Add-Type -AssemblyName System.Windows.Forms",
        `[System.Windows.Forms.MessageBox]::Show('${safeMsg}', 'Gemini Desktop Tools Quick Start', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Information) | Out-Null`,
      ].join("; ")
      const encoded = Buffer.from(ps, "utf16le").toString("base64")
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      })
      child.unref()
      markQuickstartSeen({ dismissed: true, stateDir })
      return { shown: true, platform: "win32", triggered_by: triggeredBy }
    }
  } catch (err) {
    return { shown: false, error: String(err?.message || err) }
  }
  return { shown: false, reason: "unsupported_platform" }
}
