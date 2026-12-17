// Per-agent settings shown in the SSH Agents page, modeled on the fields
// Magpie's own Agents page offers for each built-in agent. Only values the
// user changes are stored and written; defaults are never written.
//
// The page owns these settings for remote agents, so the schema lives here
// rather than in a generated Magpie agent plugin.

import { CODEX_SETTINGS, sanitizeCodexSettings } from "./codex-settings.mjs"

const opt = (value, label, zh) => ({ value, label, labels: zh ? { zh } : undefined })

export const CLAUDE_SETTINGS = [
  {
    key: "effort",
    label: "Effort",
    labels: { zh: "推理强度" },
    hint: "Reasoning effort new Claude Code sessions start with; default leaves Claude Code's own choice.",
    hints: { zh: "新会话默认的推理强度；默认则保持 Claude Code 自己的设置。" },
    type: "choice",
    options: [opt("", "Default", "默认"), opt("low", "Low", "低"), opt("medium", "Medium", "中"), opt("high", "High", "高"), opt("xhigh", "Extra high", "极高"), opt("max", "Max", "最大")],
    default: "",
  },
  {
    key: "ultracode",
    label: "Ultracode",
    labels: { zh: "Ultracode" },
    hint: "Let Claude plan a workflow for each substantive task (models supporting xhigh).",
    hints: { zh: "让 Claude 为每个实质任务规划工作流（需要支持 xhigh 的模型）。" },
    type: "toggle",
    default: false,
  },
  {
    key: "permission_mode",
    label: "Permission mode",
    labels: { zh: "权限模式" },
    hint: "The mode a new Claude Code session starts in; default leaves the user's own setting.",
    hints: { zh: "新会话启动时的权限模式；默认保留用户原有设置。" },
    type: "choice",
    options: [
      opt("", "Default", "默认"),
      opt("default", "Default (ask)", "默认（每次询问）"),
      opt("acceptEdits", "Accept edits", "接受编辑"),
      opt("plan", "Plan mode", "计划模式"),
      opt("auto", "Auto", "自动"),
      opt("dontAsk", "Don't ask", "不询问"),
      opt("bypassPermissions", "Bypass permissions", "跳过权限"),
    ],
    default: "",
    advanced: true,
  },
  {
    key: "opus",
    label: "Opus tier model",
    labels: { zh: "Opus 层模型" },
    hint: "Model for Claude Code's opus alias / tier; empty follows the main model.",
    hints: { zh: "Claude Code 的 opus 别名使用的模型；留空跟随主模型。" },
    type: "model",
    default: "",
    advanced: true,
  },
  {
    key: "sonnet",
    label: "Sonnet tier model",
    labels: { zh: "Sonnet 层模型" },
    hint: "Model for Claude Code's sonnet alias / tier; empty follows the main model.",
    hints: { zh: "Claude Code 的 sonnet 别名使用的模型；留空跟随主模型。" },
    type: "model",
    default: "",
    advanced: true,
  },
  {
    key: "haiku",
    label: "Haiku tier model",
    labels: { zh: "Haiku 层模型" },
    hint: "Model for Claude Code's haiku tier and small/fast work; empty follows the main model.",
    hints: { zh: "Claude Code 的 haiku 层与小任务使用的模型；留空跟随主模型。" },
    type: "model",
    default: "",
    advanced: true,
  },
  {
    key: "fable",
    label: "Fable tier model",
    labels: { zh: "Fable 层模型" },
    hint: "Model for Claude Code's fable alias / tier; empty follows the main model.",
    hints: { zh: "Claude Code 的 fable 别名使用的模型；留空跟随主模型。" },
    type: "model",
    default: "",
    advanced: true,
  },
  {
    key: "subagent",
    label: "Subagent model",
    labels: { zh: "子代理模型" },
    hint: "Model for Claude Code subagents that name no model; empty uses the session's model.",
    hints: { zh: "未指定模型的子代理使用的模型；留空则使用会话模型。" },
    type: "model",
    default: "",
    advanced: true,
  },
  {
    key: "auto_mode",
    label: "Auto mode classifier model",
    labels: { zh: "自动模式分类器模型" },
    hint: "Model Claude Code's client-side auto mode classifier runs on; empty uses Claude Code's own pick.",
    hints: { zh: "Claude Code 客户端自动模式分类器使用的模型；留空使用自带选择。" },
    type: "model",
    default: "",
    advanced: true,
  },
  {
    key: "advisor",
    label: "Advisor model",
    labels: { zh: "顾问模型" },
    hint: "Model Claude Code's advisor runs on, enabled for Magpie models; empty disables it.",
    hints: { zh: "Claude Code 顾问使用的模型，并对 Magpie 模型启用；留空关闭。" },
    type: "model",
    default: "",
    advanced: true,
  },
]

