import { SITE } from "./client.mjs";

export const APIS = {
  responses: { npm: "@ai-sdk/openai", path: "/v1" },
  anthropic: { npm: "@ai-sdk/anthropic", path: "/v1" },
  gemini: { npm: "@ai-sdk/google", path: "/v1beta" },
  chat: { npm: "@ai-sdk/openai-compatible", path: "/v1" },
};

export const modelKey = (groupId, model) => `g${groupId}--${model}`;
export const rawModelId = source => String(typeof source === "string" ? source : source?.id || source?.name || "").replace(/^models\//, "");
export const FAMILY_NAMES = {
  openai: "OpenAI", claude: "Claude", gemini: "Gemini", grok: "Grok",
  deepseek: "DeepSeek", qwen: "Qwen", kimi: "Kimi", glm: "GLM",
  minimax: "MiniMax", mistral: "Mistral", llama: "Llama", other: "其他",
};
export const KIND_NAMES = {
  chat: "对话", image: "图像", video: "视频", embedding: "向量", rerank: "重排",
  audio: "音频", realtime: "实时", moderation: "审核",
};
export function parseModelKey(id) {
  const match = /^g(\d+)--(.+)$/.exec(id || "");
  if (match) return { groupId: Number(match[1]), model: match[2] };
  const media = /^(.+)--g(\d+)$/.exec(id || "");
  return media ? { groupId: Number(media[2]), model: media[1] } : null;
}
export function kindFor(source) {
  const id = rawModelId(source);
  const stated = typeof source === "object" ? source?.kind || source?.model_type || source?.type : "";
  if (KIND_NAMES[stated]) return stated;
  const outputs = typeof source === "object" ? source?.output_modalities || source?.modalities?.output : null;
  if (Array.isArray(outputs) && !outputs.includes("text")) {
    if (outputs.includes("video")) return "video";
    if (outputs.includes("image")) return "image";
  }
  if (/(?:embedding|embed[-_])/i.test(id)) return "embedding";
  if (/rerank/i.test(id)) return "rerank";
  if (/realtime/i.test(id)) return "realtime";
  if (/moderation/i.test(id)) return "moderation";
  if (/(?:video|sora|veo[-_.]|seedance|wan[-_.])/i.test(id)) return "video";
  if (/(?:image|imagen|dall-e|flux[-_.]|seedream|recraft)/i.test(id)) return "image";
  if (/^(?:tts(?:-|$)|whisper[-.]|gpt-audio(?:-|$)|(?:audio|speech|transcription)[-.])/i.test(id)) return "audio";
  return "chat";
}
export const category = source => KIND_NAMES[kindFor(source)];
export function catalogId(groupId, source) {
  const raw = rawModelId(source);
  return ["image", "video"].includes(kindFor(source)) && !/^g\d+--/.test(raw)
    ? `${raw}--g${groupId}` : modelKey(groupId, raw);
}
export function familyFor(group, id = "") {
  if (/^claude[-.]/i.test(id)) return "claude";
  if (/^gemini[-.]/i.test(id)) return "gemini";
  if (/^grok[-.]/i.test(id)) return "grok";
  if (/^(?:gpt[-.]|chatgpt[-.]|codex[-.]|o[1-9](?:[-.]|$))/i.test(id)) return "openai";
  for (const [family, pattern] of [
    ["deepseek", /^deepseek[-.]/i], ["qwen", /^(?:qwen|qwq)[-.]/i],
    ["kimi", /^(?:kimi|moonshot)[-.]/i], ["glm", /^(?:glm|chatglm)[-.]/i],
    ["minimax", /^(?:minimax|abab)[-.]/i], ["mistral", /^(?:mistral|codestral|devstral|magistral)[-.]/i],
    ["llama", /^(?:llama|meta[-/]llama)[-.]/i],
  ]) if (pattern.test(id)) return family;
  return ({ openai: "openai", anthropic: "claude", gemini: "gemini", antigravity: "gemini", grok: "grok" })[group.platform];
}
export function protocolFor(group, id = "") {
  const family = familyFor(group, id);
  if (family) return ({ openai: "responses", claude: "anthropic", gemini: "gemini" })[family] || "chat";
  return ({ openai: "responses", anthropic: "anthropic", gemini: "gemini", antigravity: "gemini", grok: "chat" })[group.platform] || "chat";
}
export function keyUsable(key, now = Date.now()) {
  if (key.status !== "active" || key.group?.status && key.group.status !== "active" || !key.key) return false;
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return false;
  if (Number(key.quota) > 0 && Number(key.quota_used) >= Number(key.quota)) return false;
  return true;
}

export function finiteNumber(value) {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function label(value) {
  if (typeof value !== "string" || /@|(?:sk-|bearer\s|https?:\/\/)|[a-z\d_-]{32,}|[\p{Cc}\p{Cf}]/iu.test(value)) return "";
  return value.trim().replace(/(?:\s*[·|/]\s*Z[ -]?API)+$/i, "").trim();
}

export function buildModels(catalog, options = {}, origin = SITE) {
  const models = {};
  const order = new Map();
  const offGroups = new Set((options.disabledGroups ?? []).map(String));
  const offModels = new Set(options.disabledModels ?? []);
  const selectedFamilies = new Set(Object.keys(FAMILY_NAMES).filter(family => options[`only_${family}`] === true));
  for (const entry of catalog || []) {
    const group = entry.group;
    if (offGroups.has(String(group.id)) || options[`hide_group_${group.id}`] === true) continue;
    for (const source of entry.models) {
      const rawId = rawModelId(source), kind = kindFor(source);
      // Magpie lists image/video outputs separately. The remaining specialised
      // APIs stay in the account inventory rather than masquerading as chat.
      if (!rawId || !["chat", "image", "video"].includes(kind) || options[`hide_${kind}s`] === true) continue;
      const family = familyFor(group, rawId) || "other";
      if (selectedFamilies.size && !selectedFamilies.has(family)) continue;
      if (family && (options[`include_${family}`] === false || options[`hide_${family}`] === true)) continue;
      const id = catalogId(group.id, { id: rawId, kind });
      if (offModels.has(id)) continue;
      const override = options.modelOverrides?.[id] ?? {};
      const protocol = kind !== "chat" ? "chat" : APIS[override.protocol] ? override.protocol : protocolFor(group, rawId);
      const api = APIS[protocol];
      const reasoning = kind !== "chat" ? false : typeof override.reasoning === "boolean" ? override.reasoning
        : typeof source.supportsReasoningEffort === "boolean" ? source.supportsReasoningEffort
        : typeof source.reasoning === "boolean" ? source.reasoning
        : /^(?:gpt-[5-9]|o[1-9]|claude-(?:opus|sonnet|fable)-[4-9]|gemini-(?:2\.5|[3-9])|grok-[4-9])/i.test(rawId);
      // Unknown limits use documented conservative defaults, editable per model.
      const context = bounded(override.context ?? source.context_window, 8192, 2_000_000, 128000);
      const output = Math.min(context, bounded(override.output ?? source.max_output_tokens, 256, 200000, 16384));
      const image = typeof override.images === "boolean" ? override.images : kind === "chat" && /^(?:gpt-|claude-|gemini-|grok-)/i.test(rawId);
      const toolcall = kind === "chat" && (typeof override.tools === "boolean" ? override.tools : source.tool_call !== false);
      const rate = finiteNumber(group.effective_rate) ?? finiteNumber(group.rate_multiplier);
      const title = label(override.name) || label(source.display_name) || rawId;
      const route = label(source.routeName) || label(group.name) || `分组 ${group.id}`;
      const categoryName = rate === undefined ? route : (route.replace(/[\s·(（]*\d+(?:\.\d+)?\s*[x×倍][)）]?\s*$/i, "").trim() || `分组 ${group.id}`) + rate + "x";
      order.set(id, { kind, family });
      models[id] = {
        id, name: `${title.replace(/^ZAPI\s*[·|/:-]\s*/i, "")} · ${categoryName} · ZAPI`,
        api: { id, url: `${origin}${api.path}`, npm: api.npm },
        limit: kind === "chat" ? { context, output } : { context: 0, output: 0 },
        capabilities: {
          reasoning, toolcall, attachment: image, input: { text: true, image },
          output: kind === "chat" ? { text: true } : { text: false, [kind]: true },
        },
        cost: {}, ...(rate !== undefined ? { rate } : {}),
        ...(reasoning ? { variants: Object.fromEntries(
          (Array.isArray(override.efforts) && override.efforts.length ? override.efforts
            : Array.isArray(source.reasoningEfforts) && source.reasoningEfforts.length ? source.reasoningEfforts : ["low", "medium", "high"])
            .filter(x => ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(x)).map(x => [x, {}])
        ) } : {}),
      };
    }
  }
  if (options.cheapest_only === true) {
    const lowest = new Map();
    for (const [id, model] of Object.entries(models)) {
      const raw = parseModelKey(id).model;
      const previous = lowest.get(raw);
      if (!previous || (model.rate ?? Infinity) < (previous.rate ?? Infinity)) lowest.set(raw, { id, rate: model.rate });
    }
    const kept = new Set([...lowest.values()].map(model => model.id));
    for (const id of Object.keys(models)) if (!kept.has(id)) delete models[id];
  }
  // Keep families, base models, effort variants and alternative lines together.
  // The keys stay unchanged so saved picks and per-account scopes survive.
  const legacy = {};
  for (const [id, model] of Object.entries(models)) {
    const route = parseModelKey(id);
    const output = model.capabilities.output;
    if (route && (output.image || output.video)) {
      legacy[modelKey(route.groupId, route.model)] = model;
      order.set(modelKey(route.groupId, route.model), order.get(id));
    }
  }
  return Object.fromEntries(Object.entries({ ...models, ...legacy }).sort((a, b) => compareModels(a, b, order)));
}

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "tiered"];
const effortSuffix = /-(none|minimal|low|medium|high|xhigh|max|tiered)$/i;
function modelOrder(id, info) {
  const raw = parseModelKey(id).model;
  const suffix = effortSuffix.exec(raw);
  const family = info.family;
  const subfamilies = family === "openai" ? [/^(?:gpt|chatgpt)[-.]/i, /^codex[-.]/i, /^o\d/i]
    : family === "claude" ? [/^claude-opus[-.]/i, /^claude-sonnet[-.]/i, /^claude-fable[-.]/i, /^claude-haiku[-.]/i] : [];
  const subfamily = subfamilies.findIndex(pattern => pattern.test(raw));
  return {
    raw, family: Object.keys(FAMILY_NAMES).indexOf(family),
    kind: ["chat", "image", "video"].indexOf(info.kind),
    subfamily: subfamily < 0 ? subfamilies.length : subfamily,
    base: suffix ? raw.slice(0, suffix.index) : raw,
    effort: suffix ? efforts.indexOf(suffix[1].toLowerCase()) + 1 : 0,
  };
}
function compareModels([a, left], [b, right], order) {
  const x = modelOrder(a, order.get(a)), y = modelOrder(b, order.get(b));
  return x.kind - y.kind || x.family - y.family || x.subfamily - y.subfamily
    || y.base.localeCompare(x.base, "en", { numeric: true }) || x.effort - y.effort
    || (left.rate ?? Infinity) - (right.rate ?? Infinity)
    || left.name.localeCompare(right.name, "zh-CN", { numeric: true }) || a.localeCompare(b);
}
function bounded(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? Math.floor(number) : fallback;
}
