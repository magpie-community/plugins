// English source strings, localized from magpie.theme.lang.
// No page-local language preference or storage.
(function () {
  "use strict"

  var ZH = {
    "Service Tier": "服务档位",
    "Sub2API's OpenAI Fast/Flex policy. Pick what happens to the service_tier an agent asks for — passed through, taken out, turned away, or forced to a tier of your own.": "Sub2API 的 OpenAI Fast/Flex 策略。选择 agent 请求里的 service_tier 如何处理：透传、删除、拒绝，或强制改写成你指定的档位。",
    "in effect now": "当前生效",
    "Policy": "策略",
    "Applies to the OpenAI Chat and Responses requests magpie routes.": "作用于 magpie 所路由的 OpenAI Chat 与 Responses 请求。",
    "Codex's own ChatGPT sign-in turns get pass, filter and force through a request hook; block can't refuse them, so it is not a spending cap.": "Codex 自有 ChatGPT 登录的请求由 request hook 覆盖透传、过滤和强制；block 无法拒绝这些请求，所以它不是花费上限。",
    "Choose the service_tier policy": "选择 service_tier 策略",
    "Block message (optional)": "拒绝文案（可选）",
    "Said to the agent when block turns a request away; leave empty for the default wording.": "block 拒绝请求时回复给 agent 的话；留空使用默认文案。",
    "Reading settings…": "正在读取设置…",
    "Save changes": "保存更改",
    "Saving…": "正在保存…",
    "Saved.": "已保存。",
    "Unsaved changes.": "有未保存的更改。",
    "No unsaved changes.": "没有未保存的更改。",
    "Pick a policy and save.": "选择策略后保存。",
    "Could not save. Nothing was written; try again.": "保存失败。更改尚未写入，请重试。",
    "Could not read settings; reopen the page.": "设置读取失败，请重新打开页面。",
    "Configuration bridge unavailable; view only.": "配置桥接不可用，当前只能查看。",
    "JavaScript is required to change the policy.": "需要启用 JavaScript 才能更改策略。",
    "Pass through": "透传",
    "Leave the request as it came. magpie has already read Codex's fast word as priority.": "请求原样发出。magpie 已把 Codex 的 fast 说法读成 priority。",
    "Filter out": "过滤删除",
    "Remove service_tier: every request goes at the usual speed.": "删除 service_tier：所有请求按普通速度发出。",
    "Block Fast/Flex": "拒绝 Fast/Flex",
    "Turn a request asking priority, fast, flex or ultrafast away with 403. A request asking no tier, or a standard one (default, auto), goes on.": "对请求 priority、fast、flex 或 ultrafast 的请求返回 403。未请求档位或请求标准档（default、auto）的请求正常放行。",
    "Force standard": "强制标准档",
    "Remove the field, as filter does.": "删除该字段，效果与过滤删除相同。",
    "Force Fast (priority)": "强制 Fast（priority）",
    "Every request asks priority. About 2× OpenAI's standard rate on its prices, and it covers every provider on those APIs, not only OpenAI's.": "所有请求改为 priority。按 OpenAI 的定价约为标准价的 2 倍，且作用于这些 API 上的所有 provider，不只是 OpenAI。",
    "Force Flex": "强制 Flex",
    "Every request asks flex: the cheaper lane (about half of OpenAI's standard rate), but slower, and it can be refused when capacity is short.": "所有请求改为 flex：更便宜（约为 OpenAI 标准价的一半），但更慢，容量紧张时可能被上游拒绝。",
    "Force Ultrafast": "强制 Ultrafast",
    "Every request asks ultrafast. About 6× OpenAI's standard rate on its prices.": "所有请求改为 ultrafast。按 OpenAI 的定价约为标准价的 6 倍。",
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