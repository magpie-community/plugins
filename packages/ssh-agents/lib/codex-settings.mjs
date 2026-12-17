// Codex-native settings exposed on the generated codex-ssh agent row.
//
// Magpie's agent-plugin contract lets an agent export `settings`: rows in its
// Settings box that read/write values in the agent's `config` file (our
// mirror.json). The service watches mirror.json and folds these values into
// the remote ~/.codex/config.toml when the agent is connected.

export const CODEX_SETTINGS = [
  {
    key: "approval_policy",
    label: "Approval policy",
    labels: { zh: "审批策略" },
    hint: "When Codex asks for approval before running commands.",
    hints: { zh: "Codex 执行命令前何时请求审批。" },
    type: "choice",
    options: [
      { value: "untrusted", label: "Untrusted", labels: { zh: "不可信" } },
      { value: "on-failure", label: "On failure", labels: { zh: "失败时" } },
      { value: "on-request", label: "On request", labels: { zh: "按请求" } },
      { value: "never", label: "Never", labels: { zh: "从不" } },
    ],
    default: "on-request",
    path: "settings.approval_policy",
  },
  {
    key: "sandbox_mode",
    label: "Sandbox mode",
    labels: { zh: "沙盒模式" },
    hint: "How much Codex may change on the remote server.",
    hints: { zh: "Codex 在远端服务器上的写入权限。" },
    type: "choice",
    options: [
      { value: "read-only", label: "Read only", labels: { zh: "只读" } },
      { value: "workspace-write", label: "Workspace write", labels: { zh: "工作区可写" } },
      { value: "danger-full-access", label: "Full access", labels: { zh: "完全访问" } },
    ],
    default: "workspace-write",
    path: "settings.sandbox_mode",
  },
  {
    key: "model_reasoning_effort",
    label: "Reasoning effort",
    labels: { zh: "推理强度" },
    hint: "How hard Codex works through a task.",
    hints: { zh: "Codex 思考问题的强度。" },
    type: "choice",
    options: [
      { value: "minimal", label: "Minimal", labels: { zh: "最少" } },
      { value: "low", label: "Low", labels: { zh: "低" } },
      { value: "medium", label: "Medium", labels: { zh: "中" } },
      { value: "high", label: "High", labels: { zh: "高" } },
      { value: "xhigh", label: "Extra high", labels: { zh: "极高" } },
    ],
    default: "medium",
    path: "settings.model_reasoning_effort",
  },
  {
    key: "model_reasoning_summary",
    label: "Reasoning summary",
    labels: { zh: "推理摘要" },
    type: "choice",
    options: [
      { value: "auto", label: "Auto", labels: { zh: "自动" } },
      { value: "concise", label: "Concise", labels: { zh: "简洁" } },
      { value: "detailed", label: "Detailed", labels: { zh: "详细" } },
      { value: "none", label: "None", labels: { zh: "不显示" } },
    ],
    default: "auto",
    path: "settings.model_reasoning_summary",
  },
  {
    key: "model_verbosity",
    label: "Verbosity",
    labels: { zh: "回复详细程度" },
    type: "choice",
    options: [
      { value: "low", label: "Low", labels: { zh: "简洁" } },
      { value: "medium", label: "Medium", labels: { zh: "适中" } },
      { value: "high", label: "High", labels: { zh: "详细" } },
    ],
    default: "medium",
    path: "settings.model_verbosity",
  },
  {
    key: "personality",
    label: "Personality",
    labels: { zh: "人格风格" },
    type: "choice",
    options: [
      { value: "none", label: "None", labels: { zh: "默认" } },
      { value: "friendly", label: "Friendly", labels: { zh: "友好" } },
      { value: "pragmatic", label: "Pragmatic", labels: { zh: "务实" } },
    ],
    default: "none",
    path: "settings.personality",
  },
  {
    key: "hide_agent_reasoning",
    label: "Hide agent reasoning",
    labels: { zh: "隐藏 Agent 推理" },
    type: "toggle",
    default: false,
    path: "settings.hide_agent_reasoning",
  },
  {
    key: "show_raw_agent_reasoning",
    label: "Show raw agent reasoning",
    labels: { zh: "显示原始推理内容" },
    type: "toggle",
    default: false,
    path: "settings.show_raw_agent_reasoning",
  },
  {
    key: "disable_paste_burst",
    label: "Disable paste burst",
    labels: { zh: "关闭粘贴突发检测" },
    hint: "Turn off Codex's paste-burst grouping in the terminal.",
    hints: { zh: "关闭 Codex 终端里的粘贴分组行为。" },
    type: "toggle",
    default: false,
    path: "settings.disable_paste_burst",
  },
  {
    key: "allow_login_shell",
    label: "Allow login shell",
    labels: { zh: "允许登录 shell" },
    type: "toggle",
    default: true,
    path: "settings.allow_login_shell",
  },
  {
    key: "check_for_update_on_startup",
    label: "Check for updates on startup",
    labels: { zh: "启动时检查更新" },
    type: "toggle",
    default: true,
    path: "settings.check_for_update_on_startup",
  },
  {
    key: "include_apps_instructions",
    label: "Include apps instructions",
    labels: { zh: "包含 Apps 指令" },
    type: "toggle",
    default: true,
    path: "settings.include_apps_instructions",
  },
  {
    key: "include_environment_context",
    label: "Include environment context",
    labels: { zh: "包含环境上下文" },
    type: "toggle",
    default: true,
    path: "settings.include_environment_context",
  },
  {
    key: "suppress_unstable_features_warning",
    label: "Suppress unstable features warning",
    labels: { zh: "关闭实验功能警告" },
    type: "toggle",
    default: false,
    path: "settings.suppress_unstable_features_warning",
  },
  {
    key: "service_tier",
    label: "Service tier",
    labels: { zh: "服务层级" },
    hint: "Optional Codex service_tier value on the remote config (for example priority or ultrafast); empty leaves Codex's default.",
    hints: { zh: "可选的远端 Codex service_tier 值（例如 priority 或 ultrafast）；留空保持 Codex 默认。" },
    type: "text",
    default: "",
    path: "settings.service_tier",
    advanced: true,
  },
  {
    key: "review_model",
    label: "Review model",
    labels: { zh: "审查模型" },
    hint: "Model Codex uses for /review; empty uses Codex's default.",
    hints: { zh: "Codex 执行 /review 时使用的模型；留空使用默认。" },
    type: "text",
    default: "",
    path: "settings.review_model",
    advanced: true,
  },
  {
    key: "default_subagent_model",
    label: "Default subagent model",
    labels: { zh: "子代理默认模型" },
    hint: "Written to [agents] default_subagent_model; empty leaves Codex's choice.",
    hints: { zh: "写入 [agents] default_subagent_model；留空由 Codex 决定。" },
    type: "text",
    default: "",
    path: "settings.default_subagent_model",
    advanced: true,
  },
  {
    key: "default_subagent_reasoning_effort",
    label: "Default subagent effort",
    labels: { zh: "子代理默认推理强度" },
    type: "choice",
    options: [
      { value: "follow", label: "Same as lead", labels: { zh: "跟随主代理" } },
      { value: "minimal", label: "Minimal", labels: { zh: "最少" } },
      { value: "low", label: "Low", labels: { zh: "低" } },
      { value: "medium", label: "Medium", labels: { zh: "中" } },
      { value: "high", label: "High", labels: { zh: "高" } },
      { value: "xhigh", label: "Extra high", labels: { zh: "极高" } },
    ],
    default: "follow",
    path: "settings.default_subagent_reasoning_effort",
    advanced: true,
  },
]

