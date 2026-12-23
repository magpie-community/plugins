// English source strings, localized from magpie.theme.lang.
// No page-local language preference or storage.
(function () {
  "use strict"

  var ZH = {
    "Unavailable": "不可用",
    "Applies to the OpenAI Chat and Responses requests magpie routes. A turn on Codex's own ChatGPT sign-in never reaches this middleware, so block is not a spending cap.": "作用于 magpie 路由的 OpenAI Chat 和 Responses 请求。Codex 自有 ChatGPT 登录的请求不经过此中间件，因此拒绝策略无法限制总花费。",
    "Requested model": "请求模型",
    "Routed provider ID": "实际路由的供应商 ID",
    "Exact matches. Leave either field blank to match any value. Block requires a blank provider.": "按 ID 精确匹配，留空即不限。使用拒绝策略时请将供应商留空。",
    "Clear the provider ID to use Block.": "请清空供应商 ID 后再使用拒绝策略。",
    "Could not save settings. Try again.": "设置保存失败，请重试。",
    "Remove service_tier from matching requests.": "从匹配的请求中删除 service_tier。",
    "Set priority on matching requests. About 2× OpenAI's standard rate. Can also apply to other providers.": "将匹配请求设为 priority。按 OpenAI 的定价约为标准价的 2 倍，也可作用于其他供应商。",
    "Set flex on matching requests. About half of OpenAI's standard rate, but slower and subject to capacity.": "将匹配请求设为 flex。约为 OpenAI 标准价的一半，速度较慢，容量不足时可能被拒绝。",
    "Set ultrafast on matching requests. About 6× OpenAI's standard rate.": "将匹配请求设为 ultrafast。约为 OpenAI 标准价的 6 倍。",
    "Service Tier": "服务档位",
    "in effect now": "当前生效",
    "Policy": "策略",
    "Choose the service_tier policy": "选择 service_tier 策略",
    "Block message (optional)": "拒绝文案（可选）",
    "Reading settings…": "正在读取设置…",
    "Save changes": "保存更改",
    "Saving…": "正在保存…",
    "Saved.": "已保存。",
    "Unsaved changes.": "有未保存的更改。",
    "No unsaved changes.": "没有未保存的更改。",
    "Pick a policy and save.": "选择策略后保存。",
    "Could not read settings; reopen the page.": "设置读取失败，请重新打开页面。",
    "Configuration bridge unavailable; view only.": "配置桥接不可用，当前只能查看。",
    "JavaScript is required to change the policy.": "需要启用 JavaScript 才能更改策略。",
    "Pass through": "透传",
    "Leave the request as it came. magpie has already read Codex's fast word as priority.": "请求原样发出。magpie 已把 Codex 的 fast 说法读成 priority。",
    "Filter out": "过滤删除",
    "Block Fast/Flex": "拒绝 Fast/Flex",
    "Turn a request asking priority, fast, flex or ultrafast away with 403. A request asking no tier, or a standard one (default, auto), goes on.": "对请求 priority、fast、flex 或 ultrafast 的请求返回 403。未请求档位或请求标准档（default、auto）的请求正常放行。",
    "Force standard": "强制标准档",
    "Remove the field, as filter does.": "删除该字段，效果与过滤删除相同。",
    "Force Fast (priority)": "强制 Fast（priority）",
    "Force Flex": "强制 Flex",
    "Force Ultrafast": "强制 Ultrafast",
  }

  function normalize(value) {
    var lower = String(value || "").toLowerCase()
    return lower === "zh" || lower === "zh-cn" || lower === "zh-hans" || lower === "zh-tw" || lower === "zh-hant" ? "zh" : "en"
  }

  function languageTag(value) {
    var lower = String(value || "").toLowerCase()
    if (lower === "zh-tw" || lower === "zh-hant") return "zh-TW"
    return lang === "zh" ? "zh-CN" : "en"
  }

  var lang = "en"
  var listeners = []

  function applyTheme(theme) {
    lang = normalize(theme && theme.lang)
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = languageTag(theme && theme.lang)
      document.title = lang === "zh" ? "服务档位" : "Service Tier"
    }
    listeners.forEach(function (listener) { listener(lang) })
  }

  globalThis.ServiceTierI18n = {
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
