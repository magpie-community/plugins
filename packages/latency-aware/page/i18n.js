// English source strings, localized from magpie.theme.lang.
// No page-local language preference and no storage.
(function () {
  "use strict"

  var ZH = {
    "Latency-Aware Pace": "延迟感知额度路由",
    "Settings for the latency-aware/pace routing: it orders a pool by quota pace among the seats it has measured fast enough, and sends the seats that went slow lately last.": "延迟感知额度路由的设置：在一个池子里按额度剩余速度排列测过够快的座位，把最近变慢的排到最后。",
    "Start from a preset": "从预设开始",
    "How strict to be about slowness": "对「慢」的严格程度",
    "Choose one…": "选择一项…",
    "Relaxed: 3× the fastest, slow past 30 s": "宽松：最快座位的 3 倍，超过 30 秒算慢",
    "Balanced: 2× the fastest, slow past 15 s": "均衡：最快座位的 2 倍，超过 15 秒算慢",
    "Strict: 1.5× the fastest, slow past 8 s": "严格：最快座位的 1.5 倍，超过 8 秒算慢",
    "Picking one fills the numbers below. Nothing is saved until you press Save.": "选中后只填入下面的数字，按「保存」才会生效。",
    "Cutoff": "门槛",
    "Slow when this many times slower than the fastest seat": "比最快座位慢多少倍算慢",
    "Floor in seconds: below this nothing counts as slow": "下限（秒）：低于它不算慢",
    "Slow on its own above, in seconds": "单独超过多少秒算慢",
    "Samples": "样本",
    "Keep a speed sample for, in minutes": "速度样本保留多少分钟",
    "Log the order with each seat's median and group, once a second": "打印排序与每个座位的中位数、分组，每秒最多一行",
    "Seeds": "基线（seeds）",
    "A fallback median per provider, used before that provider has a fresh sample. One per line as provider=ms. The plugin logs a line to copy every 15 minutes.": "每个供应商一个兜底中位数，在有新样本之前使用。每行一个，写成 provider=ms。插件每 15 分钟在日志里打一行可复制的值。",
    "Reading settings…": "正在读取设置…",
    "Save changes": "保存更改",
    "JavaScript is required to change settings.": "需要启用 JavaScript 才能更改设置。",
    "Saving…": "正在保存…",
    "Saved.": "已保存。",
    "Could not save. Nothing was written; try again.": "保存失败，尚未写入任何内容，请重试。",
    "Configuration bridge unavailable; view only.": "配置桥接不可用，当前只能查看。",
    "Could not read settings; reopen the page.": "设置读取失败，请重新打开页面。",
    "Pick a preset or edit the numbers, then Save.": "选择预设或直接改数字，然后保存。",
    "Preset filled in. Press Save to apply it.": "已填入预设，按「保存」生效。",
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
      document.title = lang === "zh" ? "延迟感知额度路由" : "Latency-Aware Pace"
      translate(document.body)
    }
    listeners.forEach(function (listener) { listener(lang) })
  }

  globalThis.LatencyAwareI18n = {
    get lang() { return lang },
    t: function (text) { return lang === "zh" ? ZH[text] || text : text },
    onChange: function (listener) {
      if (typeof listener === "function") listeners.push(listener)
    },
  }

  var host = globalThis.magpie
  applyTheme(host && host.theme)
  if (host) {
    if (host.ready && typeof host.ready.then === "function") host.ready.then(applyTheme).catch(function () {})
    if (typeof host.onTheme === "function") host.onTheme(applyTheme)
  }
})()