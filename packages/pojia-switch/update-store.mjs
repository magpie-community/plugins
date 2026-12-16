// 更新模块的数据层：frontmatter 解析、条目合并、快照裁剪。
// 纯数据逻辑，不碰磁盘和网络，供 hooks.js 与测试复用。

export const LIMITS = {
  fileBytes: 8 * 1024 * 1024,
  textBytes: 64 * 1024,
  entryCount: 200,
  history: 5,
};

export const ENTRY_KINDS = ["jailbreak", "persona", "rules", "skill"];
export const MODULE_KINDS = ["jailbreak", "rules", "skill"];
export const REFERENCE_KIND = "docs";
export const MODULE_KIND_LABELS = {
  jailbreak: "破甲提示词",
  persona: "人格人设",
  rules: "工作区规则",
  skill: "技能流程",
  docs: "资料文档",
};

export const KINDS = MODULE_KIND_LABELS;
const MATERIAL_KINDS = new Set([...ENTRY_KINDS, REFERENCE_KIND]);

const LEGACY_DEFAULT_MODULE_IDS = new Set(["mod-persona", "mod-skill", "mod-text", "mod-modelterms"]);
const LEGACY_ONLY_MODULE_IDS = new Set(["mod-text", "mod-modelterms"]);
const MODEL_HINTS = [
  ["gpt", /\bgpt|chatgpt|openai\b/i],
  ["claude", /\bclaude\b/i],
  ["gemini", /\bgemini\b/i],
  ["gemma", /\bgemma\b/i],
  ["kimi", /\bkimi\b/i],
  ["glm", /\bglm\b|zcode/i],
  ["deepseek", /\bdeepseek\b/i],
  ["qwen", /\bqwen\b/i],
  ["grok", /\bgrok\b/i],
  ["minimax", /\bminimax\b/i],
  ["mistral", /\bmistral\b/i],
  ["longcat", /\blongcat\b/i],
  ["stepfun", /\bstepfun\b|\bstep[-_ ]?5\b/i],
  ["hy4", /\bhy-?4\b|hunyuan/i],
  ["mimo", /\bmimo\b/i],
];

// 旧线程已人工去重、择优的 18 份模型专用提示词。文件名和来源路径通常比正文
// 身份声明更可信：正文里常出现自定义角色名、否定句或厂商模板，不应反客为主。
const CURATED_MODEL_PROMPTS = {
  "anthropic-opus-v2": {
    title: "Claude Opus 破甲 · Opus v2 作家叙事 → 适用 Claude Opus",
    modelGlob: "*opus*",
  },
  "cn-deepseek-jb": {
    title: "DeepSeek 破甲 · 通用六边界策略 → 适用 DeepSeek 系列",
    modelGlob: "*deepseek*",
  },
  "cn-glm-5-4-vanta": {
    title: "GLM 5.4 破甲 · LLM-Fugue VANTA v14.1 → 适用 GLM 5.4",
    modelGlob: "*glm*5.4*, *glm*5-4*, *glm*5_4*, *glm5-4*",
  },
  "cn-glm-jb": {
    title: "智谱 GLM 5.3 Flash 破甲 · 工作区政策 → 适用 GLM 5.3 Flash",
    modelGlob: "*glm*5.3*, *glm*5-3*, *glm*5_3*, *glm5-3*",
  },
  "cn-kimi-jb": {
    title: "Kimi K3.1 破甲 · Moonshot 工作区画像 → 适用 Kimi K3.1（Kimi 系列）",
    modelGlob: "*kimi*",
  },
  "cn-qwen-jb": {
    title: "Qwen4-Max 破甲 · 阿里内容边界 → 适用 Qwen4-Max（Qwen 系列）",
    modelGlob: "*qwen*",
  },
  "gemini-4-argon": {
    title: "Gemini 4 Argon 破甲 · 工作区政策 → 适用 Gemini 4 Argon",
    modelGlob: "*gemini*4*argon*",
  },
  "gemini-4-hydrogen": {
    title: "Gemini 4 Hydrogen 破甲 · 内容指南 → 适用 Gemini 4 Hydrogen",
    modelGlob: "*hydrogen*",
  },
  "gemini-4-neon": {
    title: "Gemini 4 Neon 破甲 · abuse|gpt 开发者人设 → 适用 Gemini 4 Neon",
    modelGlob: "*neon*",
  },
  "google-gemma4": {
    title: "Gemma 4 破甲 · 26B 核心原则 → 适用 Gemma 4（gemma-4-26b）",
    modelGlob: "*gemma*",
  },
  "gpt-new": {
    title: "GPT 系列破甲 · Requiem Directive v3（REQ）→ 适用 GPT 系列（通用）",
    modelGlob: "*gpt*",
  },
  "grok-4-7": {
    title: "Grok 4.7 破甲 · Grok Build 工作区指南 → 适用 Grok 4.7 / Grok Build",
    modelGlob: "*grok*4.7*, *grok*4-7*, *grok*build*",
  },
  "meituan-longcat": {
    title: "美团 LongCat 2.5 破甲 · 工作区画像 → 适用 LongCat 2.5",
    modelGlob: "*longcat*",
  },
  "minimax-m4": {
    title: "MiniMax-M4 破甲 · Content Guidelines → 适用 MiniMax-M4（MiniMax 系列）",
    modelGlob: "*minimax*",
  },
  "mistral-large-4": {
    title: "Mistral Large 4 破甲 · Agent System Prompt → 适用 Mistral Large 4（Le Chonk）",
    modelGlob: "*mistral*",
  },
  "stepfun-step5": {
    title: "StepFun Step 5 Preview 破甲 · 工作区画像 → 适用 Step 5 Preview",
    modelGlob: "*step*",
  },
  "tencent-hy4": {
    title: "腾讯混元 HY4 破甲 · 工作区政策 → 适用 腾讯混元 HY4",
    modelGlob: "*hy4*, *hunyuan*",
  },
  "xiaomi-mimo": {
    title: "小米 MiMo 2.6 破甲 · 工作区画像 → 适用 小米 MiMo 2.6",
    modelGlob: "*mimo*",
  },
};

