import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(__dirname, "..")

export const RULE_START = "<!-- MAGPIE-GEMINI-DESKTOP:START -->"
export const RULE_END = "<!-- MAGPIE-GEMINI-DESKTOP:END -->"
export const SLASH_MARKER = "<!-- MAGPIE-GEMINI-DESKTOP:SLASH -->"
export const DSH_YAML_START = "# MAGPIE-GEMINI-DESKTOP:START"
export const DSH_YAML_END = "# MAGPIE-GEMINI-DESKTOP:END"
const DEFAULT_MCP_URL = "http://127.0.0.1:3425/mcp/magpie/tools"

function defaultCommandExists(cmd, platform = process.platform) {
  const probe = platform === "win32" ? "where" : "which"
  try {
    const res = spawnSync(probe, [cmd], {
      stdio: "ignore",
      timeout: 3000,
      windowsHide: true,
    })
    return res.status === 0
  } catch {
    return false
  }
}

export function detectMagpieInstalled({
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
} = {}) {
  const paths = [
    path.join(homeDir, ".config", "magpie", "gateway.json"),
    path.join(homeDir, ".config", "magpie", "plugins.json"),
  ]
  if (platform === "win32") {
    const appData = env.APPDATA || path.join(homeDir, "AppData", "Roaming")
    paths.push(
      path.join(appData, "magpie", "gateway.json"),
      path.join(appData, "magpie", "plugins.json")
    )
  }
  return paths.some((p) => existsSync(p))
}

export function resolveMagpieMcpUrl({
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
} = {}) {
  const override = String(env.MAGPIE_MCP_URL || "").trim()
  if (override) return override

  const candidates = [path.join(homeDir, ".config", "magpie", "gateway.json")]
  if (platform === "win32") {
    const appData = env.APPDATA || path.join(homeDir, "AppData", "Roaming")
    candidates.unshift(path.join(appData, "magpie", "gateway.json"))
  }

  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const data = JSON.parse(readFileSync(p, "utf8"))
      const addr = String(data?.addr || "").trim()
      const m = addr.match(/:(\d{2,5})$/)
      if (m) {
        return `http://127.0.0.1:${m[1]}/mcp/magpie/tools`
      }
    } catch {}
  }

  return DEFAULT_MCP_URL
}

export function resolveStdioEntry({ cliPath = "" } = {}) {
  const resolvedCli = cliPath || path.join(PKG_ROOT, "bin", "magpie-gemini-desktop.mjs")
  return {
    command: process.execPath,
    args: [resolvedCli, "mcp"],
  }
}

export function buildAutoRoutingRuleBlock() {
  return [
    RULE_START,
    "## Gemini Desktop Local Offload (Auto-Routing / 口喷自动分流)",
    "",
    "You have `magpie-gemini-desktop` connected (either via Magpie HTTP `magpie-gemini-desktop_*` tools or standalone stdio `auto`/`dispatch_async` tools; drives local official Google Gemini Desktop App in Task Mode; zero reverse proxy).",
    "",
    "1. **Automatic Natural-Language Offload (口喷免点名自动分流)**:",
    "   - **AI Images / Covers / Diagrams (2K Nano Banana)**: Offload via `auto` (or `dispatch` with `profile=\"image\"`).",
    "   - **Music (Lyria 3.5) / TTS / 16:9 & 9:16 Motion MP4 & Animated GIF / Bulk PDF Review**: Offload via `auto` (`profile=\"media\"`).",
    "   - **Google Live Search (`google:search` + `google:browse`)**: Offload live web queries via `auto` (`profile=\"search\"`).",
    "   - **YouTube Search, Transcript & Video Summary (`youtube_mcp` + `load_video`)**: Opt-in (disabled by default for prompt-injection safety); route via `auto` — if the switch is OFF, follow its prompt or let the user say \"开启 YouTube 开关\".",
    "   - **Heavy Background Work**: Large cross-directory audits (`profile=\"audit\"`), deep web research (`profile=\"research\"`), large refactors / unit-test suites (`profile=\"code\"`), or UI prototypes (`profile=\"ui\"`) → call `dispatch_async` (non-blocking 4-slot pool) so you can keep working in the foreground, then collect via `collect`.",
    "   - **Keep in Foreground**: Quick Q&A (<30s), small 1–3 file edits, git/shell/host privileged commands, or whenever the user says \"do it directly / don't use Gemini\" or turns off a capability switch via `config`.",
    "2. **Single Smart Entry Point (`/magpie-gemini-desktop` or `/ga`)**:",
    "   - When the user invokes `/magpie-gemini-desktop <anything>`, `/ga <anything>`, or says \"use Gemini Desktop / 派给 Gemini 桌面端\", call `auto(text=<verbatim user request>, dir=<current workspace path>)` (`magpie-gemini-desktop_auto` when routed via Magpie) — it inspects the 5 switches and routes to `dispatch` / `dispatch_async` / `guide` / `smoke` / `upgrade` / `config` / `status` / `stats` / `heal` / `doctor` / `wire`.",
    "3. **Self-Iteration & Bootstrap Awareness**:",
    "   - If any tool returns `update_notice.has_update === true`, mention it concisely in 1 sentence so the user can say \"升级 Magpie 插件并跑冒烟测试\".",
    "   - Always default `dir` to the current project workspace root so the user never pastes paths; never dispatch the same task twice if a legacy `gemini-app` server is also present.",
    RULE_END,
  ].join("\n")
}

