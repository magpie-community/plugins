// What a vendor publishes about its prompt cache, and the window magpie
// itself treats as warm. This is reference data, never an estimate: the
// page's observed range comes from the user's own calls, and a declared
// TTL is shown beside it, never merged into it.
//
// Sources were read on 2026-12-02. A vendor that documents no lifetime is
// left with an empty `declared` list rather than a guessed one.

export const SOURCES = {
  anthropic: "https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
  kimi: "https://platform.kimi.ai/docs/guide/context-caching",
  openai: "https://platform.openai.com/docs/guides/prompt-caching",
  deepseek: "https://api-docs.deepseek.com/guides/kv_cache",
  gemini: "https://ai.google.dev/gemini-api/docs/caching",
  xai: "https://docs.x.ai/developers/advanced-api-usage/prompt-caching",
  qwen: "https://help.aliyun.com/zh/model-studio/context-cache",
  zhipu: "https://docs.z.ai/guides/capabilities/cache",
  magpie: "https://github.com/yetone/magpie/blob/main/internal/gateway/affinity.go",
}

const ANTHROPIC = {
  id: "anthropic",
  label: "Anthropic",
  mechanism: "explicit",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 285,
  writesTtl: "5m-default",
  source: SOURCES.anthropic,
  declared: [
    { ttl: "5m", seconds: 300, kind: "default", note: "a cache_control block without a ttl, and the default of the API" },
    { ttl: "1h", seconds: 3600, kind: "extended", note: "cache_control with ttl 1h; a record that reports the split counts it here" },
  ],
}

const KIMI = {
  id: "kimi",
  label: "Kimi",
  mechanism: "explicit",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 285,
  writesTtl: "5m-default",
  source: SOURCES.kimi,
  declared: [
    { ttl: "5m", seconds: 300, kind: "default", note: "prompt_cache_options or cache_control without a ttl; each hit renews it" },
    { ttl: "1h", seconds: 3600, kind: "extended", note: "prompt_cache_options.ttl 1h or cache_control.ttl 1h; each hit renews it" },
  ],
}

const OPENAI = {
  id: "openai",
  label: "OpenAI",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 1740,
  writesTtl: null,
  source: SOURCES.openai,
  declared: [
    { ttl: "30m", seconds: 1800, kind: "default", note: "GPT-5.6 and later: the default minimum lifetime, written at 1.25x input" },
    { ttl: "12h", seconds: 43200, kind: "optional", note: "GPT-5.6 and later, Responses API: a minimum lifetime of 12 hours, written at 2.5x input" },
    { ttl: "5-10m", seconds: null, kind: "in-memory", note: "models before GPT-5.6: typically 5 to 10 minutes of inactivity, up to one hour" },
    { ttl: "24h", seconds: 86400, kind: "optional", note: "models before GPT-5.6: extended retention, typically around 30 minutes and up to 24 hours" },
  ],
}

const CODEX = {
  id: "codex",
  label: "ChatGPT (Codex)",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 3600,
  keepaliveSeconds: 3585,
  writesTtl: null,
  source: SOURCES.magpie,
  declared: [
    { ttl: "1h", seconds: 3600, kind: "measured", note: "a Codex thread left 7, 12, 25, 45 and 60 minutes read back from cache all it had sent before" },
  ],
}

const DEEPSEEK = {
  id: "deepseek",
  label: "DeepSeek",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 3600,
  keepaliveSeconds: 3585,
  writesTtl: null,
  source: SOURCES.deepseek,
  declared: [
    { ttl: "hours-days", seconds: null, kind: "cleared", note: "an unused prefix cache is cleared usually within a few hours to a few days" },
    { ttl: "1h", seconds: 3600, kind: "measured", note: "magpie keeps a conversation on DeepSeek's own API for an hour; 7 and 26 minutes idle read back 98-99%" },
  ],
}

const GEMINI = {
  id: "google",
  label: "Google Gemini",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 0,
  writesTtl: null,
  source: SOURCES.gemini,
  declared: [
    { ttl: "24h", seconds: 86400, kind: "best-effort", note: "implicit cache: a best-effort TTL of up to 24 hours, evicted earlier by capacity and routing" },
  ],
}

const XAI = {
  id: "xai",
  label: "xAI",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 0,
  writesTtl: null,
  source: SOURCES.xai,
  declared: [],
  note: { en: "Automatic caching; entries can be evicted at any time and the docs publish no lifetime.", zh: "自动缓存；条目随时可能被驱逐，文档没有公布保留时长。" },
}

