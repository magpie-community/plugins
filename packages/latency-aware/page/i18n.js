// English source strings, localized from magpie.theme.lang.
// No page-local language preference and no storage.
(function () {
  "use strict"

  var ZH = {
    "Latency-Aware Pace": "延迟感知额度路由",
    "Decides which account or key a group's request goes to first. It prefers the ones that have been answering fast; among those, the one whose allowance expires soonest goes first. A provider that has been slow lately is not disabled — it is tried only after the others.": "决定一个组里的请求先发给谁：优先给最近回得快的账号或 key；同一批里，额度快到期作废的先上。最近变慢的不会被停用，只是排到最后，前面的都用不了才轮到它。",
    "Speed first": "速度优先",
    "Off, the allowance alone decides.": "关掉后只按额度排。",
    "Order by how fast each has answered lately": "按最近回得快慢排序",
    "Speed is off: the allowance alone decides.": "速度优先已关：只按额度排。",
    "How strict should it be?": "要多严格？",
    "Stricter means more providers count as slow sooner.": "越严格，越多账号会较早被判为慢。",
    "Relaxed": "宽松",
    "Balanced": "均衡",
    "Strict": "严格",
    "What counts as slow": "慢到什么程度算慢",
    "Either line does it.": "任一条超过就算慢。",
    "Slow at": "比最快慢",
    "× the fastest": "倍",
    "or": "或",
    "above": "超过",
    "s": "秒",
    "This only fills the two numbers below. Press Save to apply them.": "只填入下面两个数字，按「保存」才会生效。",
    "Either line counts as slow. With the fastest at 3 s, anything above {n} s is slow.": "两条线任一超过就算慢。以最快的 3 秒为例，超过 {n} 秒就算慢。",
    "More (usually left alone)": "更多（一般不用改）",
    "Remember answers for (minutes)": "记住多久（分钟）",
    "Remember answers for this many minutes": "记住最近多少分钟的快慢",
    "See the current order in the log: magpie log -f | grep latency-aware (one line every 15 minutes).": "当前排序在日志里看：magpie log -f | grep latency-aware（每 15 分钟一行）。",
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