export const CODEX_SETTING_BY_KEY = new Map(CODEX_SETTINGS.map((s) => [s.key, s]))

function settingTable(def) {
  return def.key.startsWith("default_subagent_") ? "agents" : ""
}

function settingTomlKey(def) {
  return def.key
}

// Validate the Codex settings object stored in an exposed entry (or a legacy
// mirror.json): only known keys and values of the schema's type/options pass.
export function sanitizeCodexSettings(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {}
  const out = {}
  for (const def of CODEX_SETTINGS) {
    const v = src[def.key]
    if (v === undefined || v === null) continue
    if (def.type === "toggle") {
      if (typeof v === "boolean") out[def.key] = v
    } else if (def.type === "choice") {
      if (typeof v === "string" && def.options.some((o) => o.value === v)) out[def.key] = v
    } else if (def.type === "text") {
      if (typeof v === "string" && !/[\r\n]/.test(v) && v.length <= 200) {
        const s = v.trim()
        if (s) out[def.key] = s
      }
    }
  }
  return out
}

// The values the user changed, taken from an exposed entry's desired state
// (or a legacy mirror.json). Absent keys leave the remote Codex config
// untouched, matching Magpie's own "defaults are never written" setting rule.
export function codexSettingsFromMirror(raw) {
  const src = raw && typeof raw === "object" && raw.settings && typeof raw.settings === "object" && !Array.isArray(raw.settings) ? raw.settings : {}
  const out = {}
  for (const def of CODEX_SETTINGS) {
    const v = src[def.key]
    if (v === undefined || v === null) continue
    if (def.type === "toggle") {
      if (typeof v === "boolean") out[def.key] = v
    } else if (typeof v === "string" && v !== "") {
      out[def.key] = v
    }
  }
  return out
}

export function codexSettingToml(def, value) {
  const raw = def.type === "toggle" ? (value ? "true" : "false") : JSON.stringify(String(value))
  return { table: settingTable(def), key: settingTomlKey(def), raw }
}