const QWEN = {
  id: "qwen",
  label: "Qwen",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 285,
  writesTtl: null,
  source: SOURCES.qwen,
  declared: [
    { ttl: "5m", seconds: 300, kind: "explicit", note: "an explicit cache block is valid for 5 minutes and each hit resets it" },
    { ttl: "periodic", seconds: null, kind: "implicit", note: "implicit caching: long-unused entries are cleared periodically" },
  ],
}

const ZHIPU = {
  id: "zhipu",
  label: "Zhipu GLM",
  mechanism: "automatic",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 0,
  writesTtl: null,
  source: SOURCES.zhipu,
  declared: [],
  note: { en: "Automatic caching; the docs publish no lifetime.", zh: "自动缓存；文档没有公布保留时长。" },
}

const KIRO = {
  id: "kiro",
  label: "Kiro",
  mechanism: "unknown",
  countsCache: false,
  warmSeconds: null,
  keepaliveSeconds: 0,
  writesTtl: null,
  source: "",
  declared: [],
  note: { en: "Kiro caches but reports only credits, so its calls say nothing about a hit or a miss.", zh: "Kiro 有缓存，但只报告 credits，因此它的调用无法说明命中或未命中。" },
}

const GENERIC = {
  id: "other",
  label: "",
  mechanism: "unknown",
  countsCache: true,
  warmSeconds: 300,
  keepaliveSeconds: 0,
  writesTtl: null,
  source: "",
  declared: [],
  note: { en: "No published cache lifetime is recorded for this provider; the observed range comes from your own calls.", zh: "这个服务商没有记录在案的缓存时长；观察区间只来自你自己的调用。" },
}

// A provider id Magpie gives a built-in vendor, or a plan or relay that
// serves one vendor's models. The first match wins.
const BY_PROVIDER = [
  [/^kiro(-plugin)?$/, KIRO],
  [/^(anthropic|claude)(-|$)/, ANTHROPIC],
  [/^(moonshot|kimi)(-|$)/, KIMI],
  [/^openai(-|$)/, OPENAI],
  [/^codex(-|$)/, CODEX],
  [/^deepseek(-|$)/, DEEPSEEK],
  [/^(google|gemini|vertex)(-|$)/, GEMINI],
  [/^(xai|x-ai|grok)(-|$)/, XAI],
  [/^(qwen|dashscope|alibaba|bailian)(-|$)/, QWEN],
  [/^(zhipu|zai|bigmodel)(-|$)/, ZHIPU],
]

// Relays and plans name their model after the vendor that trains it.
const BY_MODEL = [
  [/claude/i, ANTHROPIC],
  [/^(kimi|moonshot)/i, KIMI],
  [/^(deepseek)/i, DEEPSEEK],
  [/^(gemini)/i, GEMINI],
  [/(^|\/)grok/i, XAI],
  [/^(qwen)/i, QWEN],
  [/(^|\/)(glm|zai[_-]?glm)/i, ZHIPU],
  [/^gpt-(?!oss)/i, OPENAI],
  [/^o[134](-|$)/i, OPENAI],
]

function match(list, value) {
  const text = String(value || "").trim().toLowerCase()
  if (!text) return null
  for (const [pattern, profile] of list) if (pattern.test(text)) return profile
  return null
}

// providerProfile picks what a group's calls say about their cache. The
// upstream an aggregator names is the real vendor; otherwise the provider
// id, then the model, names it. A profile found by the model alone is a
// reference only: its writes are not counted as its vendor's default,
// since a relay may keep a different TTL.
// Hosts that serve Claude through Anthropic's Messages API: their Claude
// models keep Anthropic's writes, not the host's own cache rules.
const CLAUDE_HOST = /^(vertex|bedrock|aws|sap-aicore)(-|$)/

export function providerProfile(provider, upstream = "", model = "") {
  const host = String(upstream || provider || "").trim().toLowerCase()
  if (CLAUDE_HOST.test(host) && /claude/i.test(String(model || ""))) return ANTHROPIC
  const direct = match(BY_PROVIDER, upstream) || match(BY_PROVIDER, provider)
  if (direct) return direct
  const byModel = match(BY_MODEL, model)
  if (byModel) return { ...byModel, writesTtl: null }
  return GENERIC
}

// publicProfile is what a page or a JSON reply may carry: the fields,
// without the matching table.
export function publicProfile(profile) {
  return {
    id: profile.id,
    label: profile.label,
    mechanism: profile.mechanism,
    countsCache: profile.countsCache,
    warmSeconds: profile.warmSeconds,
    keepaliveSeconds: profile.keepaliveSeconds,
    writesTtl: profile.writesTtl,
    declared: profile.declared,
    source: profile.source,
    note: profile.note || "",
  }
}