export const OPENCODE_SETTINGS = [
  {
    key: "small_model",
    label: "Small model",
    labels: { zh: "小模型" },
    hint: "Model OpenCode uses for titles and small tasks; empty leaves OpenCode's own.",
    hints: { zh: "OpenCode 用于标题和小任务的模型；留空保持原有设置。" },
    type: "model",
    default: "",
  },
  {
    key: "protocol",
    label: "Protocol",
    labels: { zh: "请求协议" },
    hint: "API OpenCode's Magpie provider asks models on (OpenCode 2); default keeps the generated provider.",
    hints: { zh: "OpenCode 的 Magpie 供应商调用模型使用的 API（OpenCode 2）；默认保持生成的供应商配置。" },
    type: "choice",
    options: [
      opt("", "Default", "默认"),
      opt("openai-completions", "Chat Completions", "Chat Completions"),
      opt("openai-responses", "Responses", "Responses"),
      opt("anthropic-messages", "Anthropic Messages", "Anthropic Messages"),
    ],
    default: "",
    advanced: true,
  },
]

export const GROK_SETTINGS = [
  {
    key: "effort",
    label: "Effort",
    labels: { zh: "推理强度" },
    hint: "Reasoning effort new Grok Build sessions start with; default leaves the current setting.",
    hints: { zh: "Grok Build 新会话的默认推理强度；默认不写入。" },
    type: "choice",
    options: [
      opt("", "Default", "默认"),
      opt("none", "None", "无"),
      opt("minimal", "Minimal", "最少"),
      opt("low", "Low", "低"),
      opt("medium", "Medium", "中"),
      opt("high", "High", "高"),
      opt("xhigh", "Extra high", "极高"),
      opt("max", "Max", "最大"),
    ],
    default: "",
  },
]

export const DSH_SETTINGS = []

export const AGENT_SETTINGS = {
  claude: CLAUDE_SETTINGS,
  codex: CODEX_SETTINGS,
  opencode: OPENCODE_SETTINGS,
  grok: GROK_SETTINGS,
  dsh: DSH_SETTINGS,
}

export function agentSettingsSchema(kind) {
  return AGENT_SETTINGS[kind] || []
}

export function sanitizeAgentSettings(kind, input) {
  if (kind === "codex") return sanitizeCodexSettings(input)
  const defs = agentSettingsSchema(kind)
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {}
  const out = {}
  for (const def of defs) {
    const v = src[def.key]
    if (v === undefined || v === null) continue
    if (def.type === "toggle") {
      if (typeof v === "boolean") out[def.key] = v
    } else if (def.type === "choice") {
      if (typeof v === "string" && def.options.some((o) => o.value === v)) {
        if (v !== def.default) out[def.key] = v
      }
    } else if (def.type === "model" || def.type === "text") {
      if (typeof v === "string" && !/[\r\n]/.test(v) && v.length <= 200) {
        const s = v.trim()
        if (s && s !== def.default) out[def.key] = s
      }
    }
  }
  return out
}
