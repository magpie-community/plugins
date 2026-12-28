// English source strings, localized from magpie.theme.lang.
// No page-local language preference or storage.
(function () {
  "use strict"

  var ZH = {
    "Session Title": "会话命名",
    "Format automatic session titles across Claude Desktop, Claude Code, Codex, and DeepSeek Harness (dsh).": "按你自己的命名规则统一格式化 Claude Desktop、Claude Code、Codex 与 DeepSeek Harness (dsh) 的自动会话标题。",
    "Enabled": "已启用",
    "Paused": "已暂停",
    "Live preview": "实时预览",
    "Custom prompt template is active and overrides the built-in format rule below.": "当前已启用完整提示词模板，将覆盖下方的格式规则。",
    "branch": "分支",
    "Session title settings": "会话命名设置",
    "Presets": "预设风格",
    "One-click starting styles; tweak any field below.": "一键切换起始风格，下方任意字段均可微调。",
    "ZH Dated": "中文日期",
    "EN Dated": "英文日期",
    "Compact": "简洁标签",
    "Clean ZH": "纯中文主题",
    "Clean EN": "纯英文主题",
    "Targets": "生效范围",
    "Choose which clients' title requests are rewritten.": "选择要改写哪些客户端的自动命名请求。",
    "Claude Desktop · Code": "Claude Desktop · Code",
    "Coding session titles and git branch names (<title> / <branch>).": "代码会话标题与 Git 分支名（<title> / <branch>）。",
    "Claude Code CLI": "Claude Code CLI",
    'Terminal session titles (opt-in; rewrites title system block while preserving billing/identity blocks, JSON {"title"}).': '终端会话标题（按需开启；仅替换标题系统块并保留 billing/身份块，输出 JSON {"title"}）。',
    "Codex": "Codex",
    'Codex CLI & Desktop thread titles (opt-in; keeps base instructions & JSON {"title"} schema).': 'Codex CLI 与桌面端会话标题（按需开启；保留原始 instructions 与 JSON {"title"} 契约）。',
    "DeepSeek Harness (dsh)": "DeepSeek Harness (dsh)",
    "DSH automatic session titles (opt-in; first-prompt & all-prompts on Anthropic/Chat).": "DSH 自动会话标题（按需开启；支持 Anthropic/Chat 协议下的首轮与多轮更新）。",
    "Claude Desktop · Chat & Cowork": "Claude Desktop · Chat 与 Cowork",
    "General chat session titles (<title> only).": "常规对话会话标题（仅 <title>）。",
    "Title rule": "命名规则",
    "Placeholders are filled or instructed in the prompt.": "占位符会自动替换或写入提示词规则。",
    "Format line": "格式模板",
    "Tip: U+4E28 丨 survives NFKC normalization in Claude Desktop, unlike full-width ｜.": "提示：U+4E28「丨」可绕过 Claude Desktop 的 NFKC 折叠，全角「｜」会被折成半角。",
    "Date format": "日期格式",
    "Timezone offset": "时区偏移",
    "Local (e.g. +08:00 or UTC)": "本机时区（如 +08:00 或 UTC）",
    "Topic language": "主题语言",
    "Chinese (zh)": "中文（zh）",
    "Match description (auto)": "跟随输入语言（auto）",
    "English (en)": "英文（en）",
    "Japanese": "日语",
    "Korean": "韩语",
    "Max topic length": "主题最大字数",
    "Allowed verbs": "可选动词表",
    "Space or comma separated verbs": "用空格或逗号分隔多个动词",
    "Used when the format line contains {verb}. Separate with spaces or commas.": "当格式模板包含 {verb} 时生效，用空格或逗号分隔。",
    "Output & cleanup": "输出与清洗",
    "Keep sidebar titles and git branches clean.": "保证侧边栏标题和分支名整洁合规。",
    "Generate git branch name": "同时生成 Git 分支名",
    "Ask for a lowercase ASCII branch in <branch> tags for coding sessions.": "代码会话同时生成小写英文 <branch> 分支名。",
    "Branch prefix": "分支前缀",
    "Sanitize non-streamed replies": "清洗非流式回复",
    "Opt-in: strip stray quotes or code fences, fix ｜ to 丨, and normalize branch slugs on buffered JSON replies (does not alter SSE streams).": "按需开启：在非流式 JSON 回复中去除多余引号/代码块、将 ｜ 修正为 丨、规范化分支名（不影响 SSE 流式响应）。",
    "Short-prompt title fallback": "短消息首轮兜底命名",
    "Opt-in: when an opening Claude Desktop message is too short for automatic naming, append a cache-stable reminder to call set_session_title once.": "按需开启：当 Claude Desktop 首条消息过短导致跳过自动命名时，附加保持缓存稳定的提示，让模型顺手调用 set_session_title 命名一次。",
    "Short-prompt threshold (chars)": "短消息字数阈值",
    "Advanced": "高级选项",
    "Agents filter": "Agent 过滤",
    "All agents (e.g. claude-desktop, claude)": "全部 Agent（如 claude-desktop, claude）",
    "Models filter": "模型过滤",
    "All models (e.g. haiku, sonnet)": "全部模型（如 haiku, sonnet）",
    "Fixed date override": "固定日期覆盖",
    "Empty uses today's date": "留空则使用当天日期",
    "Desktop system matcher": "Desktop system 匹配串",
    "Desktop Code prompt matcher": "Desktop Code prompt 匹配串",
    "Full prompt template": "完整提示词模板",
    "Leave empty to use the format rule above. Placeholders: {today}, {session_description}, {verbs}, {rule}": "留空则使用上方格式规则。可用占位符：{today}、{session_description}、{verbs}、{rule}",
    "Extra JSON options (such as custom matchers or examples) are preserved when you save.": "保存时会保留你在 JSON 中配置的其他字段（如自定义 matchers 或 examples）。",
    "Reading settings…": "正在读取设置…",
    "Ready. Edit any rule and save.": "已就绪。调整规则后点击保存。",
    "Unsaved changes.": "有未保存的更改。",
    "No unsaved changes.": "没有未保存的更改。",
    "Reset defaults": "恢复默认",
    "Save changes": "保存更改",
    "Saving…": "正在保存…",
    "Saved.": "已保存。",
    "Reset to defaults (unsaved).": "已恢复默认值（尚未保存）。",
    "Could not save. Nothing was written; try again.": "保存失败，未写入任何改动，请重试。",
    "Could not read settings; reopen the page.": "无法读取设置，请重新打开页面。",
    "Configuration bridge unavailable; view only.": "配置桥接不可用，当前仅可预览。",
    "JavaScript is required to edit session title settings.": "需要启用 JavaScript 才能编辑会话命名设置。",
    "{n} verbs": "{n} 个动词",
    "custom": "自定义",
  }

  function normalize(value) {
    var lower = String(value || "").toLowerCase()
    return lower === "zh" || lower === "zh-cn" || lower === "zh-hans" ? "zh" : "en"
  }

  function languageTag(value) {
    var lower = String(value || "").toLowerCase()
    if (lower === "zh-tw" || lower === "zh-hant") return "zh-TW"
    return lang === "zh" ? "zh-CN" : "en"
  }

  var lang = "en"
  var listeners = []
  var sourceText = typeof WeakMap === "undefined" ? null : new WeakMap()
  var translatedText = typeof WeakMap === "undefined" ? null : new WeakMap()
  var sourcePlaceholder = typeof WeakMap === "undefined" ? null : new WeakMap()

  function translate(root) {
    if (!root) return
    if (root.nodeType === 3) {
      if (sourceText && translatedText && root.nodeValue !== translatedText.get(root)) {
        sourceText.delete(root)
      }
      var text = sourceText ? sourceText.get(root) : root.nodeValue
      if (text === undefined) {
        text = root.nodeValue
        if (sourceText) sourceText.set(root, text)
      }
      var trimmed = text.trim()
      var next = lang === "zh" && ZH[trimmed] ? text.replace(trimmed, ZH[trimmed]) : text
      if (translatedText) translatedText.set(root, next)
      root.nodeValue = next
      return
    }
    if (root.nodeType !== 1 || root.tagName === "SCRIPT" || root.tagName === "STYLE") return
    if (typeof root.placeholder === "string" && root.placeholder) {
      var origPh = sourcePlaceholder ? sourcePlaceholder.get(root) : root.placeholder
      if (origPh === undefined) {
        origPh = root.placeholder
        if (sourcePlaceholder) sourcePlaceholder.set(root, origPh)
      }
      root.placeholder = lang === "zh" && ZH[origPh] ? ZH[origPh] : origPh
    }
    var child = root.firstChild
    while (child) {
      translate(child)
      child = child.nextSibling
    }
  }

  function applyTheme(theme) {
    lang = normalize(theme && theme.lang)
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = languageTag(theme && theme.lang)
      document.title = lang === "zh" ? "会话命名" : "Session Title"
      translate(document.body)
    }
    listeners.forEach(function (listener) {
      listener(lang)
    })
  }

  globalThis.SessionTitleI18n = {
    get lang() {
      return lang
    },
    t: function (text) {
      return lang === "zh" ? ZH[text] || text : text
    },
    onChange: function (listener) {
      if (typeof listener === "function") listeners.push(listener)
    },
  }

  var host = globalThis.magpie
  applyTheme(host && host.theme)
  if (host) {
    if (host.ready && typeof host.ready.then === "function") {
      host.ready.then(applyTheme).catch(function () {})
    }
    if (typeof host.onTheme === "function") host.onTheme(applyTheme)
  }
})()
