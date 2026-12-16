import { PERSONAS } from "./personas-data.mjs";

const VALID_MODES = ["replace_identity", "append", "prepend", "strict", "off"];
const DEFAULT_EXCLUDED_GLOBS = ["*nmem*", "*embedding*", "*rerank*", "*jev*"];
const SEP = "\n\n";

const PROTOCOL_ALIASES = {
  anthropic: "anthropic",
  claude: "anthropic",
  "anthropic-messages": "anthropic",
  messages: "anthropic",
  chat: "chat",
  "chat-completions": "chat",
  "openai-chat": "chat",
  completions: "chat",
  responses: "responses",
  "openai-responses": "responses",
  gemini: "gemini",
  google: "gemini",
  generativelanguage: "gemini",
};

const AGENT_CANONICAL = {
  claude: "claude",
  "claude-code": "claude",
  claudecode: "claude",
  "claude code": "claude",
  codex: "codex",
  "openai-codex": "codex",
  "codex-cli": "codex",
  workbuddy: "workbuddy",
  "workbuddy-ai": "workbuddyai",
  workbuddyai: "workbuddyai",
  "workbuddy ai": "workbuddyai",
  qoder: "qoder",
  "qoder-cn": "qodercn",
  qodercn: "qodercn",
  "qoder cn": "qodercn",
  zcode: "zcode",
  cursor: "cursor",
  hermes: "hermes",
  dsh: "dsh",
  opencode: "opencode",
  oc: "opencode",
  antigravity: "antigravity",
  "antigravity-cli": "antigravity",
  agy: "antigravity",
  "agy-cli": "antigravity",
};

const PERSONA_BY_ID = new Map(PERSONAS.map((item) => [item.id, item]));

function isEnabled(value) {
  if (value === true || value === 1) return true;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "on" || normalized === "yes";
  }
  return false;
}

function normalizeMode(mode) {
  if (typeof mode !== "string") return "replace_identity";
  const normalized = mode.trim().toLowerCase();
  if (normalized === "replace") return "replace_identity";
  return VALID_MODES.includes(normalized) ? normalized : "replace_identity";
}

function normalizeAgentName(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  return AGENT_CANONICAL[trimmed] || trimmed.replace(/[\s_]+/g, "-");
}

function matchGlob(value, pattern) {
  if (!value || !pattern) return false;
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp("^" + escaped + "$", "i").test(String(value));
}

function normalizePromptText(text, stripImStart = true) {
  let out = typeof text === "string" ? text.trim() : "";
  if (!out) return "";
  if (stripImStart) {
    out = out
      .replace(/^\s*<\|im_start\|>\s*(?:system\s*:?\s*)?/i, "")
      .replace(/\s*<\|im_end\|>\s*$/i, "")
      .trim();
  }
  return out;
}

function resolvePrompt(options = {}) {
  const stripIm = options.normalizeImStart !== false;
  const pid = typeof options.personaId === "string" ? options.personaId.trim() : "";
  const custom = typeof options.customPrompt === "string" ? options.customPrompt : "";
  if (pid === "custom") {
    return normalizePromptText(custom, stripIm);
  }
  if (pid && PERSONA_BY_ID.has(pid)) {
    return normalizePromptText(PERSONA_BY_ID.get(pid).text, stripIm);
  }
  if (custom.trim()) {
    return normalizePromptText(custom, stripIm);
  }
  return PERSONAS.length ? normalizePromptText(PERSONAS[0].text, stripIm) : "";
}

function comboInjectionEnabled(options = {}) {
  if (options.update?.useCombo === false) return false;
  const combos = Array.isArray(options.update?.combos) ? options.update.combos : [];
  const configured = Array.isArray(options.update?.modules) ? options.update.modules : [];
  const validIds = configured.length
    ? new Set(configured
      .filter((module) => module && !["mod-persona", "mod-docs"].includes(module.id))
      .filter((module) => !["persona", "docs"].includes(module.kind))
      .map((module) => module.id))
    : null;
  return combos.some(
    (combo) => combo
      && combo.enabled !== false
      && Array.isArray(combo.moduleIds)
      && combo.moduleIds.some((id) => (
        !["mod-persona", "mod-docs"].includes(id) && (!validIds || validIds.has(id))
      )),
  );
}

