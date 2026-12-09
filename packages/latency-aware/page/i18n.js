// English source strings, localized from magpie.theme.lang.
// No page-local language preference and no storage.
(function () {
  "use strict"

  var ZH = {
    "Latency-Aware Pace": "延迟感知额度路由",
    "Decides which account or key a group's request goes to first. It prefers the ones that have been answering fast; among those, the one whose allowance expires soonest goes first. A provider that has been slow lately is not disabled — it is tried only after the others.": "决定一个组里的请求先发给谁：优先给最近回得快的账号或 key；同一批里，额度快到期作废的先上。最近变慢的不会被停用，只是排到最后，前面的都用不了才轮到它。",
    "How strict should it be?": "要多严格？",
    "Pick a starting point": "先选一个档位",
    "Choose one…": "选择一项…",
    "Relaxed: slow at 3× the fastest, or over 30 s": "宽松：慢到 3 倍或超过 30 秒",
    "Balanced: 2× the fastest, or over 15 s": "均衡：慢到 2 倍或超过 15 秒",
    "Strict: 1.5× the fastest, or over 8 s": "严格：慢到 1.5 倍或超过 8 秒",
    "Stricter means more providers count as slow sooner. This only fills the numbers below; press Save to apply.": "越严格，越多账号会较早被判为慢。这里只填入下面的数字，按「保存」才生效。",
    "What counts as slow": "慢到什么程度算慢",
    "Two lines: a relative one (this many times the fastest, never below the floor) and an absolute one. Past either, a provider counts as slow and is tried last.": "两条线：相对线（最快那个的若干倍，但不低于下面的秒数）和绝对线。超过任何一条就算慢，排到最后。",
    "Slow at this many times the fastest": "比最快那个慢几倍算慢",
    "Nothing counts as slow below this many seconds": "最快那个再快，低于这个秒数也不算慢",
    "Always slow above this many seconds": "超过这个秒数一定算慢",
    "With the fastest at 3 s, anything above {n} s counts as slow.": "以最快的 3 秒为例，超过 {n} 秒就算慢。",
    "What it remembers": "它记住多久",
    "Remember answers for this many minutes": "记住最近多少分钟的快慢",
    "Print each decision to the log (for troubleshooting)": "把每次排序打印到日志（排查用）",
    "Starting values (optional, usually not needed)": "初始值（可选，一般不用填）",
    "A fallback used before a provider has been measured. One per line as provider=3.2s, or paste the whole line the plugin logs every 15 minutes.": "还没测过时先用这些。每行一个，写成 供应商=3.2s（不写单位按秒算）；也可以把日志里那一整行直接粘进来。一般不用填。",
    "Could not read the starting values; check the lines.": "初始值看不懂，请检查那几行。",
    "Loading…": "正在加载…",
    "Save": "保存",
    "JavaScript is required to change settings.": "需要启用 JavaScript 才能更改设置。",
    "Saving…": "正在保存…",
    "Saved.": "已保存。",
    "Could not save. Nothing was written; try again.": "保存失败，没有写入任何内容，请重试。",
    "This page can't reach the plugin settings (view only).": "这个页面连不上插件设置，只能查看。",
    "Could not read the settings. Close and reopen this page.": "读不到设置，请关掉页面再打开。",
    "Pick a preset or type the numbers, then save.": "选个档位或直接改数字，然后保存。",
    "Filled in. Press Save to apply.": "已填好，按「保存」生效。",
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