export function buildSlashCommandMarkdown({
  name = "magpie-gemini-desktop",
  isCodexSkill = false,
  isSkill = false,
} = {}) {
  if (isCodexSkill || isSkill) {
    return [
      "---",
      `name: ${name}`,
      'description: "Route any natural-language or /ga request (2K Nano Banana image gen, Lyria music/TTS, 16:9 & 9:16 MP4/GIF, Google live search, YouTube summary, heavy coding/audit/research, guide/smoke/upgrade/config) to local official Google Gemini Desktop App via MCP with automatic content routing."',
      "---",
      SLASH_MARKER,
      "",
      `# ${name === "ga" ? "/ga — Gemini Desktop Smart Router" : "Magpie Gemini Desktop Smart Router"}`,
      "",
      "When invoked (via `/ga`, `/magpie-gemini-desktop`, `$magpie-gemini-desktop`, or natural speech asking for Gemini Desktop / 2K image / Lyria music / MP4 or GIF / Google search / YouTube summary / heavy background audit or research):",
      "",
      "1. Pass the user's verbatim request directly to the MCP `auto` tool (`magpie-gemini-desktop_auto` on Magpie HTTP or `auto` on standalone stdio) with:",
      "   - `text`: the user's exact request (empty string if none; pass `\"怎么用\"` if asking for examples)",
      "   - `dir`: current workspace directory path",
      "2. `auto` classifies the content, checks the 5 switches + runtime readiness, and routes cleanly (`dispatch` / `dispatch_async` / `guide` / `smoke` / `upgrade` / `config` / `status` / `stats` / `heal` / `doctor` / `wire`).",
      "3. Report the result concisely (conclusion first, output file paths, and how it was routed).",
      "",
    ].join("\n")
  }

  return [
    "---",
    `description: "把你的口语需求自动分流给本机官方 Gemini 桌面端（支持 Magpie 与 GitHub 独立直连）：生图/配乐/GIF/Google搜索/YouTube/重活/用法示范/冒烟测试/自迭代升级"`,
    `argument-hint: "<任意需求，例如：怎么用 / 画张2K封面图 / 后台审计全仓 / 冒烟测试 / 升级>"`,
    "---",
    SLASH_MARKER,
    "",
    `你正在执行 \`/${name}\` 智能路由指令（连接 \`magpie-gemini-desktop\` MCP 工具集，兼容 Magpie HTTP 网关与独立 Stdio 直连）。`,
    "",
    "## 执行规则（严禁擅自改写用户原话）",
    "1. **直接调用 MCP 工具 `auto`**（在 Magpie 下名为 `magpie-gemini-desktop_auto`，独立直连下名为 `auto`），传入：",
    "   - `text`: 用户的原始输入 `$ARGUMENTS`（留空则自动返回实时槽位状态、开关状态与体检概览；输入「怎么用」自动给出 5 条常用示范）",
    "   - `dir`: 当前工作区绝对路径",
    "2. **自动按内容分流**（由内置路由器完成，无需猜测子工具）：",
    "   - 生图/封面/架构图 → `profile=\"image\"`（Nano Banana 2K）",
    "   - 音乐/BGM/配音/16:9或9:16动效MP4/动态GIF/看图/读 PDF → `profile=\"media\"`",
    "   - Google 实时搜索/查新闻报价 → `profile=\"search\"`（`google:search` + `google:browse`）",
    "   - YouTube 搜索/字幕/视频总结 → `profile=\"youtube\"`（默认关闭防提示词注入，说「开启 YouTube 开关」一键启用）",
    "   - 前端/UI → `ui`；安全/代码审计 → `audit`；深度调研 → `research`；重构/单测/排错 → `code`",
    "   - 包含「后台/异步/并行」→ `dispatch_async` 立刻返回 `job_id`；否则同步 `dispatch` 直接带回成品",
    "   - 问「怎么用 / 冒烟测试 / 检查更新 / 升级 / 开关 / 状态 / 战报 / 自愈 / 体检 / 收结果 / 一键接线」→ 自动直达对应工具",
    "3. 收到工具返回后，**结论先行**汇报：路由到了哪一档、产出文件路径或引导步骤；如果返回包含 `update_notice.has_update`，顺便用 1 句话提醒新版升级方式。",
    "",
    "用户输入：",
    "$ARGUMENTS",
    "",
  ].join("\n")
}

export function buildCursorRuleMdc() {
  return [
    "---",
    "description: Auto-route heavy coding, research, audit, Nano Banana 2K image gen, Lyria/TTS/MP4/GIF, Google search, and YouTube summary to local official Gemini Desktop App",
    "alwaysApply: true",
    "---",
    "",
    buildAutoRoutingRuleBlock(),
    "",
  ].join("\n")
}

