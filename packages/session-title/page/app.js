(function () {
  "use strict"

  var i18n = globalThis.SessionTitleI18n
  var t = function (text) { return i18n ? i18n.t(text) : text }
  var byId = function (id) { return document.getElementById(id) }

  var ZH_VERBS = (
    "调研 排查 优化 开发 修复 配置 部署 测试 分析 整理 设计 编写 审查 规划 咨询 " +
    "调试 迁移 备份 同步 监控 评估 搭建 评审 学习 讨论 使用 验证 重构 采集 生成"
  ).split(" ")

  var EN_VERBS = [
    "Research", "Debug", "Optimize", "Build", "Fix", "Config",
    "Deploy", "Test", "Analyze", "Design", "Write", "Review",
    "Plan", "Refactor", "Migrate", "Audit", "Learn", "Setup",
  ]

  var COMPACT_VERBS = ["Fix", "Feat", "Refactor", "Docs", "Test", "Ops", "Research", "Review"]

  var PRESETS = {
    "zh-dated": {
      rule: "{date} | {verb}丨{topic}",
      verbs: ZH_VERBS,
      topicMaxChars: 12,
      topicLanguage: "zh",
      dateFormat: "M.D",
    },
    "en-dated": {
      rule: "{date} | {verb}: {topic}",
      verbs: EN_VERBS,
      topicMaxChars: 40,
      topicLanguage: "en",
      dateFormat: "M.D",
    },
    compact: {
      rule: "[{verb}] {topic}",
      verbs: COMPACT_VERBS,
      topicMaxChars: 40,
      topicLanguage: "auto",
      dateFormat: "M.D",
    },
    "clean-zh": {
      rule: "{topic}",
      verbs: [],
      topicMaxChars: 14,
      topicLanguage: "zh",
      dateFormat: "M.D",
    },
    "clean-en": {
      rule: "{topic}",
      verbs: [],
      topicMaxChars: 48,
      topicLanguage: "en",
      dateFormat: "M.D",
    },
  }

  var PRESET_IDS = ["zh-dated", "en-dated", "compact", "clean-zh", "clean-en"]
  var DEFAULT_TARGETS = ["claude-desktop-code"]
  var DEFAULT_SYSTEM_INCLUDES = "You write short session titles"
  var DEFAULT_PROMPT_INCLUDES = "git branch name for a coding session"

  var form = byId("settingsForm")
  var fieldset = byId("settingsFieldset")
  var enabledToggle = byId("enabledToggle")
  var enabledLabel = byId("enabledLabel")
  var previewBadge = byId("previewBadge")
  var customPromptNotice = byId("customPromptNotice")
  var previewTitle1 = byId("previewTitle1")
  var previewTitle2 = byId("previewTitle2")
  var previewBranchRow = byId("previewBranchRow")
  var previewBranch1 = byId("previewBranch1")

  var targetDesktopCode = byId("targetDesktopCode")
  var targetClaudeCode = byId("targetClaudeCode")
  var targetCodex = byId("targetCodex")
  var targetDsh = byId("targetDsh")
  var targetDesktopChat = byId("targetDesktopChat")

  var ruleInput = byId("ruleInput")
  var dateFormatInput = byId("dateFormatInput")
  var timezoneOffsetInput = byId("timezoneOffsetInput")
  var topicLanguageSelect = byId("topicLanguageSelect")
  var topicMaxCharsInput = byId("topicMaxCharsInput")
  var verbsField = byId("verbsField")
  var verbsInput = byId("verbsInput")
  var verbsCount = byId("verbsCount")

  var branchToggle = byId("branchToggle")
  var branchPrefixInput = byId("branchPrefixInput")
  var sanitizeToggle = byId("sanitizeToggle")
  var shortPromptFallbackToggle = byId("shortPromptFallbackToggle")
  var shortPromptThresholdInput = byId("shortPromptThresholdInput")

  var agentsInput = byId("agentsInput")
  var modelsInput = byId("modelsInput")
  var todayInput = byId("todayInput")
  var systemIncludesInput = byId("systemIncludesInput")
  var promptIncludesInput = byId("promptIncludesInput")
  var promptInput = byId("promptInput")
  var preservedNote = byId("preservedNote")

  var formMessage = byId("formMessage")
  var resetButton = byId("resetButton")
  var saveButton = byId("saveButton")

  var rawOptions = {}
  var savedSnapshot = ""
  var activePreset = "zh-dated"
  var dropSavedExamples = false
  var loaded = false
  var saving = false
  var dirty = false
  var lastMessage = ["Reading settings…", false]

  function setMessage(text, isError) {
    lastMessage = [text, isError === true]
    if (!formMessage) return
    formMessage.textContent = t(text)
    formMessage.className = "form-message" + (isError ? " error" : "")
  }

  function parseList(text) {
    var s = String(text || "").trim()
    if (!s) return []
    var parts = s.split(/[\s,，、;；]+/)
    var seen = Object.create(null)
    var out = []
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim()
      if (p && !seen[p]) {
        seen[p] = true
        out.push(p)
      }
    }
    return out
  }

  function pad2(n) {
    return n < 10 ? "0" + n : "" + n
  }

  function parseTzMinutes(raw) {
    var s = String(raw || "").trim().toUpperCase()
    if (!s) return null
    if (s === "Z" || s === "UTC" || s === "GMT") return 0
    var m = /^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(s)
    if (!m) {
      var n = Number(s)
      if (isFinite(n) && n >= -14 && n <= 14) return Math.round(n * 60)
      return null
    }
    var sign = m[1] === "-" ? -1 : 1
    var h = parseInt(m[2], 10)
    var min = m[3] ? parseInt(m[3], 10) : 0
    if (h > 14 || min >= 60) return null
    return sign * (h * 60 + min)
  }

  function formatDate(format, tzOffset, fixedToday) {
    var fixed = String(fixedToday || "").trim()
    if (fixed) return fixed
    var now = new Date()
    var mins = parseTzMinutes(tzOffset)
    var y, m, d
    if (mins !== null) {
      var shifted = new Date(now.getTime() + mins * 60000)
      y = shifted.getUTCFullYear()
      m = shifted.getUTCMonth() + 1
      d = shifted.getUTCDate()
    } else {
      y = now.getFullYear()
      m = now.getMonth() + 1
      d = now.getDate()
    }
    var y4 = "" + y
    var y2 = y4.slice(-2)
    return String(format || "M.D").replace(/YYYY|YY|MM|DD|M|D/g, function (tok) {
      if (tok === "YYYY") return y4
      if (tok === "YY") return y2
      if (tok === "MM") return pad2(m)
      if (tok === "DD") return pad2(d)
      if (tok === "M") return "" + m
      return "" + d
    })
  }

  function readTargetsFromUI() {
    var out = []
    if (targetDesktopCode && targetDesktopCode.checked) out.push("claude-desktop-code")
    if (targetClaudeCode && targetClaudeCode.checked) out.push("claude-code")
    if (targetCodex && targetCodex.checked) out.push("codex")
    if (targetDsh && targetDsh.checked) out.push("dsh")
    if (targetDesktopChat && targetDesktopChat.checked) out.push("claude-desktop-chat")
    return out
  }

  function readFormState() {
    var maxChars = parseInt(topicMaxCharsInput ? topicMaxCharsInput.value : "12", 10)
    if (!isFinite(maxChars) || maxChars < 1) maxChars = PRESETS[activePreset].topicMaxChars
    if (maxChars > 200) maxChars = 200

    var shortThreshold = parseInt(shortPromptThresholdInput ? shortPromptThresholdInput.value : "10", 10)
    if (!isFinite(shortThreshold) || shortThreshold < 1) shortThreshold = 10
    if (shortThreshold > 200) shortThreshold = 200

    return {
      enabled: enabledToggle ? enabledToggle.checked === true : true,
      preset: activePreset,
      targets: readTargetsFromUI(),
      rule: ruleInput ? ruleInput.value : PRESETS["zh-dated"].rule,
      verbs: parseList(verbsInput ? verbsInput.value : ""),
      dateFormat: dateFormatInput && dateFormatInput.value.trim() ? dateFormatInput.value.trim() : "M.D",
      timezoneOffset: timezoneOffsetInput ? timezoneOffsetInput.value.trim() : "",
      topicLanguage: topicLanguageSelect && topicLanguageSelect.value ? topicLanguageSelect.value : "zh",
      topicMaxChars: maxChars,
      branch: branchToggle ? branchToggle.checked === true : true,
      branchPrefix: branchPrefixInput && branchPrefixInput.value.trim() ? branchPrefixInput.value.trim() : "claude/",
      sanitizeResponse: sanitizeToggle ? sanitizeToggle.checked === true : false,
      shortPromptFallback: shortPromptFallbackToggle ? shortPromptFallbackToggle.checked === true : false,
      shortPromptThreshold: shortThreshold,
      agents: parseList(agentsInput ? agentsInput.value : ""),
      models: parseList(modelsInput ? modelsInput.value : ""),
      today: todayInput ? todayInput.value.trim() : "",
      systemIncludes: systemIncludesInput && systemIncludesInput.value ? systemIncludesInput.value : DEFAULT_SYSTEM_INCLUDES,
      promptIncludes: promptIncludesInput && promptIncludesInput.value ? promptIncludesInput.value : DEFAULT_PROMPT_INCLUDES,
      prompt: promptInput ? promptInput.value : "",
      dropSavedExamples: dropSavedExamples,
    }
  }

  function buildNextOptions(state) {
    var next = Object.assign({}, rawOptions)
    next.enabled = state.enabled
    next.preset = state.preset
    next.targets = state.targets
    next.rule = state.rule.trim() ? state.rule : PRESETS[state.preset].rule
    next.verbs = state.verbs
    next.dateFormat = state.dateFormat
    if (state.timezoneOffset) next.timezoneOffset = state.timezoneOffset
    else delete next.timezoneOffset
    next.topicLanguage = state.topicLanguage
    next.topicMaxChars = state.topicMaxChars
    next.branch = state.branch
    next.branchPrefix = state.branchPrefix
    next.sanitizeResponse = state.sanitizeResponse
    next.shortPromptFallback = state.shortPromptFallback
    if (state.shortPromptFallback || state.shortPromptThreshold !== 10) {
      next.shortPromptThreshold = state.shortPromptThreshold
    } else {
      delete next.shortPromptThreshold
    }
    if (state.agents.length) next.agents = state.agents
    else delete next.agents
    if (state.models.length) next.models = state.models
    else delete next.models
    next.today = state.today
    next.systemIncludes = state.systemIncludes
    next.promptIncludes = state.promptIncludes
    next.prompt = state.prompt
    if (state.dropSavedExamples) delete next.examples
    return next
  }

  function ensureLanguageOption(langVal) {
    if (!topicLanguageSelect || !langVal) return
    var opts = topicLanguageSelect.options
    if (opts && typeof opts.length === "number") {
      for (var i = 0; i < opts.length; i++) {
        if (opts[i] && opts[i].value === langVal) return
      }
    }
    if (typeof document.createElement === "function" && typeof topicLanguageSelect.appendChild === "function") {
      var opt = document.createElement("option")
      opt.value = langVal
      opt.textContent = langVal
      topicLanguageSelect.appendChild(opt)
    }
  }

  function applyStateToUI(opts) {
    var presetName = typeof opts.preset === "string" && PRESETS[opts.preset] ? opts.preset : "zh-dated"
    activePreset = presetName
    var preset = PRESETS[presetName]

    if (enabledToggle) enabledToggle.checked = opts.enabled !== false

    var targets = Array.isArray(opts.targets) ? opts.targets : DEFAULT_TARGETS
    if (targetDesktopCode) targetDesktopCode.checked = targets.indexOf("claude-desktop-code") >= 0
    if (targetClaudeCode) targetClaudeCode.checked = targets.indexOf("claude-code") >= 0
    if (targetCodex) targetCodex.checked = targets.indexOf("codex") >= 0
    if (targetDsh) targetDsh.checked = targets.indexOf("dsh") >= 0
    if (targetDesktopChat) targetDesktopChat.checked = targets.indexOf("claude-desktop-chat") >= 0

    if (ruleInput) ruleInput.value = typeof opts.rule === "string" && opts.rule.trim() ? opts.rule : preset.rule
    var verbs = Array.isArray(opts.verbs) ? opts.verbs : preset.verbs
    if (verbsInput) verbsInput.value = verbs.join(" ")
    if (dateFormatInput) dateFormatInput.value = typeof opts.dateFormat === "string" && opts.dateFormat.trim() ? opts.dateFormat : preset.dateFormat
    if (timezoneOffsetInput) timezoneOffsetInput.value = opts.timezoneOffset != null ? String(opts.timezoneOffset) : ""

    var topicLang = typeof opts.topicLanguage === "string" && opts.topicLanguage.trim() ? opts.topicLanguage.trim() : preset.topicLanguage
    ensureLanguageOption(topicLang)
    if (topicLanguageSelect) topicLanguageSelect.value = topicLang

    var maxChars = typeof opts.topicMaxChars === "number" && isFinite(opts.topicMaxChars) && opts.topicMaxChars >= 1
      ? Math.min(200, Math.floor(opts.topicMaxChars))
      : preset.topicMaxChars
    if (topicMaxCharsInput) topicMaxCharsInput.value = String(maxChars)

    if (branchToggle) branchToggle.checked = opts.branch !== false
    if (branchPrefixInput) branchPrefixInput.value = typeof opts.branchPrefix === "string" && opts.branchPrefix.trim() ? opts.branchPrefix : "claude/"
    if (sanitizeToggle) sanitizeToggle.checked = opts.sanitizeResponse === true
    if (shortPromptFallbackToggle) shortPromptFallbackToggle.checked = opts.shortPromptFallback === true
    var shortThreshold = typeof opts.shortPromptThreshold === "number" && isFinite(opts.shortPromptThreshold) && opts.shortPromptThreshold >= 1
      ? Math.min(200, Math.floor(opts.shortPromptThreshold))
      : 10
    if (shortPromptThresholdInput) shortPromptThresholdInput.value = String(shortThreshold)

    if (agentsInput) agentsInput.value = Array.isArray(opts.agents) ? opts.agents.join(", ") : ""
    if (modelsInput) modelsInput.value = Array.isArray(opts.models) ? opts.models.join(", ") : ""
    if (todayInput) todayInput.value = typeof opts.today === "string" ? opts.today : ""
    if (systemIncludesInput) systemIncludesInput.value = typeof opts.systemIncludes === "string" && opts.systemIncludes ? opts.systemIncludes : DEFAULT_SYSTEM_INCLUDES
    if (promptIncludesInput) promptIncludesInput.value = typeof opts.promptIncludes === "string" && opts.promptIncludes ? opts.promptIncludes : DEFAULT_PROMPT_INCLUDES
    if (promptInput) promptInput.value = typeof opts.prompt === "string" ? opts.prompt : ""

    var hasExtra = (Array.isArray(opts.matchers) && opts.matchers.length > 0) ||
      (Array.isArray(opts.examples) && opts.examples.length > 0)
    if (preservedNote) preservedNote.hidden = !hasExtra

    dropSavedExamples = false
  }

  function renderPreview() {
    var state = readFormState()
    if (enabledLabel) enabledLabel.textContent = t(state.enabled ? "Enabled" : "Paused")
    if (customPromptNotice) customPromptNotice.hidden = !state.prompt.trim()
    if (branchPrefixInput) branchPrefixInput.disabled = !loaded || saving || !state.branch
    if (shortPromptThresholdInput) shortPromptThresholdInput.disabled = !loaded || saving || !state.shortPromptFallback

    var usesVerb = state.rule.indexOf("{verb}") >= 0
    if (verbsField) verbsField.className = "field" + (usesVerb ? "" : " dimmed")
    if (verbsCount) {
      verbsCount.textContent = t("{n} verbs").replace("{n}", String(state.verbs.length))
    }

    var date = formatDate(state.dateFormat, state.timezoneOffset, state.today)
    var isZh = state.topicLanguage === "zh"
    var pickVerb = function (preferred, fallbackIndex, fallbackWord) {
      for (var k = 0; k < preferred.length; k++) {
        if (state.verbs.indexOf(preferred[k]) >= 0) return preferred[k]
      }
      return state.verbs[fallbackIndex] || state.verbs[0] || fallbackWord
    }
    var v1 = isZh ? pickVerb(["排查", "修复"], 0, "排查") : pickVerb(["Debug", "Fix"], 0, "Debug")
    var v2 = isZh ? pickVerb(["调研", "分析"], 1, "调研") : pickVerb(["Research", "Analyze"], 1, "Research")
    var topic1 = isZh ? "移动端登录按钮失效" : "Mobile login button"
    var topic2 = isZh ? "竞品语音方向" : "Competitor voice AI"
    var rule = state.rule.trim() || PRESETS[activePreset].rule

    var fill = function (verb, topic) {
      return rule.replace(/\{(date|today|verb|topic)\}/g, function (m, k) {
        if (k === "date" || k === "today") return date
        if (k === "verb") return verb
        return topic
      })
    }

    if (previewTitle1) previewTitle1.textContent = fill(v1, topic1)
    if (previewTitle2) previewTitle2.textContent = fill(v2, topic2)
    if (previewBranchRow) previewBranchRow.hidden = !state.branch
    if (previewBranch1) previewBranch1.textContent = state.branchPrefix + "mobile-login-button-bug"

    var presetMatched = ""
    for (var i = 0; i < PRESET_IDS.length; i++) {
      var id = PRESET_IDS[i]
      var p = PRESETS[id]
      var btn = byId("preset-" + id)
      var isSame = state.rule === p.rule && state.topicLanguage === p.topicLanguage && state.dateFormat === p.dateFormat
      if (isSame && !presetMatched) presetMatched = id
      if (btn) btn.className = "preset-btn" + (isSame ? " active" : "")
    }
    if (previewBadge) previewBadge.textContent = presetMatched ? presetMatched : t("custom")
  }

  function updateControls() {
    var unavailable = !loaded || saving
    if (fieldset) fieldset.disabled = unavailable
    if (enabledToggle) enabledToggle.disabled = unavailable
    if (saveButton) {
      saveButton.disabled = unavailable || !dirty
      saveButton.textContent = t(saving ? "Saving…" : "Save changes")
    }
    if (resetButton) resetButton.disabled = unavailable
    if (branchPrefixInput) branchPrefixInput.disabled = unavailable || !(branchToggle && branchToggle.checked)
    if (shortPromptThresholdInput) shortPromptThresholdInput.disabled = unavailable || !(shortPromptFallbackToggle && shortPromptFallbackToggle.checked)
  }

  function checkDirty() {
    var next = buildNextOptions(readFormState())
    dirty = JSON.stringify(next) !== savedSnapshot
    if (loaded && !saving) {
      setMessage(dirty ? "Unsaved changes." : "No unsaved changes.")
    }
    renderPreview()
    updateControls()
  }

  function applyPreset(id) {
    var p = PRESETS[id]
    if (!p) return
    activePreset = id
    dropSavedExamples = true
    if (ruleInput) ruleInput.value = p.rule
    if (verbsInput) verbsInput.value = p.verbs.join(" ")
    if (topicMaxCharsInput) topicMaxCharsInput.value = String(p.topicMaxChars)
    ensureLanguageOption(p.topicLanguage)
    if (topicLanguageSelect) topicLanguageSelect.value = p.topicLanguage
    if (dateFormatInput) dateFormatInput.value = p.dateFormat
    checkDirty()
  }

  function resetDefaults() {
    if (!loaded || saving) return
    dropSavedExamples = true
    applyStateToUI({
      enabled: true,
      preset: "zh-dated",
      targets: DEFAULT_TARGETS,
      branch: true,
      branchPrefix: "claude/",
      sanitizeResponse: false,
      shortPromptFallback: false,
      shortPromptThreshold: 10,
      systemIncludes: DEFAULT_SYSTEM_INCLUDES,
      promptIncludes: DEFAULT_PROMPT_INCLUDES,
      prompt: "",
      today: "",
    })
    dropSavedExamples = true
    var next = buildNextOptions(readFormState())
    dirty = JSON.stringify(next) !== savedSnapshot
    setMessage(dirty ? "Reset to defaults (unsaved)." : "No unsaved changes.")
    renderPreview()
    updateControls()
  }

  function insertToken(token) {
    if (!ruleInput || !loaded || saving) return
    var cur = ruleInput.value || ""
    var start = typeof ruleInput.selectionStart === "number" ? ruleInput.selectionStart : cur.length
    var end = typeof ruleInput.selectionEnd === "number" ? ruleInput.selectionEnd : cur.length
    ruleInput.value = cur.slice(0, start) + token + cur.slice(end)
    if (typeof ruleInput.focus === "function") ruleInput.focus()
    checkDirty()
  }

  function applyLoadedOptions(current) {
    rawOptions = current && typeof current === "object" && !Array.isArray(current) ? current : {}
    applyStateToUI(rawOptions)
    savedSnapshot = JSON.stringify(buildNextOptions(readFormState()))
    dirty = false
    renderPreview()
    updateControls()
  }

  function save(event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault()
    if (!loaded || saving) return
    var next = buildNextOptions(readFormState())
    saving = true
    setMessage("Saving…")
    updateControls()
    Promise.resolve()
      .then(function () { return globalThis.magpie.options.set(next) })
      .then(function (saved) {
        applyLoadedOptions(saved && typeof saved === "object" ? saved : next)
        setMessage("Saved.")
      })
      .catch(function () {
        setMessage("Could not save. Nothing was written; try again.", true)
      })
      .then(function () {
        saving = false
        updateControls()
      })
  }

  var watchInputs = [
    enabledToggle, targetDesktopCode, targetClaudeCode, targetCodex, targetDsh, targetDesktopChat,
    ruleInput, dateFormatInput, timezoneOffsetInput, topicLanguageSelect,
    topicMaxCharsInput, verbsInput, branchToggle, branchPrefixInput,
    sanitizeToggle, shortPromptFallbackToggle, shortPromptThresholdInput, agentsInput, modelsInput, todayInput,
    systemIncludesInput, promptIncludesInput, promptInput,
  ]
  for (var i = 0; i < watchInputs.length; i++) {
    var el = watchInputs[i]
    if (!el) continue
    el.addEventListener("input", checkDirty)
    el.addEventListener("change", checkDirty)
  }

  for (var pIdx = 0; pIdx < PRESET_IDS.length; pIdx++) {
    ;(function (id) {
      var btn = byId("preset-" + id)
      if (btn) btn.addEventListener("click", function () { applyPreset(id) })
    })(PRESET_IDS[pIdx])
  }

  var chips = [
    ["chipDate", "{date}"],
    ["chipVerb", "{verb}"],
    ["chipTopic", "{topic}"],
    ["chipBar", "丨"],
  ]
  for (var cIdx = 0; cIdx < chips.length; cIdx++) {
    ;(function (id, tok) {
      var el = byId(id)
      if (el) el.addEventListener("click", function () { insertToken(tok) })
    })(chips[cIdx][0], chips[cIdx][1])
  }

  if (resetButton) resetButton.addEventListener("click", resetDefaults)
  // Sandboxed frame has CSP form-action 'none'; handle click and submit directly.
  if (saveButton) saveButton.addEventListener("click", save)
  if (form) form.addEventListener("submit", save)

  if (i18n) {
    i18n.onChange(function () {
      renderPreview()
      updateControls()
      setMessage(lastMessage[0], lastMessage[1])
    })
  }

  renderPreview()

  var host = globalThis.magpie
  if (!host || !host.options || typeof host.options.get !== "function" || typeof host.options.set !== "function") {
    setMessage("Configuration bridge unavailable; view only.", true)
    updateControls()
    return
  }

  Promise.resolve()
    .then(function () { return host.options.get() })
    .then(function (current) {
      loaded = true
      applyLoadedOptions(current)
      setMessage("Ready. Edit any rule and save.")
    })
    .catch(function () {
      loaded = false
      setMessage("Could not read settings; reopen the page.", true)
      updateControls()
    })
})()