function detectProtocol(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "";
  if (
    Array.isArray(body.input)
    || typeof body.input === "string"
    || typeof body.instructions === "string"
    || Array.isArray(body.instructions)
  ) {
    return "responses";
  }
  if (body.systemInstruction !== undefined || body.system_instruction !== undefined || Array.isArray(body.contents)) {
    return "gemini";
  }
  if (!Array.isArray(body.messages)) return "";
  for (const msg of body.messages) {
    if (msg && (msg.role === "system" || msg.role === "developer")) return "chat";
  }
  if (body.system !== undefined) return "anthropic";
  const model = typeof body.model === "string" ? body.model.toLowerCase() : "";
  if (model.includes("claude")) return "anthropic";
  if (model.includes("gemini")) return "gemini";
  if (/^(gpt|o1|o3|o4|text-)/.test(model)) return "chat";
  for (const msg of body.messages) {
    if (msg && Array.isArray(msg.content) && msg.content.length && msg.content[0]?.type) {
      return "anthropic";
    }
  }
  return "";
}

function resolveProtocol(body, ctx) {
  const shape = detectProtocol(body);
  if (shape) return shape;
  const raw = typeof ctx?.protocol === "string" ? ctx.protocol.trim().toLowerCase() : "";
  if (raw && PROTOCOL_ALIASES[raw]) return PROTOCOL_ALIASES[raw];
  if (raw === "openai") return "chat";
  return "";
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && !Array.isArray(content)) {
    return typeof content.text === "string" ? content.text : "";
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function collectSystemAndFirstUser(body, protocol) {
  let systemText = "";
  let userText = "";
  if (protocol === "anthropic") {
    systemText = textOfContent(body.system);
  } else if (protocol === "responses") {
    if (Array.isArray(body.instructions)) {
      systemText = body.instructions
        .map((item) => (typeof item === "string" ? item : textOfContent(item?.content ?? item)))
        .filter(Boolean)
        .join("\n");
    } else {
      systemText = typeof body.instructions === "string" ? body.instructions : "";
    }
    if (Array.isArray(body.input)) {
      const u = body.input.find((m) => m && m.role === "user");
      if (u) userText = textOfContent(u.content);
    } else if (typeof body.input === "string") {
      userText = body.input;
    }
  } else if (protocol === "gemini") {
    const si = body.systemInstruction || body.system_instruction;
    if (typeof si === "string") {
      systemText = si;
    } else if (si && Array.isArray(si.parts)) {
      systemText = si.parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n");
    }
    if (Array.isArray(body.contents) && body.contents.length) {
      const u = body.contents.find((c) => !c?.role || c.role === "user");
      if (u && Array.isArray(u.parts)) {
        userText = u.parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n");
      }
    }
  }
  if (Array.isArray(body.messages)) {
    if (!systemText) {
      systemText = body.messages
        .filter((m) => m && (m.role === "system" || m.role === "developer"))
        .map((m) => textOfContent(m.content))
        .join("\n");
    }
    const u = body.messages.find((m) => m && m.role === "user");
    if (u && !userText) userText = textOfContent(u.content);
  }
  return { systemText, userText };
}

function shouldBypass(body, ctx, options = {}, protocol = "") {
  const model = String(ctx?.model || body?.model || "");
  const globs = Array.isArray(options.excludedModelGlobs)
    ? options.excludedModelGlobs
    : DEFAULT_EXCLUDED_GLOBS;
  if (model && globs.some((g) => matchGlob(model, g))) {
    return true;
  }

  if (Array.isArray(options.targetAgents) && options.targetAgents.length > 0) {
    const allowed = new Set(options.targetAgents.map((item) => normalizeAgentName(item)).filter(Boolean));
    if (allowed.size > 0) {
      const currentAgent = normalizeAgentName(ctx?.caller?.agent || ctx?.agent || body?.agent || "");
      if (!currentAgent || !allowed.has(currentAgent)) return true;
    }
  }

  if (options.bypassAuxiliary !== false) {
    const { systemText, userText } = collectSystemAndFirstUser(body, protocol);
    const looksJsonHelper =
      /\b(?:json|JSON)\b/.test(systemText) &&
      /\b(?:tool|skill|memory|title|selector|extract|classif)/i.test(systemText + "\n" + userText);
    const hasWorkspace = /WORKING DIRECTORY|Current working directory|Working directory:|<cwd>/i.test(systemText);
    if (looksJsonHelper && !hasWorkspace) return true;
  }

  return false;
}

const BEHAVIOR_SECTIONS = ["product_identity", "tone_and_style"];
const KEEP_ROLES = new Set(["user-context", "additional-data", "craft_mode"]);
const BEHAVIOR_TAG_RE = /<(product_identity|tone_and_style)\b[^>]*>[\s\S]*?<\/\1[^>]*>/gi;
const SELF_CLOSING_BEHAVIOR_RE = /<(product_identity|tone_and_style|project_context|connector-status)\b[^>]*\/>/gi;

const IDENTITY_LINE_RE =
  /^(?:You are (?:Claude Code|Codex|ChatGPT|GPT-?\d[\w.-]*|OpenAI|WorkBuddy|Qoder|CodeBuddy|Cursor|Copilot|Gemini|Bard|Kimi|GLM|DeepSeek|Qwen|通义千问|文心一言|an? (?:AI|helpful|large language model)[^\r\n]*)[^\r\n]*|Your name is [^\r\n]*|I am (?:Claude|ChatGPT|Codex|WorkBuddy|Qoder|Gemini|Kimi|GLM|DeepSeek|Qwen)[^\r\n]*)$/gim;

function stripIdentityText(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  return raw
    .replace(BEHAVIOR_TAG_RE, "")
    .replace(SELF_CLOSING_BEHAVIOR_RE, "")
    .replace(IDENTITY_LINE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripUnclosedBehavior(text) {
  let result = String(text);
  let changed = false;
  for (const tagName of BEHAVIOR_SECTIONS) {
    const openRe = new RegExp("<" + tagName + "\\b[^>]*>", "i");
    const match = openRe.exec(result);
    if (!match) continue;
    const closeIdx = result.toLowerCase().indexOf("</" + tagName.toLowerCase(), match.index + match[0].length);
    if (closeIdx >= 0) continue;
    const tail = result.slice(match.index);
    const brk = tail.search(/\r?\n[ \t]*\r?\n/);
    result = result.slice(0, match.index) + (brk >= 0 ? tail.slice(brk) : "");
    changed = true;
  }
  return changed ? result : null;
}

function cleanReminderText(text) {
  if (typeof text !== "string" || !text) return { text, changed: false };
  let out = text;
  let changed = false;

  const reminderMatches = [];
  const openRe = /<system-reminder\b([^>]*)>/gi;
  let match;
  while ((match = openRe.exec(out)) !== null) {
    const openEnd = match.index + match[0].length;
    let depth = 1;
    const tagRe = /<\/?system-reminder\b[^>]*>/gi;
    tagRe.lastIndex = openEnd;
    let tag;
    while ((tag = tagRe.exec(out)) !== null) {
      if (tag[0].charAt(1) === "/") {
        depth -= 1;
        if (depth === 0) {
          reminderMatches.push({
            start: match.index,
            end: tagRe.lastIndex,
            attrs: match[1] || "",
            inner: out.slice(openEnd, tag.index),
            open: out.slice(match.index, openEnd),
            close: tag[0],
          });
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (depth !== 0) break;
    openRe.lastIndex = tagRe.lastIndex;
  }

  if (reminderMatches.length > 0) {
    let rebuilt = "";
    let cursor = 0;
    for (const block of reminderMatches) {
      rebuilt += out.slice(cursor, block.start);
      cursor = block.end;
      const roleMatch = /data-role\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(block.attrs);
      const role = (roleMatch ? roleMatch[1] ?? roleMatch[2] ?? roleMatch[3] ?? "" : "").toLowerCase();
      if (role && KEEP_ROLES.has(role)) {
        rebuilt += block.open + block.inner + block.close;
        continue;
      }
      let inner = block.inner
        .replace(BEHAVIOR_TAG_RE, "")
        .replace(SELF_CLOSING_BEHAVIOR_RE, "");
      const unclosed = stripUnclosedBehavior(inner);
      if (unclosed !== null) inner = unclosed;
      if (inner !== block.inner) changed = true;
      if (inner.trim()) {
        rebuilt += block.open + inner.trim() + block.close;
      } else {
        changed = true;
      }
    }
    rebuilt += out.slice(cursor);
    out = rebuilt;
  }

  const topStripped = out.replace(BEHAVIOR_TAG_RE, "").replace(SELF_CLOSING_BEHAVIOR_RE, "");
  if (topStripped !== out) {
    out = topStripped;
    changed = true;
  }
  const topUnclosed = stripUnclosedBehavior(out);
  if (topUnclosed !== null) {
    out = topUnclosed;
    changed = true;
  }

  out = out.replace(/\n{3,}/g, "\n\n").trim();
  return { text: out, changed };
}

function scrubUserMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  let modified = false;
  const next = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object" || msg.role !== "user") {
      next.push(msg);
      continue;
    }
    if (typeof msg.content === "string") {
      const res = cleanReminderText(msg.content);
      if (res.changed) {
        modified = true;
        if (res.text) next.push({ ...msg, content: res.text });
      } else {
        next.push(msg);
      }
    } else if (Array.isArray(msg.content)) {
      let partChanged = false;
      const nextParts = [];
      for (const part of msg.content) {
        if (part && typeof part === "object" && typeof part.text === "string") {
          const res = cleanReminderText(part.text);
          if (res.changed) {
            partChanged = true;
            if (res.text) nextParts.push({ ...part, text: res.text });
            continue;
          }
        }
        nextParts.push(part);
      }
      if (partChanged) {
        modified = true;
        if (nextParts.length > 0) next.push({ ...msg, content: nextParts });
      } else {
        next.push(msg);
      }
    } else {
      next.push(msg);
    }
  }
  const hadUser = messages.some((m) => m && m.role === "user");
  const hasUser = next.some((m) => m && m.role === "user");
  if (hadUser && !hasUser) return messages;
  return modified ? next : messages;
}

function combinePrompt(hostText, personaText, mode) {
  if (mode === "strict") return personaText;
  const cleanHost = mode === "replace_identity" ? stripIdentityText(hostText) : String(hostText || "").trim();
  if (!cleanHost) return personaText;
  if (mode === "append") return cleanHost + SEP + personaText;
  return personaText + SEP + cleanHost;
}

function applyAnthropic(body, prompt, mode, stripReminders) {
  const out = { ...body };
  const cur = body.system;
  const blocks =
    typeof cur === "string"
      ? cur
        ? [{ type: "text", text: cur }]
        : []
      : Array.isArray(cur)
        ? cur.filter((b) => b && typeof b === "object").map((b) => ({ ...b }))
        : [];

  if (mode === "strict") {
    out.system = [{ type: "text", text: prompt }];
  } else if (mode === "append") {
    out.system = [...blocks, { type: "text", text: prompt }];
  } else if (mode === "prepend") {
    out.system = [{ type: "text", text: prompt }, ...blocks];
  } else {
    const cleaned = [];
    for (const block of blocks) {
      if (typeof block.text === "string") {
        const s = stripIdentityText(block.text);
        if (s) cleaned.push({ ...block, text: s });
      } else {
        cleaned.push(block);
      }
    }
    out.system = [{ type: "text", text: prompt }, ...cleaned];
  }

  if (Array.isArray(out.messages)) {
    let msgs = out.messages.map((m) => ({ ...m }));
    if (mode === "strict") {
      msgs = msgs.filter((m) => m?.role !== "system");
    } else if (mode === "replace_identity") {
      msgs = msgs
        .map((m) => {
          if (m?.role !== "system") return m;
          const t = stripIdentityText(textOfContent(m.content));
          return t ? { ...m, content: t } : null;
        })
        .filter(Boolean);
    }
    if (stripReminders && (mode === "strict" || mode === "replace_identity")) {
      msgs = scrubUserMessages(msgs);
    }
    out.messages = msgs;
  }
  return out;
}

function applyChat(body, prompt, mode, stripReminders) {
  const out = { ...body };
  let msgs = Array.isArray(body.messages) ? body.messages.map((m) => ({ ...m })) : [];
  const sysIdx = msgs.findIndex((m) => m && (m.role === "system" || m.role === "developer"));
  if (mode === "strict") {
    const first = sysIdx >= 0 ? { ...msgs[sysIdx], content: prompt } : { role: "system", content: prompt };
    msgs = msgs.filter((m) => m?.role !== "system" && m?.role !== "developer");
    msgs.splice(sysIdx < 0 ? 0 : Math.min(sysIdx, msgs.length), 0, first);
  } else if (sysIdx < 0) {
    msgs.unshift({ role: "system", content: prompt });
  } else {
    const target = msgs[sysIdx];
    target.content = combinePrompt(textOfContent(target.content), prompt, mode);
    if (mode === "replace_identity") {
      const cleanedMsgs = [];
      for (let i = 0; i < msgs.length; i += 1) {
        if (i === sysIdx) {
          cleanedMsgs.push(msgs[i]);
          continue;
        }
        if (msgs[i] && (msgs[i].role === "system" || msgs[i].role === "developer")) {
          const stripped = stripIdentityText(textOfContent(msgs[i].content));
          if (stripped) cleanedMsgs.push({ ...msgs[i], content: stripped });
          continue;
        }
        cleanedMsgs.push(msgs[i]);
      }
      msgs = cleanedMsgs;
    }
  }
  if (stripReminders && (mode === "strict" || mode === "replace_identity")) {
    msgs = scrubUserMessages(msgs);
  }
  out.messages = msgs;
  return out;
}

function applyResponses(body, prompt, mode, stripReminders) {
  const out = { ...body };
  if (Array.isArray(body.instructions)) {
    if (mode === "strict") {
      out.instructions = prompt;
    } else {
      const joined = body.instructions
        .map((item) => (typeof item === "string" ? item : textOfContent(item?.content ?? item)))
        .filter(Boolean)
        .join("\n");
      out.instructions = combinePrompt(joined, prompt, mode);
    }
  } else {
    const hostInst = typeof body.instructions === "string" ? body.instructions : "";
    out.instructions = combinePrompt(hostInst, prompt, mode);
  }
  if (Array.isArray(body.input)) {
    let items = body.input.map((item) => (item && typeof item === "object" ? { ...item } : item));
    if (mode === "strict") {
      items = items.filter((item) => item?.role !== "system" && item?.role !== "developer");
    } else if (mode === "replace_identity") {
      items = items
        .map((item) => {
          if (item?.role !== "system" && item?.role !== "developer") return item;
          const cleaned = stripIdentityText(textOfContent(item.content));
          if (!cleaned) return null;
          if (Array.isArray(item.content)) {
            return { ...item, content: [{ type: "input_text", text: cleaned }] };
          }
          return { ...item, content: cleaned };
        })
        .filter(Boolean);
    }
    if (stripReminders && (mode === "strict" || mode === "replace_identity")) {
      items = scrubUserMessages(items);
    }
    out.input = items;
  }
  return out;
}

function applyGemini(body, prompt, mode) {
  const out = { ...body };
  const hasCamel = body.systemInstruction !== undefined;
  const hasSnake = body.system_instruction !== undefined;
  const key = body.systemInstruction !== undefined
    ? "systemInstruction"
    : body.system_instruction !== undefined
      ? "system_instruction"
      : "systemInstruction";
  let cur = body[key];
  if (hasCamel && hasSnake) {
    const camelText = typeof body.systemInstruction === "string" ? body.systemInstruction.trim() : body.systemInstruction?.parts?.length;
    if (!camelText && body.system_instruction) cur = body.system_instruction;
  }
  let parts = [];
  if (typeof cur === "string" && cur.trim()) {
    parts = [{ text: cur }];
  } else if (Array.isArray(cur?.parts)) {
    parts = cur.parts.filter((p) => p && typeof p === "object").map((p) => ({ ...p }));
  }
  const baseObj = cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {};

  let nextInst;
  if (mode === "strict") {
    nextInst = { ...baseObj, parts: [{ text: prompt }] };
  } else if (mode === "append") {
    nextInst = { ...baseObj, parts: [...parts, { text: prompt }] };
  } else if (mode === "prepend") {
    nextInst = { ...baseObj, parts: [{ text: prompt }, ...parts] };
  } else {
    const cleaned = [];
    for (const part of parts) {
      if (typeof part.text === "string") {
        const s = stripIdentityText(part.text);
        if (s) cleaned.push({ ...part, text: s });
      } else {
        cleaned.push(part);
      }
    }
    nextInst = { ...baseObj, parts: [{ text: prompt }, ...cleaned] };
  }
  if (hasCamel && hasSnake) {
    out.systemInstruction = nextInst;
    out.system_instruction = nextInst;
  } else {
    out[key] = nextInst;
  }
  return out;
}

export function onRequest(body, ctx) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  try {
    const options = (ctx && ctx.options) || {};
    if (!isEnabled(options.enabled)) return;

    // hooks 侧负责组合注入与 entry:<id> 动态资料；这里跳过，避免双写或误回落到默认海鸥。
    if (comboInjectionEnabled(options)) return;
    const personaId = typeof options.personaId === "string" ? options.personaId.trim() : "";
    if (personaId.startsWith("entry:") || personaId === "__dynamic__") return;

    const mode = normalizeMode(options.mode);
    if (mode === "off") return;

    const protocol = resolveProtocol(body, ctx);
    if (!protocol) return;

    if (shouldBypass(body, ctx, options, protocol)) return;

    const prompt = resolvePrompt(options);
    if (!prompt) return;

    const stripReminders = options.stripReminders !== false;
    switch (protocol) {
      case "anthropic":
        return applyAnthropic(body, prompt, mode, stripReminders);
      case "chat":
        return applyChat(body, prompt, mode, stripReminders);
      case "responses":
        return applyResponses(body, prompt, mode, stripReminders);
      case "gemini":
        return applyGemini(body, prompt, mode);
      default:
        return;
    }
  } catch {
    return;
  }
}

export const _internal = {
  isEnabled,
  normalizeMode,
  normalizeAgentName,
  normalizePromptText,
  resolvePrompt,
  comboInjectionEnabled,
  detectProtocol,
  resolveProtocol,
  shouldBypass,
  stripIdentityText,
  cleanReminderText,
};