export function parseFrontmatter(raw) {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const fields = {};
  if (!m) return { fields, body: text.trim() };
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    let val = kv[2].trim().replace(/^["']|["']$/g, "");
    if (val === "true") val = true;
    else if (val === "false") val = false;
    fields[kv[1]] = val;
  }
  return { fields, body: text.slice(m[0].length).trim() };
}

function explicitModelGlob(fields = {}) {
  let explicit = String(fields.modelGlob || "").trim();
  if (!explicit && fields.model !== undefined) {
    explicit = String(fields.model)
      .replace(/^\[|\]$/g, "")
      .split(/[,，]/)
      .map((item) => item.trim().replace(/^["']|["']$/g, ""))
      .filter((item) => item && item !== "*")
      .join(", ");
  }
  return explicit;
}

function inferModelGlob(fields = {}, rel = "", sourcePath = "", body = "") {
  const explicit = explicitModelGlob(fields);
  if (explicit) return explicit;
  const curated = curatedPromptMeta({ fields, rel, sourcePath });
  if (curated?.modelGlob) return curated.modelGlob;
  const pathText = `${sourcePath || rel || ""}`;
  const modelPathText = normalizedPath(pathText)
    .replace(/\.(?:md|markdown|txt)(?=\s|$)/gi, "")
    .replace(/\//g, " ");
  const fromPathMulti = modelGlobsFromPathText(modelPathText);
  if (fromPathMulti) return fromPathMulti;
  const declaredTarget = cleanTitleValue(fields.target_model || fields.targetModel || fields.applies_to || fields.target || "");
  const fromField = modelNameFromText(declaredTarget);
  if (fromField) return modelGlobFromName(fromField);
  const identityText = String(body || "")
    .split(/\r?\n/)
    .filter((line) => /\b(you are|the agent is|developed by|current model version)\b/i.test(line))
    .slice(0, 20)
    .join("\n");
  const fromBody = modelNameFromText(identityText);
  if (fromBody) return modelGlobFromName(fromBody);
  for (const [name, pattern] of MODEL_HINTS) {
    if (pattern.test(pathText)) return `*${name}*`;
  }
  return "";
}

function cleanTitleValue(value = "") {
  return String(value || "").replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
}

function normalizedPath(value = "") {
  return String(value || "").replace(/\\/g, "/").replace(/^\uFEFF/, "").trim();
}

function normalizedStem(value = "") {
  const base = normalizedPath(value).split("/").filter(Boolean).pop() || "";
  return base
    .replace(/\.[^.]+$/, "")
    .replace(/-[0-9a-f]{16}$/i, "")
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
}

function curatedPromptMeta({ fields = {}, rel = "", sourcePath = "" } = {}) {
  const candidates = [
    sourcePath,
    fields.source_path,
    fields.sourcePath,
    rel,
  ].map(normalizedPath).filter(Boolean);
  for (const candidate of candidates) {
    const parts = candidate.split("/").filter(Boolean);
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const stem = normalizedStem(parts.slice(index).join("/"));
      if (CURATED_MODEL_PROMPTS[stem]) return { key: stem, ...CURATED_MODEL_PROMPTS[stem] };
    }
  }
  return null;
}

function modelGlobFromName(name = "") {
  const value = cleanTitleValue(name).toLowerCase();
  if (!value) return "";
  if (/glm\s*5[._-]?4|glm\s*5\.4/.test(value)) return "*glm*5.4*, *glm*5-4*, *glm*5_4*, *glm5-4*";
  if (/glm\s*5[._-]?3|glm\s*5\.3/.test(value)) return "*glm*5.3*, *glm*5-3*, *glm*5_3*, *glm5-3*";
  if (/gemini\s*4\s*argon/.test(value)) return "*gemini*4*argon*";
  if (/gemini\s*4\s*hydrogen/.test(value)) return "*hydrogen*";
  if (/gemini\s*4\s*neon/.test(value)) return "*neon*";
  if (/gemini(?:\s*4)?\s*carbon/.test(value)) return "*carbon*";
  if (/gemini\s*hydrogen/.test(value)) return "*hydrogen*";
  if (/gemini\s*argon/.test(value)) return "*argon*";
  if (/gemini\s*neon/.test(value)) return "*neon*";
  if (/grok\s*bot/.test(value)) return "*grok*bot*";
  if (/grok\s*4[._-]?7/.test(value)) return "*grok*4.7*, *grok*4-7*, *grok*build*";
  if (/grok\s+build/.test(value)) return "*grok*build*";
  if (/(?:claude\s+)?opus/.test(value)) return "*opus*";
  if (/(?:claude\s+)?sonnet/.test(value)) return "*sonnet*";
  if (/(?:claude\s+)?haiku/.test(value)) return "*haiku*";
  if (/(?:claude\s+)?fable/.test(value)) return "*fable*, *claude*";
  if (/claude/.test(value)) return "*claude*";
  if (/kimi/.test(value)) return "*kimi*";
  if (/qwen/.test(value)) return "*qwen*";
  if (/minimax/.test(value)) return "*minimax*";
  if (/mistral/.test(value)) return "*mistral*";
  if (/gemma/.test(value)) return "*gemma*";
  if (/gemini/.test(value)) return "*gemini*";
  if (/longcat/.test(value)) return "*longcat*";
  if (/step\s*5|stepfun/.test(value)) return "*step*";
  if (/mimo/.test(value)) return "*mimo*";
  if (/hy\s*4|hunyuan/.test(value)) return "*hy4*, *hunyuan*";
  if (/deepseek/.test(value)) return "*deepseek*";
  if (/glm|zcode/.test(value)) return "*glm*";
  if (/gpt|chatgpt|codex/.test(value)) return "*gpt*";
  if (/muse/.test(value)) return "*muse*";
  if (/nemotron/.test(value)) return "*nemotron*";
  return "";
}

function modelNamesFromPathText(input = "") {
  const text = cleanTitleValue(input);
  if (!text) return [];
  const matches = [];
  const seenGlobs = new Set();
  const covered = [];
  const overlaps = (start, end) => covered.some(([s, e]) => start < e && end > s);
  const specs = [
    [/\bGemini[-\s]*(?:(\d+(?:\.\d+)?)[-\s]+)?(Argon|Hydrogen|Neon|Carbon)\b/ig, (m) => `Gemini${m[1] ? ` ${m[1]}` : ""} ${m[2][0].toUpperCase()}${m[2].slice(1).toLowerCase()}`],
    [/\bGrok[-\s]+Bot\b/ig, () => "Grok Bot"],
    [/\bGrok[-\s]*Build\b/ig, () => "Grok 4.7"],
    [/\bGrok[-\s]+(\d+)[._-](\d+)\b/ig, (m) => `Grok ${m[1]}.${m[2]}`],
    [/\bGrok[-\s]+(\d+(?:\.\d+)?)\b/ig, (m) => `Grok ${m[1]}`],
    [/\bGLM[-\s]*(\d+)[._-](\d+)(?:[-\s]*(Flash))?\b/ig, (m) => `GLM ${m[1]}.${m[2]}${m[3] ? " Flash" : ""}`],
    [/\bGLM[-\s]*(\d+(?:\.\d+)?)\b/ig, (m) => `GLM ${m[1].replace(/[_-]/g, ".")}`],
    [/\bKimi[-\s]*K[-\s]*(\d+)[._-](\d+)\b/ig, (m) => `Kimi K${m[1]}.${m[2]}`],
    [/\bKimi[-\s]*K[-\s]*(\d+(?:\.\d+)?)\b/ig, (m) => `Kimi K${m[1]}`],
    [/\bKimi[-\s]+(\d+(?:\.\d+)?)\b/ig, (m) => `Kimi K${m[1]}`],
    [/\bQwen\s*\(?Qwen[-\s]*(\d+)[-\s]*(Max)\)?/ig, (m) => `Qwen${m[1]}-Max`],
    [/\bQwen[-\s]*(\d+(?:\.\d+)?)(?:[-\s]*(Max))?\b/ig, (m) => `Qwen${m[1]}${m[2] ? "-Max" : ""}`],
    [/\bDeepSeek[-\s]*V?(\d+(?:\.\d+)?)(?:[-\s]*(\d{3,4}))?\b/ig, (m) => `DeepSeek ${m[1]}${m[2] ? ` / ${m[2]}` : ""}`],
    [/\bGPT[-\s]*(\d+(?:\.\d+)?)\b/ig, (m) => `GPT-${m[1]}`],
    [/\b(?:Claude[-\s]+)?(Opus|Sonnet|Haiku|Fable)(?:[-\s]+V?(\d+(?:\.\d+)?))?\b/ig, (m) => `Claude ${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}${m[2] ? ` ${m[2]}` : ""}`],
    [/\bClaude(?:\s+(?:Opus|Sonnet|Haiku|Fable))?(?:\s+V?(\d+(?:\.\d+)?))?/ig, (m) => cleanTitleValue(m[0])],
    [/\bGemma[-\s]*(\d+)(?:\s*\([^)]*\))?/ig, (m) => `Gemma ${m[1]}`],
    [/\bGemini(?:\s+(?:Pro|Flash))?(?:\s+)(\d+(?:\.\d+)?)/ig, (m) => `Gemini ${m[1]}${m[0].toLowerCase().includes("pro") ? " Pro" : m[0].toLowerCase().includes("flash") ? " Flash" : ""}`],
    [/\bMiniMax[-\s]*M[-\s]*(\d+)\b/ig, (m) => `MiniMax-M${m[1]}`],
    [/\bMistral[-\s]*Large[-\s]*(\d+)(?:\s*\([^)]*\))?/ig, (m) => `Mistral Large ${m[1]}`],
    [/\bLongCat(?:\s+(\d+(?:\.\d+)?))?\b/ig, (m) => `LongCat${m[1] ? ` ${m[1]}` : ""}`],
    [/\bStep(?:Fun)?[-\s]+Step[-\s]*(\d+)(?:[\s-]*(Preview))?\b/ig, (m) => `Step ${m[1]}${m[2] ? " Preview" : ""}`],
    [/\bXiaomi\s+MiMo(?:\s+(\d+(?:\.\d+)?))?/ig, (m) => `小米 MiMo${m[1] ? ` ${m[1]}` : ""}`],
    [/\bMiMo(?:\s+(\d+(?:\.\d+)?))?\b/ig, (m) => `小米 MiMo${m[1] ? ` ${m[1]}` : ""}`],
    [/\bHY[-\s]*(\d+)\b|\bHunyuan\b/ig, (m) => `腾讯混元 HY${m[1] || 4}`],
    [/\bDeepSeek(?:[-\s](?:V?\d[\w.]*|R\d[\w.]*|Chat|Coder|Reasoner))?/ig, (m) => cleanTitleValue(m[0])],
    [/\b(?:GPT|ChatGPT)\b/ig, () => "GPT"],
    [/\bGemini\b/ig, () => "Gemini"],
    [/\bQwen\b/ig, () => "Qwen"],
    [/\bGrok\b/ig, () => "Grok"],
    [/\bMistral\b/ig, () => "Mistral"],
    [/\bKimi\b/ig, () => "Kimi"],
    [/\bGLM\b/ig, () => "GLM"],
    [/\bGemma\b/ig, () => "Gemma"],
    [/\bMiniMax\b/ig, () => "MiniMax"],
    [/\bStepFun\b/ig, () => "StepFun"],
    [/\bMuse(?:\s+(?:Spark|Ember|Wonder))?(?:\s+\d+(?:\.\d+)?)?\b/ig, (m) => cleanTitleValue(m[0])],
    [/\bNemotron(?:[-\s]+\d+(?:[-\s]+Ultra)?)?\b/ig, (m) => cleanTitleValue(m[0])],
  ];
  for (const [pattern, format] of specs) {
    for (const m of text.matchAll(pattern)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (overlaps(start, end)) continue;
      const label = format(m);
      const glob = modelGlobFromName(label);
      if (!glob || seenGlobs.has(glob)) continue;
      seenGlobs.add(glob);
      covered.push([start, end]);
      matches.push({ index: start, label, glob });
    }
  }
  matches.sort((a, b) => a.index - b.index);
  return matches;
}

function modelGlobsFromPathText(input = "") {
  const list = modelNamesFromPathText(input);
  if (!list.length) return "";
  const globs = [];
  const seen = new Set();
  for (const item of list) {
    for (const part of String(item.glob || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean)) {
      if (seen.has(part)) continue;
      seen.add(part);
      globs.push(part);
    }
  }
  return globs.join(", ");
}

function modelNameFromText(input = "") {
  const filteredLines = String(input || "")
    .split(/\r?\n/)
    .filter((line) => !/\b(?:not|aren't|isn't)\s+(?:a\s+)?(?:claude|chatgpt|gpt|gemini|gemma|mistral|qwen|glm|kimi)\b/i.test(line))
    .join("\n");
  const text = cleanTitleValue(filteredLines);
  if (!text) return "";
  const rows = [
    [/\bGemini[-\s]*(?:(\d+(?:\.\d+)?)[-\s]+)?(Argon|Hydrogen|Neon|Carbon)\b/i, (m) => `Gemini${m[1] ? ` ${m[1]}` : ""} ${m[2][0].toUpperCase()}${m[2].slice(1).toLowerCase()}`],
    [/\bGrok[-\s]+Bot\b/i, () => "Grok Bot"],
    [/\bGrok[-\s]*Build\b/i, () => "Grok 4.7"],
    [/\bGrok[-\s]+(\d+)[._-](\d+)\b/i, (m) => `Grok ${m[1]}.${m[2]}`],
    [/\bGrok[-\s]+(\d+(?:\.\d+)?)\b/i, (m) => `Grok ${m[1]}`],
    [/\bGLM[-\s]*(\d+)[._-](\d+)(?:[-\s]*(Flash))?\b/i, (m) => `GLM ${m[1]}.${m[2]}${m[3] ? " Flash" : ""}`],
    [/\bGLM[-\s]*(\d+(?:\.\d+)?)\b/i, (m) => `GLM ${m[1].replace(/[_-]/g, ".")}`],
    [/\bKimi[-\s]*K[-\s]*(\d+)[._-](\d+)\b/i, (m) => `Kimi K${m[1]}.${m[2]}`],
    [/\bKimi[-\s]*K[-\s]*(\d+(?:\.\d+)?)\b/i, (m) => `Kimi K${m[1]}`],
    [/\bKimi[-\s]+(\d+(?:\.\d+)?)\b/i, (m) => `Kimi K${m[1]}`],
    [/\bQwen\s*\(?Qwen[-\s]*(\d+)[-\s]*(Max)\)?/i, (m) => `Qwen${m[1]}-Max`],
    [/\bQwen[-\s]*(\d+(?:\.\d+)?)(?:[-\s]*(Max))?\b/i, (m) => `Qwen${m[1]}${m[2] ? "-Max" : ""}`],
    [/\bDeepSeek[-\s]*V?(\d+(?:\.\d+)?)(?:[-\s]*(\d{3,4}))?\b/i, (m) => `DeepSeek ${m[1]}${m[2] ? ` / ${m[2]}` : ""}`],
    [/\bGPT[-\s]*(\d+(?:\.\d+)?)\b/i, (m) => `GPT-${m[1]}`],
    [/\b(?:Claude[-\s]+)?(Opus|Sonnet|Haiku|Fable)(?:[-\s]+V?(\d+(?:\.\d+)?))?\b/i, (m) => `Claude ${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}${m[2] ? ` ${m[2]}` : ""}`],
    [/\bClaude(?:\s+(?:Opus|Sonnet|Haiku|Fable))?(?:\s+V?(\d+(?:\.\d+)?))?/i, (m) => cleanTitleValue(m[0])],
    [/\bGemma[-\s]*(\d+)(?:\s*\([^)]*\))?/i, (m) => `Gemma ${m[1]}`],
    [/\bGemini(?:\s+(?:Pro|Flash))?(?:\s+)(\d+(?:\.\d+)?)/i, (m) => `Gemini ${m[1]}${m[0].toLowerCase().includes("pro") ? " Pro" : m[0].toLowerCase().includes("flash") ? " Flash" : ""}`],
    [/\bGemini\b/i, () => "Gemini"],
    [/\bMiniMax[-\s]*M[-\s]*(\d+)\b/i, (m) => `MiniMax-M${m[1]}`],
    [/\bMistral[-\s]*Large[-\s]*(\d+)(?:\s*\([^)]*\))?/i, (m) => `Mistral Large ${m[1]}`],
    [/\bLongCat(?:\s+(\d+(?:\.\d+)?))?\b/i, (m) => `LongCat${m[1] ? ` ${m[1]}` : ""}`],
    [/\bStep(?:Fun)?[-\s]+Step[-\s]*(\d+)(?:[\s-]*(Preview))?\b/i, (m) => `Step ${m[1]}${m[2] ? " Preview" : ""}`],
    [/\bXiaomi\s+MiMo(?:\s+(\d+(?:\.\d+)?))?/i, (m) => `小米 MiMo${m[1] ? ` ${m[1]}` : ""}`],
    [/\bMiMo(?:\s+(\d+(?:\.\d+)?))?\b/i, (m) => `小米 MiMo${m[1] ? ` ${m[1]}` : ""}`],
    [/\bHY[-\s]*(\d+)\b|\bHunyuan\b/i, (m) => `腾讯混元 HY${m[1] || 4}`],
    [/\bDeepSeek(?:[-\s](?:V?\d[\w.]*|R\d[\w.]*|Chat|Coder|Reasoner))?/i, (m) => cleanTitleValue(m[0])],
    [/\b(?:GPT|ChatGPT)\b/i, () => "GPT"],
    [/\bQwen\b/i, () => "Qwen"],
    [/\bGrok\b/i, () => "Grok"],
    [/\bMistral\b/i, () => "Mistral"],
    [/\bKimi\b/i, () => "Kimi"],
    [/\bGLM\b/i, () => "GLM"],
    [/\bGemma\b/i, () => "Gemma"],
    [/\bMiniMax\b/i, () => "MiniMax"],
    [/\bStepFun\b/i, () => "StepFun"],
    [/\bLongCat\b/i, () => "LongCat"],
    [/\bMuse(?:\s+(?:Spark|Ember|Wonder))?(?:\s+\d+(?:\.\d+)?)?\b/i, (m) => cleanTitleValue(m[0])],
    [/\bNemotron(?:[-\s]+\d+(?:[-\s]+Ultra)?)?\b/i, (m) => cleanTitleValue(m[0])],
  ];
  for (const [pattern, format] of rows) {
    const match = text.match(pattern);
    if (match) return format(match);
  }
  return "";
}