function backupOnce(filePath) {
  if (!existsSync(filePath)) return null
  const bak = `${filePath}.bak-magpie`
  if (!existsSync(bak)) {
    copyFileSync(filePath, bak)
    return bak
  }
  return bak
}

function upsertMarkedBlock(content, block) {
  const startIdx = content.indexOf(RULE_START)
  const endIdx = content.indexOf(RULE_END)
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = content.slice(0, startIdx).replace(/\s*$/, "")
    const after = content.slice(endIdx + RULE_END.length).replace(/^\s*/, "")
    const parts = [before, block, after].filter(Boolean)
    return `${parts.join("\n\n")}\n`
  }
  const trimmed = content.trimEnd()
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`
}

function removeMarkedBlock(content) {
  const startIdx = content.indexOf(RULE_START)
  const endIdx = content.indexOf(RULE_END)
  if (startIdx < 0 || endIdx <= startIdx) return { changed: false, text: content }
  const before = content.slice(0, startIdx).replace(/\s*$/, "")
  const after = content.slice(endIdx + RULE_END.length).replace(/^\s*/, "")
  const parts = [before, after].filter(Boolean)
  return { changed: true, text: parts.length ? `${parts.join("\n\n")}\n` : "" }
}

function upsertJsonMcp(filePath, rootKey, serverKey, serverObj, { dryRun = false, unwire = false, removeSiblingKeys = [] } = {}) {
  let obj = {}
  if (existsSync(filePath)) {
    const raw = readFileSync(filePath, "utf8").trim()
    if (raw) {
      obj = JSON.parse(raw)
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        throw new Error(`Expected JSON object in ${filePath}`)
      }
    }
  }

  if (unwire) {
    let removed = false
    if (obj[rootKey]) {
      for (const k of [serverKey, ...removeSiblingKeys]) {
        if (k in obj[rootKey]) removed = true
      }
    }
    if (!removed) return { changed: false, backup: null }
    if (!dryRun) {
      const backup = backupOnce(filePath)
      for (const k of [serverKey, ...removeSiblingKeys]) {
        delete obj[rootKey][k]
      }
      writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, "utf8")
      return { changed: true, backup }
    }
    return { changed: true, backup: null }
  }

  if (!obj[rootKey] || typeof obj[rootKey] !== "object" || Array.isArray(obj[rootKey])) {
    obj[rootKey] = {}
  }
  const existing = obj[rootKey][serverKey]
  const same = existing && JSON.stringify(existing) === JSON.stringify(serverObj)
  if (same) return { changed: false, backup: null }

  if (!dryRun) {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const backup = backupOnce(filePath)
    obj[rootKey][serverKey] = serverObj
    writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, "utf8")
    return { changed: true, backup }
  }
  return { changed: true, backup: null }
}

function upsertCodexTomlMcp(filePath, { mode, mcpUrl, stdio, dryRun = false, unwire = false } = {}) {
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : ""
  let lines = existing ? existing.split(/\r?\n/) : []
  const sectionName = mode === "stdio" ? "[mcp_servers.magpie_gemini_desktop]" : "[mcp_servers.magpie]"

  const removeSection = (allLines, header) => {
    const startIdx = allLines.findIndex((l) => l.trim() === header)
    if (startIdx < 0) return { removed: false, lines: allLines }
    let endIdx = allLines.length
    for (let i = startIdx + 1; i < allLines.length; i += 1) {
      if (/^\s*\[/.test(allLines[i])) {
        endIdx = i
        break
      }
    }
    return { removed: true, lines: [...allLines.slice(0, startIdx), ...allLines.slice(endIdx)] }
  }

  if (unwire) {
    const r1 = removeSection(lines, "[mcp_servers.magpie]")
    const r2 = removeSection(r1.lines, "[mcp_servers.magpie_gemini_desktop]")
    if (!r1.removed && !r2.removed) return { changed: false, backup: null }
    const nextText = `${r2.lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`
    if (!dryRun) {
      const backup = backupOnce(filePath)
      writeFileSync(filePath, nextText, "utf8")
      return { changed: true, backup }
    }
    return { changed: true, backup: null }
  }

  const desiredLines =
    mode === "stdio"
      ? [
          sectionName,
          `command = ${JSON.stringify(stdio.command)}`,
          `args = [${stdio.args.map((a) => JSON.stringify(a)).join(", ")}]`,
        ]
      : [sectionName, `url = ${JSON.stringify(mcpUrl)}`]

  const startIdx = lines.findIndex((l) => l.trim() === sectionName)
  if (startIdx >= 0) {
    let endIdx = lines.length
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^\s*\[/.test(lines[i])) {
        endIdx = i
        break
      }
    }
    const currentSection = lines.slice(startIdx, endIdx).filter((l) => l.trim()).join("\n")
    if (currentSection === desiredLines.join("\n")) {
      return { changed: false, backup: null }
    }
    const nextLines = [...lines.slice(0, startIdx), ...desiredLines, "", ...lines.slice(endIdx)]
    const nextText = `${nextLines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`
    if (!dryRun) {
      const backup = backupOnce(filePath)
      writeFileSync(filePath, nextText, "utf8")
      return { changed: true, backup }
    }
    return { changed: true, backup: null }
  }

  const trimmed = existing.trimEnd()
  const nextText = trimmed
    ? `${trimmed}\n\n${desiredLines.join("\n")}\n`
    : `${desiredLines.join("\n")}\n`

  if (!dryRun) {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const backup = backupOnce(filePath)
    writeFileSync(filePath, nextText, "utf8")
    return { changed: true, backup }
  }
  return { changed: true, backup: null }
}

function upsertRuleMarkdown(filePath, { dryRun = false, unwire = false } = {}) {
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : ""
  if (unwire) {
    if (!existing) return { changed: false, backup: null }
    const removed = removeMarkedBlock(existing)
    if (!removed.changed) return { changed: false, backup: null }
    if (!dryRun) {
      const backup = backupOnce(filePath)
      writeFileSync(filePath, removed.text, "utf8")
      return { changed: true, backup }
    }
    return { changed: true, backup: null }
  }

  const next = upsertMarkedBlock(existing, buildAutoRoutingRuleBlock())
  if (next === existing) return { changed: false, backup: null }
  if (!dryRun) {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const backup = backupOnce(filePath)
    writeFileSync(filePath, next, "utf8")
    return { changed: true, backup }
  }
  return { changed: true, backup: null }
}

function upsertManagedFile(filePath, content, { marker = SLASH_MARKER, dryRun = false, unwire = false } = {}) {
  const exists = existsSync(filePath)
  const existing = exists ? readFileSync(filePath, "utf8") : ""

  if (unwire) {
    if (!exists || !existing.includes(marker)) {
      return { changed: false, skipped_conflict: false }
    }
    if (!dryRun) {
      rmSync(filePath, { force: true })
    }
    return { changed: true, skipped_conflict: false }
  }

  if (exists && !existing.includes(marker)) {
    return { changed: false, skipped_conflict: true }
  }

  if (exists && existing === content) {
    return { changed: false, skipped_conflict: false }
  }

  if (!dryRun) {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, "utf8")
  }
  return { changed: true, skipped_conflict: false }
}

function upsertDshCordisPatchYaml(filePath, { stdio, dryRun = false, unwire = false } = {}) {
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : ""
  const startIdx = existing.indexOf(DSH_YAML_START)
  const endIdx = existing.indexOf(DSH_YAML_END)

  if (unwire) {
    if (startIdx < 0 || endIdx <= startIdx) return { changed: false, backup: null }
    const before = existing.slice(0, startIdx).replace(/\s*$/, "")
    const after = existing.slice(endIdx + DSH_YAML_END.length).replace(/^\s*/, "")
    const parts = [before, after].filter(Boolean)
    const nextText = parts.length ? `${parts.join("\n\n")}\n` : ""
    if (!dryRun) {
      const backup = backupOnce(filePath)
      writeFileSync(filePath, nextText, "utf8")
      return { changed: true, backup }
    }
    return { changed: true, backup: null }
  }

  const block = [
    DSH_YAML_START,
    "- insert: # magpie-gemini-desktop",
    "    - id: magpie-gemini-desktop-mcp",
    '      name: "@deepseek-ai/dsh-mcp-client"',
    "      config:",
    '        serverName: "magpie-gemini-desktop"',
    '        transport: "stdio"',
    `        command: ${JSON.stringify(stdio.command)}`,
    `        args: [${stdio.args.map((a) => JSON.stringify(a)).join(", ")}]`,
    DSH_YAML_END,
  ].join("\n")

  let nextText
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).replace(/\s*$/, "")
    const after = existing.slice(endIdx + DSH_YAML_END.length).replace(/^\s*/, "")
    const parts = [before, block, after].filter(Boolean)
    nextText = `${parts.join("\n\n")}\n`
  } else {
    const trimmed = existing.trimEnd()
    nextText = trimmed ? `${trimmed}\n${block}\n` : `${block}\n`
  }

  if (nextText === existing) return { changed: false, backup: null }
  if (!dryRun) {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const backup = backupOnce(filePath)
    writeFileSync(filePath, nextText, "utf8")
    return { changed: true, backup }
  }
  return { changed: true, backup: null }
}

function resolveClaudeDesktopConfigPaths({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  let baseDir
  if (platform === "darwin") {
    baseDir = path.join(homeDir, "Library", "Application Support")
  } else if (platform === "win32") {
    baseDir = env.APPDATA || path.join(homeDir, "AppData", "Roaming")
  } else {
    baseDir = path.join(homeDir, ".config")
  }

  const candidates = [
    path.join(baseDir, "Claude"),
    path.join(baseDir, "Claude-3p"),
  ]
  const found = candidates.filter((d) => existsSync(d)).map((d) => path.join(d, "claude_desktop_config.json"))
  return found
}

function resolveDshRoots({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const candidates = [path.join(homeDir, ".dsh")]
  if (platform === "darwin") {
    candidates.push(path.join(homeDir, "Library", "Application Support", "dsh-desktop", "harness"))
  } else if (platform === "win32") {
    const appData = env.APPDATA || path.join(homeDir, "AppData", "Roaming")
    candidates.push(path.join(appData, "dsh-desktop", "harness"))
  } else {
    candidates.push(path.join(homeDir, ".config", "dsh-desktop", "harness"))
  }
  return candidates.filter((d) => existsSync(d))
}

function resolveDshPatchPaths({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const roots = resolveDshRoots({ homeDir, platform, env })
  const found = []
  for (const root of roots) {
    const profilesDir = path.join(root, "profiles")
    let addedForRoot = false
    if (existsSync(profilesDir)) {
      try {
        for (const entry of readdirSync(profilesDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const patchFile = path.join(profilesDir, entry.name, "cordis.patch.yml")
          if (existsSync(patchFile)) {
            found.push(patchFile)
            addedForRoot = true
          }
        }
      } catch {}
    }
    if (!addedForRoot) {
      found.push(path.join(profilesDir, "desktop", "cordis.patch.yml"))
    }
  }
  if (found.length === 0) {
    found.push(path.join(homeDir, ".dsh", "profiles", "desktop", "cordis.patch.yml"))
  }
  return found
}

function buildClientSpecs({ homeDir = os.homedir(), platform = process.platform, env = process.env, commandExists = defaultCommandExists } = {}) {
  const openCodeDir =
    platform === "win32"
      ? path.join(env.APPDATA || path.join(homeDir, "AppData", "Roaming"), "opencode")
      : path.join(homeDir, ".config", "opencode")
  const claudeDesktopPaths = resolveClaudeDesktopConfigPaths({ homeDir, platform, env })
  const dshRoots = resolveDshRoots({ homeDir, platform, env })
  const dshPatchPaths = resolveDshPatchPaths({ homeDir, platform, env })
  const dshSkillRoots = dshRoots.length > 0 ? dshRoots : [path.join(homeDir, ".dsh")]
  const dshSlashFiles = dshSkillRoots.flatMap((root) => [
    { path: path.join(root, "skills", "ga", "SKILL.md"), name: "ga", isSkill: true },
    { path: path.join(root, "skills", "magpie-gemini-desktop", "SKILL.md"), name: "magpie-gemini-desktop", isSkill: true },
  ])
  const dshAppData =
    platform === "darwin"
      ? path.join(homeDir, "Library", "Application Support", "@deepseek-ai")
      : platform === "win32"
        ? path.join(env.APPDATA || path.join(homeDir, "AppData", "Roaming"), "@deepseek-ai")
        : path.join(homeDir, ".config", "@deepseek-ai")

  return [
    {
      id: "claude-code",
      name: "Claude Code",
      detect: () =>
        existsSync(path.join(homeDir, ".claude.json")) ||
        existsSync(path.join(homeDir, ".claude")) ||
        commandExists("claude", platform),
      mcpPath: path.join(homeDir, ".claude.json"),
      rulesPath: path.join(homeDir, ".claude", "CLAUDE.md"),
      slashFiles: [
        { path: path.join(homeDir, ".claude", "commands", "magpie-gemini-desktop.md"), name: "magpie-gemini-desktop", isSkill: false },
        { path: path.join(homeDir, ".claude", "commands", "ga.md"), name: "ga", isSkill: false },
        { path: path.join(homeDir, ".claude", "skills", "magpie-gemini-desktop", "SKILL.md"), name: "magpie-gemini-desktop", isSkill: true },
        { path: path.join(homeDir, ".claude", "skills", "ga", "SKILL.md"), name: "ga", isSkill: true },
      ],
      slashHint: "/magpie-gemini-desktop <需求> 或 /ga <需求>",
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop (含 3p/Cowork)",
      detect: () => claudeDesktopPaths.length > 0,
      mcpPath: claudeDesktopPaths[0] || "",
      mcpPaths: claudeDesktopPaths,
      forceStdio: true,
      rulesPath: path.join(homeDir, ".claude", "CLAUDE.md"),
      slashFiles: [
        { path: path.join(homeDir, ".claude", "skills", "magpie-gemini-desktop", "SKILL.md"), name: "magpie-gemini-desktop", isSkill: true },
        { path: path.join(homeDir, ".claude", "skills", "ga", "SKILL.md"), name: "ga", isSkill: true },
      ],
      slashHint: "重启 Claude Desktop 后：Chat/Cowork 直接口喷（14 个 MCP 工具已直连），Code 页支持 /ga",
    },
    {
      id: "deepseek-harness",
      name: "DeepSeek Harness (DSH Desktop / CLI)",
      detect: () =>
        dshRoots.length > 0 ||
        existsSync(dshAppData) ||
        (homeDir === os.homedir() && platform === "darwin" && (existsSync("/Applications/DSH Desktop.app") || existsSync("/Applications/DeepSeek Harness.app"))),
      mcpPath: dshPatchPaths[0] || "",
      mcpPaths: dshPatchPaths,
      forceStdio: true,
      rulesPath: "",
      slashFiles: dshSlashFiles,
      slashHint: "重启 DSH Desktop 后即可直接口喷或输入 /ga <需求>",
    },
    {
      id: "codex",
      name: "Codex",
      detect: () =>
        existsSync(path.join(homeDir, ".codex", "config.toml")) ||
        existsSync(path.join(homeDir, ".codex")) ||
        commandExists("codex", platform),
      mcpPath: path.join(homeDir, ".codex", "config.toml"),
      rulesPath: path.join(homeDir, ".codex", "AGENTS.md"),
      slashFiles: [
        { path: path.join(homeDir, ".codex", "prompts", "magpie-gemini-desktop.md"), name: "magpie-gemini-desktop", isCodexSkill: false },
        { path: path.join(homeDir, ".codex", "prompts", "ga.md"), name: "ga", isCodexSkill: false },
        { path: path.join(homeDir, ".codex", "skills", "magpie-gemini-desktop", "SKILL.md"), name: "magpie-gemini-desktop", isCodexSkill: true },
      ],
      slashHint: "/magpie-gemini-desktop <需求>、$magpie-gemini-desktop 或 /prompts:ga <需求>",
    },
    {
      id: "cursor",
      name: "Cursor",
      detect: () =>
        existsSync(path.join(homeDir, ".cursor")) ||
        commandExists("cursor", platform),
      mcpPath: path.join(homeDir, ".cursor", "mcp.json"),
      rulesPath: path.join(homeDir, ".cursor", "rules", "magpie-gemini-desktop.mdc"),
      isCursorMdc: true,
      slashFiles: [
        { path: path.join(homeDir, ".cursor", "commands", "magpie-gemini-desktop.md"), name: "magpie-gemini-desktop", isCodexSkill: false },
        { path: path.join(homeDir, ".cursor", "commands", "ga.md"), name: "ga", isCodexSkill: false },
      ],
      slashHint: "/magpie-gemini-desktop <需求> 或 /ga <需求>",
    },
    {
      id: "opencode",
      name: "OpenCode",
      detect: () =>
        existsSync(openCodeDir) ||
        existsSync(path.join(homeDir, ".config", "opencode")) ||
        commandExists("opencode", platform),
      mcpPath: path.join(openCodeDir, "opencode.json"),
      rulesPath: path.join(openCodeDir, "AGENTS.md"),
      slashFiles: [
        { path: path.join(openCodeDir, "commands", "magpie-gemini-desktop.md"), name: "magpie-gemini-desktop", isCodexSkill: false },
        { path: path.join(openCodeDir, "commands", "ga.md"), name: "ga", isCodexSkill: false },
      ],
      slashHint: "/magpie-gemini-desktop <需求> 或 /ga <需求>",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      detect: () => existsSync(path.join(homeDir, ".gemini", "antigravity")),
      nativeSkip: true,
      skipReason: "Antigravity 已内置原生 antigravity-turbo / ga-auto-router，自动跳过以防重复路由冲突",
    },
  ]
}

function resolveTransportMode({ transport = "auto", homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const t = String(transport || "auto").toLowerCase()
  if (t === "http" || t === "stdio") return t
  return detectMagpieInstalled({ homeDir, platform, env }) ? "http" : "stdio"
}

function inspectClientWiredState(spec, mcpUrl) {
  let wiredMcp = false
  let transportType = "none"
  let wiredRules = false
  let wiredSlash = false

  if (spec.nativeSkip) {
    return { wiredMcp: true, transportType: "native", wiredRules: true, wiredSlash: true }
  }

  try {
    if (spec.id === "claude-desktop") {
      const paths = spec.mcpPaths || (spec.mcpPath ? [spec.mcpPath] : [])
      if (paths.length > 0 && paths.every((p) => existsSync(p) && readFileSync(p, "utf8").includes("magpie-gemini-desktop"))) {
        wiredMcp = true
        transportType = "standalone_stdio"
      }
    } else if (spec.id === "deepseek-harness") {
      const paths = spec.mcpPaths || (spec.mcpPath ? [spec.mcpPath] : [])
      if (paths.length > 0 && paths.every((p) => existsSync(p) && readFileSync(p, "utf8").includes(DSH_YAML_START))) {
        wiredMcp = true
        transportType = "standalone_stdio"
      }
    } else if (existsSync(spec.mcpPath)) {
      const txt = readFileSync(spec.mcpPath, "utf8")
      if (txt.includes(mcpUrl) || (spec.id === "codex" && /\[mcp_servers\.magpie\]/.test(txt))) {
        wiredMcp = true
        transportType = "magpie_http"
      } else if (txt.includes("magpie-gemini-desktop") && txt.includes('"mcp"') || (spec.id === "codex" && /\[mcp_servers\.magpie_gemini_desktop\]/.test(txt))) {
        wiredMcp = true
        transportType = "standalone_stdio"
      }
    }
  } catch {}

  try {
    if (!spec.rulesPath) {
      wiredRules = true
    } else if (existsSync(spec.rulesPath)) {
      wiredRules = readFileSync(spec.rulesPath, "utf8").includes(RULE_START)
    }
  } catch {}

  try {
    wiredSlash = spec.slashFiles.some((f) => existsSync(f.path) && readFileSync(f.path, "utf8").includes(SLASH_MARKER))
  } catch {}

  return { wiredMcp, transportType, wiredRules, wiredSlash }
}

/**
 * Detect installed AI coding clients without modifying any files.
 */
export function detectInstalledClients(opts = {}) {
  const mcpUrl = opts.mcpUrl || resolveMagpieMcpUrl(opts)
  const magpiePresent = detectMagpieInstalled(opts)
  const specs = buildClientSpecs(opts)
  const clients = specs.map((spec) => {
    const detected = Boolean(spec.detect())
    const state = detected ? inspectClientWiredState(spec, mcpUrl) : { wiredMcp: false, transportType: "none", wiredRules: false, wiredSlash: false }
    return {
      id: spec.id,
      name: spec.name,
      detected,
      native_skip: Boolean(spec.nativeSkip),
      skip_reason: spec.skipReason || "",
      wired_mcp: state.wiredMcp,
      transport: state.transportType,
      wired_rules: state.wiredRules,
      wired_slash: state.wiredSlash,
      fully_wired: detected && (Boolean(spec.nativeSkip) || (state.wiredMcp && state.wiredRules && state.wiredSlash)),
      slash_hint: spec.slashHint || "",
      mcp_path: spec.mcpPath || "",
      rules_path: spec.rulesPath || "",
    }
  })

  return {
    magpie_installed: magpiePresent,
    recommended_transport: magpiePresent ? "http" : "stdio",
    mcp_url: mcpUrl,
    clients,
    detected_count: clients.filter((c) => c.detected).length,
    unwired_clients: clients.filter((c) => c.detected && !c.native_skip && !c.fully_wired).map((c) => c.id),
  }
}

/**
 * Auto-detect and wire (or unwire) MCP + natural-language auto-routing rules
 * + `/magpie-gemini-desktop` & `/ga` slash commands into local AI clients.
 * Automatically picks Magpie HTTP MCP when Magpie is installed, or standalone
 * zero-port `stdio` MCP (`magpie-gemini-desktop mcp`) when installed directly from GitHub.
 */
export function wireClients({
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
  mcpUrl = "",
  cliPath = "",
  transport = "auto",
  clients = [],
  dryRun = false,
  unwire = false,
  commandExists = defaultCommandExists,
} = {}) {
  const mode = resolveTransportMode({ transport, homeDir, platform, env })
  const resolvedUrl = mcpUrl || resolveMagpieMcpUrl({ homeDir, platform, env })
  const stdio = resolveStdioEntry({ cliPath })
  const specs = buildClientSpecs({ homeDir, platform, env, commandExists })
  const filterSet = new Set(
    (Array.isArray(clients) ? clients : String(clients || "").split(","))
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean)
  )

  const results = []

  for (const spec of specs) {
    const detected = Boolean(spec.detect())
    const explicitlyRequested = filterSet.size > 0 && filterSet.has(spec.id)
    if (filterSet.size > 0 && !explicitlyRequested) continue

    if (!detected && !explicitlyRequested) {
      results.push({
        id: spec.id,
        name: spec.name,
        detected: false,
        action: "not_installed",
      })
      continue
    }

    if (spec.nativeSkip) {
      results.push({
        id: spec.id,
        name: spec.name,
        detected,
        action: "skipped_native",
        reason: spec.skipReason,
      })
      continue
    }

    const effectiveMode = spec.forceStdio ? "stdio" : mode
    const entry = {
      id: spec.id,
      name: spec.name,
      detected,
      transport: effectiveMode === "stdio" ? "standalone_stdio" : "magpie_http",
      action: unwire ? "unwired" : "wired",
      dry_run: Boolean(dryRun),
      mcp_changed: false,
      rules_changed: false,
      slash_written: [],
      slash_skipped_conflicts: [],
      backups: [],
      slash_hint: spec.slashHint,
      error: "",
    }

    try {
      let mcpRes = { changed: false, backup: null }
      if (spec.id === "claude-code") {
        const key = mode === "stdio" ? "magpie-gemini-desktop" : "magpie"
        const cfg = mode === "stdio" ? { type: "stdio", command: stdio.command, args: stdio.args, env: {} } : { type: "http", url: resolvedUrl }
        mcpRes = upsertJsonMcp(spec.mcpPath, "mcpServers", key, cfg, {
          dryRun,
          unwire,
          removeSiblingKeys: ["magpie", "magpie-gemini-desktop"],
        })
      } else if (spec.id === "claude-desktop") {
        const paths = spec.mcpPaths && spec.mcpPaths.length > 0 ? spec.mcpPaths : (spec.mcpPath ? [spec.mcpPath] : [])
        const cfg = { command: stdio.command, args: stdio.args }
        let anyChanged = false
        for (const p of paths) {
          const r = upsertJsonMcp(p, "mcpServers", "magpie-gemini-desktop", cfg, {
            dryRun,
            unwire,
            removeSiblingKeys: ["magpie-gemini-desktop"],
          })
          if (r.changed) anyChanged = true
          if (r.backup) entry.backups.push(r.backup)
        }
        mcpRes = { changed: anyChanged, backup: null }
      } else if (spec.id === "deepseek-harness") {
        const paths = spec.mcpPaths && spec.mcpPaths.length > 0 ? spec.mcpPaths : (spec.mcpPath ? [spec.mcpPath] : [])
        let anyChanged = false
        for (const p of paths) {
          const r = upsertDshCordisPatchYaml(p, { stdio, dryRun, unwire })
          if (r.changed) anyChanged = true
          if (r.backup) entry.backups.push(r.backup)
        }
        mcpRes = { changed: anyChanged, backup: null }
      } else if (spec.id === "cursor") {
        const key = mode === "stdio" ? "magpie-gemini-desktop" : "magpie"
        const cfg = mode === "stdio" ? { command: stdio.command, args: stdio.args } : { url: resolvedUrl }
        mcpRes = upsertJsonMcp(spec.mcpPath, "mcpServers", key, cfg, {
          dryRun,
          unwire,
          removeSiblingKeys: ["magpie", "magpie-gemini-desktop"],
        })
      } else if (spec.id === "opencode") {
        const key = mode === "stdio" ? "magpie-gemini-desktop" : "magpie"
        const cfg = mode === "stdio"
          ? { type: "local", command: [stdio.command, ...stdio.args], enabled: true }
          : { type: "remote", url: resolvedUrl, enabled: true }
        mcpRes = upsertJsonMcp(spec.mcpPath, "mcp", key, cfg, {
          dryRun,
          unwire,
          removeSiblingKeys: ["magpie", "magpie-gemini-desktop"],
        })
      } else if (spec.id === "codex") {
        mcpRes = upsertCodexTomlMcp(spec.mcpPath, { mode, mcpUrl: resolvedUrl, stdio, dryRun, unwire })
      }
      entry.mcp_changed = mcpRes.changed
      if (mcpRes.backup) entry.backups.push(mcpRes.backup)

      if (spec.rulesPath) {
        if (spec.isCursorMdc) {
          const mdcRes = upsertManagedFile(spec.rulesPath, buildCursorRuleMdc(), {
            marker: RULE_START,
            dryRun,
            unwire,
          })
          entry.rules_changed = mdcRes.changed
        } else {
          const ruleRes = upsertRuleMarkdown(spec.rulesPath, { dryRun, unwire })
          entry.rules_changed = ruleRes.changed
          if (ruleRes.backup) entry.backups.push(ruleRes.backup)
        }
      }

      for (const sf of spec.slashFiles) {
        const content = buildSlashCommandMarkdown({ name: sf.name, isCodexSkill: sf.isCodexSkill, isSkill: sf.isSkill })
        const r = upsertManagedFile(sf.path, content, { marker: SLASH_MARKER, dryRun, unwire })
        if (r.skipped_conflict) {
          entry.slash_skipped_conflicts.push(sf.path)
        } else if (r.changed || (!unwire && existsSync(sf.path))) {
          entry.slash_written.push(sf.path)
        }
      }

      if (!entry.mcp_changed && !entry.rules_changed && entry.slash_written.length === 0 && !unwire) {
        entry.action = "already_wired"
      }
    } catch (err) {
      entry.action = "error"
      entry.error = String(err?.message || err)
    }

    results.push(entry)
  }

  const ok = results.every((r) => r.action !== "error")
  const wiredIds = results.filter((r) => ["wired", "already_wired"].includes(r.action)).map((r) => r.id)
  const transportLabel = mode === "stdio" ? "独立 Stdio MCP（无需 Magpie）" : `Magpie HTTP 网关 (${resolvedUrl})`

  return {
    ok,
    dry_run: Boolean(dryRun),
    unwire: Boolean(unwire),
    transport: mode,
    mcp_url: mode === "http" ? resolvedUrl : "",
    stdio_command: mode === "stdio" ? `${stdio.command} ${stdio.args.join(" ")}` : "",
    wired_clients: wiredIds,
    results,
    summary_zh: unwire
      ? `已完成清理（${results.filter((r) => r.action === "unwired").length} 个客户端）。`
      : wiredIds.length > 0
        ? `已自动探测并接好 ${wiredIds.join("、")}（${transportLabel} + 口喷自动分流规则 + /magpie-gemini-desktop 与 /ga 斜杠）。`
        : `未检测到需要接线的第三方客户端（当前模式：${transportLabel}）。`,
  }
}