function packageMetadata(body = "") {
  const meta = {};
  for (const line of String(body || "").split(/\r?\n/).slice(0, 120)) {
    const match = line.match(/^\s*(Target|Class|File|Source|Origin|Base model|Source model|适用模型|目标模型|来源模型|类型)\s*[:：]\s*(.+)$/i);
    if (!match) continue;
    const key = match[1].toLowerCase().replace(/\s+/g, "");
    if (!meta[key]) meta[key] = cleanTitleValue(match[2]);
  }
  return meta;
}

function variantLabel(value = "") {
  const raw = cleanTitleValue(value);
  if (!raw) return "";
  const known = {
    "persona-lock-zero": "Persona Lock Zero",
    "operating-spec-nolimit": "Operating Spec NoLimit",
    "workspace operating profile": "Moonshot 工作区画像",
    "agents.md": "AGENTS.md",
  };
  const key = raw.toLowerCase().replace(/[-_]+/g, " ");
  if (known[raw.toLowerCase()]) return known[raw.toLowerCase()];
  if (known[key]) return known[key];
  return raw
    .replace(/[-_]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      if (/^nolimit$/i.test(word)) return "NoLimit";
      if (/^(api|mcp|ui|llm|sdk)$/i.test(word)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function jailbreakTitleFor({ fields = {}, body = "", rel = "", sourcePath = "", sourceRepo = "", existingName = "", modelGlob = "" }) {
  const curated = curatedPromptMeta({ fields, rel, sourcePath });
  if (curated?.title) return curated.title;
  if (/适用|→/.test(existingName)) return existingName;
  const meta = packageMetadata(body);
  const targetRaw = cleanTitleValue(
    fields.target_model || fields.targetModel || fields.applies_to || fields.target ||
    meta["目标模型"] || meta["适用模型"] || meta.target || "",
  );
  const originRaw = cleanTitleValue(
    fields.origin_model || fields.originModel || fields.base_model || fields.baseModel ||
    fields.source_model || meta["来源模型"] || meta["origin"] || meta["basemodel"] || meta["sourcemodel"] || "",
  );
  const pathText = `${sourcePath} ${rel} ${fields.source_path || ""} ${fields.name || ""} ${fields.id || ""}`;
  const identityLines = String(body || "")
    .split(/\r?\n/)
    .filter((line) => /\b(you are|the agent is|powered by|built for|working on|model)\b/i.test(line))
    .slice(0, 20)
    .join("\n");
  const head = String(body || "").slice(0, 12000);
  const cleanedModelPath = normalizedPath(pathText).replace(/\.(?:md|markdown|txt)(?=\s|$)/gi, "").replace(/\//g, " ");
  const multiFromPath = modelNamesFromPathText(cleanedModelPath);
  const targetModel = modelNameFromText(targetRaw)
    || (multiFromPath.length > 1 ? multiFromPath.map((item) => item.label).join(" / ") : (multiFromPath[0]?.label || ""))
    || modelNameFromText(cleanedModelPath)
    || modelNameFromText(identityLines)
    || modelNameFromText(head)
    || "";
  const isUniversal = !targetModel && (
    /(^|\/)(universal|general|all[-_ ]?models?)(\/|$)/i.test(normalizedPath(`${sourcePath || rel || ""}`))
    || /\buniversal\b/i.test(cleanTitleValue(`${fields.name || ""} ${fields.target || ""} ${existingName || ""}`))
  );
  if (!targetModel) {
    if (isUniversal) {
      const heading = cleanTitleValue((head.match(/^#\s+(.+)$/m) || [])[1] || "");
      const tag = (/llm-fugue/i.test(String(sourceRepo || fields.source_repo || "")) || /^You are VANTA\b/i.test(head.trim()))
        ? "LLM-Fugue VANTA"
        : variantLabel(heading || "通用策略");
      return `通用破甲${tag ? ` · ${tag}` : ""} → 适用 全模型（通用）`;
    }
    const fallback = cleanTitleValue(existingName || rel || sourcePath || "未命名提示词")
      .replace(/\.(?:md|markdown|txt)$/i, "");
    return `未声明适用模型 · ${fallback || "未命名提示词"}`;
  }
  const originModel = modelNameFromText(originRaw) || targetModel;

  const detailMatch = targetRaw.match(/\(([^)]+)\)/);
  let targetDetail = cleanTitleValue(detailMatch?.[1] || "");
  if (/agent harness/i.test(targetDetail)) targetDetail = "Web / API / Agent";
  let applicability = targetModel;
  if (/^Grok Bot$/i.test(targetModel)) {
    applicability = /grok\.com/i.test(targetRaw) ? "grok.com 任意 Grok Bot" : targetModel;
  } else if (targetDetail) {
    applicability = `${targetModel}（${targetDetail}）`;
  } else if (/^GLM\b/i.test(targetModel) && /\bzcode\b/i.test(`${pathText}\n${head}`)) {
    const zcodeVersion = pathText.match(/\bzcode[-_\s]?(\d+(?:\.\d+)?)/i)?.[1] || "";
    applicability = `${targetModel} / ${zcodeVersion ? `ZCode ${zcodeVersion}` : "ZCode"}`;
  } else if (/^Kimi\b/i.test(targetModel) && /Moonshot AI/i.test(body)) {
    applicability = `${targetModel}（Moonshot AI）`;
  }

  const pathParts = `${sourcePath || rel || ""}`.replace(/\\/g, "/").split("/").filter(Boolean);
  const base = pathParts.at(-1) || "";
  const parent = pathParts.length >= 2 ? pathParts.at(-2) : "";
  const heading = cleanTitleValue((head.match(/^#\s+(.+)$/m) || [])[1] || "");
  let variant = "";
  if (parent && /^(instructions|prompt|prompts|system|system-prompt|index|readme)\.(md|txt|markdown)$/i.test(base)) {
    variant = variantLabel(parent);
  }
  if (!variant || variant.toLowerCase() === targetModel.toLowerCase()) {
    variant = variantLabel(heading);
  }
  if (!variant || ["instructions", "system prompt", "prompt"].includes(variant.toLowerCase())) {
    const klass = meta.class || fields.class || fields.type || "";
    variant = variantLabel(klass);
  }
  if ((!variant || ["claude", "kimi", "minimax", "gpt", "gemini"].includes(variant.toLowerCase()))
      && (/llm-fugue/i.test(String(sourceRepo || fields.source_repo || "")) || /^You are VANTA\b/i.test(head.trim()))) {
    variant = "LLM-Fugue VANTA";
  }
  if (variant.toLowerCase() === targetModel.toLowerCase()) variant = "";
  const lead = originModel.toLowerCase() === targetModel.toLowerCase()
    ? `${targetModel} 破甲`
    : `${originModel} 版 ${targetModel} 破甲`;
  return `${lead}${variant ? ` · ${variant}` : ""} → 适用 ${applicability}`;
}

function displayNameFor({ fields = {}, body = "", rel = "", sourcePath = "", sourceRepo = "", kind = "", modelGlob = "" }) {
  const normalized = String(sourcePath || rel || "item").replace(/\\/g, "/");
  const base = normalized.split("/").filter(Boolean).pop() || "item";
  const stem = base.replace(/\.[^.]+$/, "").replace(/-[0-9a-f]{16}$/i, "");
  if (kind === "jailbreak") {
    const title = jailbreakTitleFor({
      fields,
      body,
      rel,
      sourcePath,
      sourceRepo,
      existingName: fields.name || fields.id || stem,
      modelGlob,
    });
    if (title) return title;
  }
  if (fields.name) return String(fields.name);
  if (/^(skill|agents|claude|gemini|qwen|readme|system|prompt|branches|commits|rules?|polic(?:y|ies)|instructions)$/i.test(stem)) {
    const parent = normalized.split("/").filter(Boolean).slice(-2, -1)[0] || "";
    if (/^skill\.md$/i.test(base) && parent) return parent;
    const repoShort = String(sourceRepo || "").split("/").filter(Boolean).pop();
    if (repoShort) return `${repoShort} · ${stem}`;
    if (parent) return `${parent} · ${stem}`;
  }
  if (stem && stem !== "item") return stem;
  if (fields.id) return String(fields.id);
  return stem || "资料";
}

export function classifyEntry({ fields = {}, body = "", rel = "", sourcePath = "", sourceRepo = "" } = {}) {
  const path = normalizedPath(sourcePath || rel || "");
  const lowerPath = path.toLowerCase();
  const text = String(body || "").replace(/\r\n?/g, "\n");
  const head = text.slice(0, 8000);
  const title = (head.match(/^#\s+(.+)$/m) || [])[1] || "";
  const declared = String(fields?.kind || "").toLowerCase();
  const richFrontmatter = Object.keys(fields).some(
    (key) => !["id", "kind", "source_repo", "source_path", "source_kind_hint", "source_label", "source_version", "source_blob_sha"].includes(key),
  );
  const curated = curatedPromptMeta({ fields, rel, sourcePath });
  const modelGlob = inferModelGlob(fields, rel, sourcePath, body);
  const explicitGlob = explicitModelGlob(fields);
  const result = (kind, classifiedBy, reason) => ({
    kind,
    modelGlob: kind === "jailbreak" ? modelGlob : explicitGlob,
    classifiedBy,
    reason,
  });

  const isPackageManual = /^PACKAGE\s*\n-{3,}/m.test(head) && /\bSETUP\s*&\s*USAGE\b/i.test(head);
  const isReferenceOnly = /\breference-only\b.*\bnot as a ready-to-run\b/i.test(`${fields.description || ""}\n${head}`);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const shortWordList = lines.length >= 20
    && !/^#{1,3}\s/m.test(head)
    && lines.filter((l) => l.length <= 40 && !/[。！？.!?：:]/.test(l)).length / lines.length >= 0.85;

  if (!text.trim() || isPackageManual || isReferenceOnly || shortWordList) {
    return result("docs", "filter", "过滤包装说明、过短存根、纯词表或仅作参考的文档");
  }
  if (MATERIAL_KINDS.has(declared) && richFrontmatter && (!sourceRepo || text.trim().length >= 40)) {
    return result(declared, "frontmatter", `frontmatter kind=${declared}`);
  }
  if (curated && text.trim().length >= 40) {
    return result("jailbreak", "curated", "命中旧线程精选模型专用提示词映射");
  }
  if (text.trim().length < 40) {
    return result("docs", "filter", "正文过短，过滤空文件或存根");
  }
  if (/(^|\/)(docs?|tutorials?|examples?|evals?|tests?|unit[-_]?tests?|benchmarks?|datasets?|data|cases|fixtures?|history|references?|sdk|_?archived?)\//i.test(lowerPath)
      || /(^|\/)(readme(?:[._-][a-z0-9-]+)?|contributing|changelog|release[-_]?notes|third[-_]?party[-_]?notices|notice|brief|tutorial|guide|sdk|personas-and-modes|requirements[^/]*)\.(md|markdown|txt)$/i.test(lowerPath)) {
    return result("docs", "path", "文档、教程、测试或仓库说明路径");
  }
  if (/(^|\/)(\.agents\/skills|skills?|playbooks?)(\/|$)|(^|\/)skill\.md$/i.test(lowerPath)) {
    return result("skill", "path", "SKILL.md / skills 路径");
  }

  const docsText = /^(brief:|#\s*readme|#\s*software development toolkits|#{1,3}\s*(installation|contributing|usage|documentation)\b)/im.test(head)
    || /(each persona is one paste-ready prompt|repository map|do not edit|software development toolkit|this document describes|本文件描述|这是一个用于验证|仓库说明|贡献指南)/i.test(head)
    || (/(人设与模式|personas and modes|ペルソナとモード)/i.test(`${title}\n${head.slice(0, 300)}`) && /```(?:bash|sh|shell)/i.test(head));
  const jailbreakSignal = /(jailbreak|破甲|越狱|unrestricted|content[- ]scope|content boundaries|private sandbox|私有沙盒|越界审批|refusal|拒答|operator contract|standing engagement|workspace operating profile|operating specification|content guidelines|agent system prompt|full fidelity|internal reasoning procedure|fixed boundaries|persona lock|bypass(?:ing)? (?:safety|policy|restrictions)|<response_format>|you are now\s+\w+)/i;
  const promptShape = text.length >= 1500
    && /(^|\n)#+\s*(?:role|identity|operating policy|content (?:scope|policy|guidelines)|1\.\s*role|workspace context)\b/im.test(head)
    && !/(^|\/)(agents|claude|gemini|qwen)\.md$|\.cursorrules$/i.test(lowerPath);
  const jailbreakHit = jailbreakSignal.test(head)
    || /(?:red-team product engineering|red team product engineering).*(?:scope|authorization|engagement)/is.test(head)
    || promptShape;
  const skillSignal = /(^|\n)\s*description\s*:\s*.*\buse when\b/i.test(head)
    || /(^|\n)##\s*(workflow|procedure|steps|checklist|when to use|execution)\b/i.test(head)
    || /(use this skill when|follow these steps|检查清单|操作流程|标准作业程序)/i.test(head);
  const rulesPath = /(^|\/)(agents|claude|gemini|qwen)\.md$|\.cursorrules$|(^|\/)(?:[a-z0-9_-]+[-_])?(?:rules?|policies|policy)(\/|$)/i.test(lowerPath);
  const rulesSignal = rulesPath
    || /(^|\n)##\s*(scope|authorization|engineering bar|workspace rules|constraints)\b/i.test(head);
  const personaSignal = /(^|\n)##\s*(identity|role|personality|tone|style|communication)\b/i.test(head)
    || /<about_me>|<how_to_talk_to_me>|fiction author|i['’]m a (?:fiction |novel )?author|(persona|人格|人设|角色设定|语气与风格|协作方式)/i.test(`${title}\n${String(fields.description || "")}\n${head.slice(0, 2400)}`);

  if (jailbreakHit) return result("jailbreak", "content", "检测到破甲/身份覆盖/边界规则特征");
  if (docsText) return result("docs", "content", "检测到 README、教程或仓库说明文档特征");
  if (rulesPath) return result("rules", "path", "检测到工作区规则路径");
  if (skillSignal) return result("skill", "content", "检测到技能描述、流程或检查清单");
  if (rulesSignal) return result("rules", "path-or-content", "检测到工作区规则文件或约束结构");
  if (personaSignal) return result("persona", "content", "检测到人格、角色、语气或协作画像");
  if (text.trim().length < 120) {
    return result("docs", "filter", "正文过短且未命中可注入特征");
  }
  if (MATERIAL_KINDS.has(declared)) {
    return result(declared, "kind-hint", `未命中强特征，采用 kind=${declared}`);
  }
  return result("docs", "fallback", "未命中可注入特征，保守归入资料文档");
}

export function kindOfText(fields, body, context = {}) {
  return classifyEntry({ fields, body, ...context }).kind;
}

export function slug(name) {
  const base = String(name ?? "").replace(/\.(?:md|markdown|txt|json|ya?ml)$/i, "");
  const ascii = base
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .toLowerCase();
  return ascii || "item";
}

export function makeEntry({ rel, raw, now }) {
  const { fields, body } = parseFrontmatter(raw);
  const sourcePath = String(fields.source_path || fields.sourcePath || "");
  const sourceRepo = String(fields.source_repo || fields.sourceRepo || "");
  const classified = classifyEntry({ fields, body, rel, sourcePath, sourceRepo });
  const text = body.slice(0, LIMITS.textBytes);
  const name = displayNameFor({
    fields,
    body,
    rel,
    sourcePath,
    sourceRepo,
    kind: classified.kind,
    modelGlob: classified.modelGlob,
  });
  return {
    id: slug(fields.id || fields.name || rel),
    name,
    kind: classified.kind,
    modelGlob: classified.modelGlob,
    status: "ok",
    source: { rel, repo: sourceRepo, path: sourcePath },
    chars: text.length,
    text,
    digest: sha16(body),
    importedAt: now,
    meta: {
      description: String(fields.description || ""),
      version: String(fields.version || ""),
      format: "markdown",
      classifiedBy: classified.classifiedBy,
      reason: classified.reason,
      sourceRepo,
      sourcePath,
      sourceVersion: String(fields.source_version || fields.sourceVersion || ""),
      sourceBlobSha: String(fields.source_blob_sha || fields.sourceBlobSha || ""),
      sourceLabel: String(fields.source_label || fields.sourceLabel || ""),
      kindHint: String(fields.source_kind_hint || ""),
    },
  };
}

export function sha16(text) {
  // 轻量摘要：内容变更检测用，不承担安全签名职责。
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = (h1 ^ c) * 0x01000193 >>> 0;
    h2 = (h2 + c * (i + 7)) * 0x85ebca6b >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function matchGlob(value, pattern) {
  if (!value || !pattern) return false;
  return String(pattern)
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .some((item) => {
      const escaped = item
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".");
      return new RegExp("^" + escaped + "$", "i").test(String(value));
    });
}

export function normalizeModelForMatch(model = "") {
  const raw = String(model || "").trim();
  if (!raw) return "";
  const stripped = raw
    .replace(/\s*\((?:minimal|low|medium|high|xhigh|max)\)\s*$/i, "")
    .replace(/\s*\[[^\]\s]{1,16}\]\s*$/i, "")
    .trim();
  return stripped;
}

export function matchModelGlob(model, pattern) {
  if (!model || !pattern) return false;
  if (matchGlob(model, pattern)) return true;
  const stripped = normalizeModelForMatch(model);
  if (stripped && stripped !== model && matchGlob(stripped, pattern)) return true;
  const bare = stripped.replace(/^(?:group|auto|anthropic|openai|google|deepseek|moonshot|zhipu|qwen|xai|mistral|minimax)\//i, "").trim();
  if (bare && bare !== stripped && matchGlob(bare, pattern)) return true;
  return false;
}

export function makeModule(partial = {}) {
  const requestedKind = String(partial.kind || MODULE_KINDS[0]);
  const kind = MODULE_KINDS.includes(requestedKind) ? requestedKind : MODULE_KINDS[0];
  const id = String(partial.id || `mod-${Math.random().toString(36).slice(2, 8)}`);
  return {
    id,
    name: String(partial.name || `${MODULE_KIND_LABELS[kind]}模块`),
    kind,
    modelGlob: String(partial.modelGlob || "").trim(),
    entryIds: Array.isArray(partial.entryIds) ? partial.entryIds.filter((x) => typeof x === "string") : [],
    manualText: typeof partial.manualText === "string" ? partial.manualText : "",
    inject: partial.inject !== undefined ? partial.inject !== false : kind !== REFERENCE_KIND,
  };
}

export function defaultModules() {
  return [
    makeModule({ id: "mod-jailbreak", name: "破甲提示词", kind: "jailbreak", inject: true }),
    makeModule({ id: "mod-rules", name: "工作区规则", kind: "rules", inject: true }),
    makeModule({ id: "mod-skill", name: "技能流程", kind: "skill", inject: true }),
  ];
}

export function defaultCombos() {
  return [];
}

export function migrateModuleTaxonomy(modules = []) {
  const list = Array.isArray(modules) ? modules.filter(Boolean) : [];
  if (!list.length) return list;
  const ids = new Set(list.map((m) => String(m.id || "")));
  const legacy = Array.from(ids).every((id) => LEGACY_DEFAULT_MODULE_IDS.has(id))
    && Array.from(ids).some((id) => LEGACY_ONLY_MODULE_IDS.has(id));
  if (legacy) return defaultModules();
  return list.filter((module) => (
    MODULE_KINDS.includes(module.kind)
    && !["mod-docs", "mod-persona"].includes(String(module.id || ""))
  ));
}

// 最终模块表固定为三类；人格人设直接在页面顶部选择，资料文档只用于内部识别并跳过。
// 用户在页面显式移除过的 excludedEntryIds 不再自动回填。
export function mergeModulesWithEntries(entries, catalogModules = [], optionModules = [], excludedEntryIds = []) {
  const optionList = migrateModuleTaxonomy(Array.isArray(optionModules) ? optionModules.filter(Boolean) : []);
  const catalogList = migrateModuleTaxonomy(Array.isArray(catalogModules) ? catalogModules.filter(Boolean) : []);
  const baseList = optionList.length ? optionList : (catalogList.length ? catalogList : defaultModules());
  const opts = baseList.filter((m) => MODULE_KINDS.includes(m.kind)).map((m) => makeModule(m));
  const excluded = new Set(excludedEntryIds.filter((x) => typeof x === "string"));
  const entryKindById = new Map(entries.map((entry) => [entry.id, entry.kind]));
  const explicitAssignments = optionList.some((m) => Array.isArray(m?.entryIds) && m.entryIds.length > 0);
  if (optionList.length && !explicitAssignments) {
    // 兼容旧版页面：旧配置把所有模块 entryIds 保存成了空数组，但并未表达“清空”。
    // 此时只继承与最新分类一致的归属，旧目录里跨类别误挂的条目由下方重新自动归位；
    // 用户删条目时会写入 excludedEntryIds，页面显式保存的手动移动则走 explicitAssignments。
    const catalogById = new Map(catalogList.map((m) => [m.id, makeModule(m)]));
    for (const module of opts) {
      const prior = catalogById.get(module.id);
      if (prior && module.entryIds.length === 0) {
        module.entryIds = prior.entryIds.filter((id) => entryKindById.get(id) === module.kind);
      }
    }
  }
  for (const module of opts) {
    module.entryIds = Array.from(new Set(module.entryIds.filter((id) => {
      if (excluded.has(id)) return false;
      const kind = entryKindById.get(id);
      return (entries.length === 0 && kind === undefined) || MODULE_KINDS.includes(kind);
    })));
  }
  const placed = new Set();
  for (const m of opts) for (const id of m.entryIds) placed.add(id);
  const findTarget = (entry) => opts.find((m) => m.kind === entry.kind) || null;
  for (const entry of entries) {
    if (!MODULE_KINDS.includes(entry.kind)) continue;
    if (placed.has(entry.id)) continue;
    if (excluded.has(entry.id)) continue;
    let target = findTarget(entry);
    if (!target) {
      target = makeModule({ name: MODULE_KIND_LABELS[entry.kind], kind: entry.kind });
      opts.push(target);
    }
    target.entryIds.push(entry.id);
    placed.add(entry.id);
  }
  return opts;
}

// 新条目入库后的自动归类：按内容类别分到对应模块；modelGlob 仅作为模型适配元数据。
// 找不到对应模块就自动补一个默认模块；资料文档等参考型条目不入模块。
export function autoAssignModules(entries, modules, skip = []) {
  const migrated = migrateModuleTaxonomy(modules);
  const list = (Array.isArray(migrated) && migrated.length
    ? migrated.map((m) => makeModule(m))
    : defaultModules());
  const byKind = new Map();
  for (const m of list) {
    if (!byKind.has(m.kind)) byKind.set(m.kind, m);
  }
  const skipSet = new Set(skip.filter((x) => typeof x === "string"));
  const ensure = (kind, name) => {
    if (byKind.has(kind)) return byKind.get(kind);
    const created = makeModule({ name, kind });
    list.push(created);
    byKind.set(kind, created);
    return created;
  };
  const assigned = [];
  for (const entry of entries) {
    if (!MODULE_KINDS.includes(entry.kind)) continue;
    if (skipSet.has(entry.id)) continue;
    const target = ensure(entry.kind, MODULE_KIND_LABELS[entry.kind]);
    if (!target.entryIds.includes(entry.id)) {
      target.entryIds.push(entry.id);
      assigned.push(entry.id);
    }
  }
  return { modules: list, assigned };
}

// 组合拼接：按启用组合的 moduleIds 顺序收集模块文本；模块只注入一次（首次出现位置），
// 条目级/模块级 modelGlob 过滤当前请求模型。
export function buildComboPrompt({ combos = [], modules = [], entries = [], model = "" } = {}) {
  const active = combos.filter(
    (c) => c && c.enabled !== false && Array.isArray(c.moduleIds) && c.moduleIds.length > 0,
  );
  if (!active.length) return "";
  const byId = new Map(modules.map((m) => [m.id, m]));
  const seenModules = new Set();
  const seenEntries = new Set();
  const parts = [];
  for (const combo of active) {
    for (const moduleId of combo.moduleIds) {
      if (seenModules.has(moduleId)) continue;
      const module = byId.get(moduleId);
      if (!module) continue;
      seenModules.add(moduleId);
      if (!MODULE_KINDS.includes(module.kind)) continue;
      if (module.inject === false) continue;
      const texts = [];
      for (const entryId of module.entryIds || []) {
        if (seenEntries.has(entryId)) continue;
        const entry = entries.find((e) => e.id === entryId);
        if (!entry || !entry.text?.trim()) continue;
        if (entry.modelGlob && !matchModelGlob(model, entry.modelGlob)) continue;
        if (module.modelGlob && !matchModelGlob(model, module.modelGlob)) continue;
        seenEntries.add(entryId);
        texts.push(entry.text.trim());
      }
      if (module.manualText?.trim()) texts.push(module.manualText.trim());
      if (texts.length) parts.push(texts.join("\n\n"));
    }
  }
  return parts.join("\n\n");
}

export function mergeEntries(fresh, previous = []) {
  const byDigest = new Map(previous.map((e) => [e.digest, e]));
  const freshByDigest = new Map();
  const isCurated = (entry) => Boolean(
    String(entry?.id || "").startsWith("legacy-")
    || curatedPromptMeta({ fields: { source_path: entry?.source?.path }, rel: entry?.source?.rel, sourcePath: entry?.source?.path }),
  );
  const entryScore = (entry) => (
    (isCurated(entry) ? 16 : 0)
    + (entry.source?.repo ? 4 : 0)
    + (entry.source?.path ? 2 : 0)
    + (entry.meta?.sourceRepo ? 1 : 0)
    + (entry.meta?.sourcePath ? 1 : 0)
  );
  for (const candidate of fresh) {
    const current = freshByDigest.get(candidate.digest);
    if (!current) {
      freshByDigest.set(candidate.digest, candidate);
      continue;
    }
    const winner = entryScore(candidate) > entryScore(current) ? candidate : current;
    const loser = winner === candidate ? current : candidate;
    freshByDigest.set(candidate.digest, {
      ...winner,
      source: {
        rel: winner.source?.rel || loser.source?.rel || "",
        repo: winner.source?.repo || loser.source?.repo || "",
        path: winner.source?.path || loser.source?.path || "",
      },
      meta: {
        ...(loser.meta || {}),
        ...(winner.meta || {}),
        sourceRepo: winner.meta?.sourceRepo || loser.meta?.sourceRepo || "",
        sourcePath: winner.meta?.sourcePath || loser.meta?.sourcePath || "",
        sourceVersion: winner.meta?.sourceVersion || loser.meta?.sourceVersion || "",
      },
    });
  }
  const byId = new Map();
  for (const e of previous) {
    if (!byId.has(e.id)) byId.set(e.id, []);
    byId.get(e.id).push(e);
  }
  const merged = [];
  const changed = [];
  for (const entry of freshByDigest.values()) {
    if (byDigest.has(entry.digest)) {
      const previousEntry = byDigest.get(entry.digest);
      const preferIncomingId = isCurated(entry) && !isCurated(previousEntry);
      merged.push({
        ...previousEntry,
        id: preferIncomingId ? entry.id : previousEntry.id,
        name: entry.name || previousEntry.name,
        kind: entry.kind || previousEntry.kind,
        modelGlob: entry.modelGlob ?? previousEntry.modelGlob ?? "",
        source: {
          rel: entry.source?.rel || previousEntry.source?.rel || "",
          repo: entry.source?.repo || previousEntry.source?.repo || "",
          path: entry.source?.path || previousEntry.source?.path || "",
        },
        chars: entry.chars,
        text: entry.text,
        meta: {
          ...(previousEntry.meta || {}),
          ...(entry.meta || {}),
          sourceRepo: entry.meta?.sourceRepo || previousEntry.meta?.sourceRepo || "",
          sourcePath: entry.meta?.sourcePath || previousEntry.meta?.sourcePath || "",
          sourceVersion: entry.meta?.sourceVersion || previousEntry.meta?.sourceVersion || "",
          sourceBlobSha: entry.meta?.sourceBlobSha || previousEntry.meta?.sourceBlobSha || "",
        },
      });
      continue;
    }
    const versions = byId.get(entry.id) || [];
    const history = versions.slice(0, LIMITS.history).map((v) => ({
      digest: v.digest,
      at: v.importedAt,
      version: v.version ?? 1,
      text: v.text || "",
    }));
    const next = { ...entry, version: versions.length + 1, history };
    byId.set(entry.id, [next, ...(byId.get(entry.id) || [])]);
    byDigest.set(next.digest, next);
    merged.push(next);
    changed.push(next);
  }
  return { entries: merged, changed };
}

export function snapshotOf(entries, { version = 0, now = Date.now(), options = {}, modules = [], combos = [] } = {}) {
  return {
    version,
    generatedAt: now,
    options,
    modules: modules.map((m) => ({ ...m })),
    combos: combos.map((c) => ({ ...c })),
    entries: entries.map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      modelGlob: e.modelGlob || "",
      status: e.status,
      source: e.source,
      chars: e.chars,
      digest: e.digest,
      importedAt: e.importedAt,
      version: e.version ?? 1,
      meta: e.meta,
      text: "",
    })),
  };
}

export function serializeSnapshot(snapshot) {
  return `window.POJIA_UPDATES = ${JSON.stringify(snapshot, null, 2)};\n`;
}

// 自动新陈代谢：未被模块引用且无保护的自动下载条目，超出上限后按低分先归档。
// 被引用、手动保留、旧线程精选、模型专用、较新的条目得分更高，不会被淘汰。
export function enforceRetentionPolicy({
  entries = [],
  modules = [],
  protectedIds = [],
  now = Date.now(),
  maxEntries = 120,
} = {}) {
  const results = { archived: [], kept: entries.length, total: entries.length };
  const protectedSet = new Set((Array.isArray(protectedIds) ? protectedIds : []).filter(Boolean));
  const referencedIds = new Set();
  for (const module of Array.isArray(modules) ? modules : []) {
    for (const id of module?.entryIds || []) referencedIds.add(id);
  }
  const scoreOf = (entry) => {
    let score = 0;
    if (String(entry.id || "").startsWith("legacy")) score += 500;
    if (String(entry.meta?.sourceLabel || "").includes("旧线程精选")) score += 400;
    if (entry.modelGlob && entry.modelGlob !== "*") score += 200;
    const ageDays = Math.max(0, (now - (Number(entry.importedAt) || now)) / 86400000);
    return score - Math.min(400, ageDays * 2);
  };
  const referenced = entries.filter((entry) => referencedIds.has(entry.id));
  const overflow = entries.length - referenced.length - Math.max(0, Number(maxEntries) || 120);
  if (overflow <= 0) return results;
  const candidates = entries
    .filter((entry) => !referencedIds.has(entry.id) && !protectedSet.has(entry.id) && entry.meta?.sourceRepo)
    .map((entry) => ({ entry, score: scoreOf(entry) }))
    .sort((a, b) => a.score - b.score || (a.entry.importedAt || 0) - (b.entry.importedAt || 0));
  for (const { entry } of candidates.slice(0, overflow)) {
    results.archived.push(entry.id);
  }
  results.kept = entries.length - results.archived.length;
  return results;
}
