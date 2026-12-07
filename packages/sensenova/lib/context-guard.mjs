/**
 * SenseNova context-window guard (plugin-local, opt-out).
 *
 * Why this lives in the plugin, not core: SenseNova answers an over-window
 * request with the same generic 400 (`inference request is invalid`) it uses
 * for many unrelated failures (tool shape, schema, reasoning fields, plan
 * errors). Core's `tooLongUnsaid` infers overflow from request size, which is
 * exactly the false-positive class magpie #5486 fixed. Here we only reject
 * **before** the request, using a body we can measure and a window the plugin
 * itself declares — no inference about an upstream error we cannot prove.
 *
 * Scope: only requests this plugin's fetch wrapper sees, and only when the
 * model is one of CHAT_MODELS with a known contextLength. Everything else is
 * passed through untouched; an upstream generic 400 is never rewritten.
 *
 * The estimate deliberately UNDER-COUNTS. A refusal is only safe when the
 * estimate can never exceed the real token count: a request the vendor would
 * have served must never be refused locally. The ratios below come from
 * measured behaviour of SenseNova's own tokenizer (see tests and the PR
 * discussion): English/code prose runs at 4-5 UTF-8 bytes per token (this
 * counts 6, i.e. under), CJK runs at one token per two characters for short strings (你好 = 1 token)
 * and slightly above one per character for long prose, so this counts 0.4 per character — below the lowest measurement, digit runs at ~3 chars per token (this
 * counts 3.5), and non-ASCII emoji cost 2. Images are skipped entirely: the
 * vendor counts an image by its pixels, not by its encoded size, so an image's
 * text encoding must never enter the estimate. The reply budget
 * (`max_tokens`) is NOT counted: whether SenseNova rejects prompt +
 * max_tokens > window or caps the reply is unproven, and counting it would
 * only add false refusals. The guard refuses only when the prompt alone
 * cannot fit — the narrow reading #5486 wants.
 */

// Under-count ratios (see header). Round down everywhere.
const ASCII_BYTES_PER_TOKEN = 6; // measured 4-5; 6 under-counts
const CJK_CHARS_PER_TOKEN = 0.4; // measured: 你好 = 1 token per 2 chars (0.5/char); long prose ~0.62-0.9/char; below the lowest measurement (review 04:54)
const DIGIT_CHARS_PER_TOKEN = 3.5; // measured ~3; 3.5 under-counts
const EMOJI_TOKENS_PER_CHAR = 2; // measured 2 on the API
const STRUCTURAL_TOKENS = 100; // measured template overhead 104-119; under-count

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Read a request body as text without consuming a live upstream Request twice. */
export async function readBodyText(input, init) {
  if (init?.body !== undefined && init.body !== null) {
    const b = init.body;
    if (typeof b === "string") return b;
    if (b instanceof ArrayBuffer) return new TextDecoder().decode(b);
    if (ArrayBuffer.isView(b)) return new TextDecoder().decode(b);
    if (typeof b?.text === "function") {
      const text = await b.text();
      // Blob/URLSearchParams/FormData are re-readable, but a ReadableStream
      // (and any one-shot body with .text()) is consumed by the read above.
      // The guard reads the body to decide scope *before* it knows whether
      // the model is covered; when it is not, the upstream must still get
      // the original bytes. Put the text back as a plain string body —
      // fetch accepts it, and it is re-readable by any later reader.
      if (b instanceof ReadableStream || b.getReader) {
        init.body = text;
      }
      return text;
    }
  }
  if (input instanceof Request) {
    // clone first: wrapFetch may hand us the original Request again later
    try {
      return await input.clone().text();
    } catch {
      return "";
    }
  }
  return "";
}

/** Model id from an OpenAI-compatible chat body. */
export function modelIdOf(body) {
  if (!body || typeof body !== "object") return "";
  return typeof body.model === "string" ? body.model : "";
}

/**
 * Under-counting token estimate for a text run.
 * Counts UTF-16 code units byUnicode category — fast, allocation-free.
 */
export function estimateTokens(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  let n = 0;
  let digits = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch >= 0xD800 && ch <= 0xDBFF) {
      // astral plane (surrogate pair): emoji / rare pictographs
      const cp = text.codePointAt(i);
      if (cp >= 0x1F3FB && cp <= 0x1F3FF) {
        // skin-tone modifier: a combining mark applied to the emoji before
        // it, not a pictograph of its own. Measured: 👍🏽 costs the same as 👍
        // (2 tokens for the pair), so the modifier adds nothing.
        i++; // skip low surrogate
        continue;
      }
      n += EMOJI_TOKENS_PER_CHAR;
      i++; // skip low surrogate
      continue;
    }
    if (ch >= 0x4E00 && ch <= 0x9FFF || ch >= 0x3400 && ch <= 0x4DBF ||
        ch >= 0xF900 && ch <= 0xFaff || ch >= 0x3040 && ch <= 0x30FF) {
      n += CJK_CHARS_PER_TOKEN; // CJK + kana + compat ideographs
      continue;
    }
    if (ch >= 0x20 && ch <= 0x7E) {
      if (ch >= 0x30 && ch <= 0x39) {
        digits++; // digit runs counted separately below
        continue;
      }
      n += 1 / ASCII_BYTES_PER_TOKEN;
      continue;
    }
    // non-ASCII, non-CJK (accented latin, arrows, box drawing...):
    // measured ~3.5 bytes/token for western content; count 0.25
    n += ch >= 0x80 && ch <= 0xFF ? 1 / 4 : 1 / 3;
  }
  if (digits > 0) n += digits / DIGIT_CHARS_PER_TOKEN;
  return n;
}

/**
 * Text of one content part, whichever wire the request uses.
 *
 * The plugin speaks three wires (chat / Anthropic Messages / Responses), and
 * their bodies differ: chat has content strings and image_url parts, Anthropic
 * has text/image/tool_use/tool_result blocks, Responses has input_text and
 * function_call items. Text the model must encode is counted; media is not
 * (the vendor counts images by pixels, not by encoded bytes).
 */
function partText(part) {
  if (typeof part === "string") return part;
  if (!part || typeof part !== "object") return "";
  if ((part.type === "text" || part.type === "input_text" || part.type === "output_text") &&
      typeof part.text === "string") {
    return part.text;
  }
  // Anthropic tool_use / Responses function_call: the name and the JSON
  // arguments are prompt the model reads
  if (part.type === "tool_use") {
    return (typeof part.name === "string" ? part.name : "") + " " +
      (part.input === undefined ? "" : JSON.stringify(part.input));
  }
  if (part.type === "function_call") {
    return (typeof part.name === "string" ? part.name : "") + " " +
      (typeof part.arguments === "string" ? part.arguments : "");
  }
  // Anthropic tool_result: its content is text or text blocks
  if (part.type === "tool_result") return contentText(part.content);
  if (part.type === "function_call_output") {
    return typeof part.output === "string" ? part.output : "";
  }
  // input_image / image / input_audio / video / file and data: URLs: skipped
  return "";
}

/** Text of a content value: a string, or an array of parts. */
function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out = [];
  for (const part of content) {
    const t = partText(part);
    if (t) out.push(t);
  }
  return out.join("\n");
}

/** Text of one message's content, for any of the three wires. */
function messageText(msg) {
  if (!msg || typeof msg !== "object") return "";
  return contentText(msg.content);
}

/**
 * Rough token need of a chat body's PROMPT (under-counted, see header).
 * Does not count the reply budget: whether the window includes it is unproven,
 * and refusing on it would only create false refusals.
 *
 * Covers all three wires the plugin can speak:
 *   chat       — messages[] with content strings/parts, tool_calls, tools
 *   anthropic  — messages[] with blocks, TOP-LEVEL system, tools
 *   responses  — instructions, input (string or items), tools
 */
export function estimateNeed(body) {
  if (!body || typeof body !== "object") return 0;
  let n = STRUCTURAL_TOKENS;
  for (const m of body?.messages ?? []) {
    n += estimateTokens(messageText(m));
    // assistant tool calls: the arguments are JSON the model must reason over
    for (const call of m?.tool_calls ?? []) {
      n += estimateTokens(typeof call?.function?.arguments === "string"
        ? call.function.arguments : "");
    }
  }
  // Anthropic Messages: the system prompt is a top-level field, not a message
  n += estimateTokens(contentText(body?.system));
  // Responses: instructions, and input as a string or a list of items
  if (typeof body?.instructions === "string") n += estimateTokens(body.instructions);
  const input = body?.input;
  if (typeof input === "string") {
    n += estimateTokens(input);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") {
        n += estimateTokens(item);
        continue;
      }
      if (!item || typeof item !== "object") continue;
      n += estimateTokens(contentText(item.content));
      n += estimateTokens(partText(item));
    }
  }
  // tool definitions are part of the prompt the vendor must encode.
  // An empty/absent tools list contributes nothing: JSON.stringify([]) is
  // "[]", two characters that would round up to a whole token of noise.
  const tools = body?.tools;
  if (typeof tools === "string") {
    if (tools.length > 0) n += estimateTokens(tools);
  } else if (Array.isArray(tools) && tools.length > 0) {
    n += estimateTokens(JSON.stringify(tools));
  }
  return Math.ceil(n);
}

/** Window lookup by model id. Accepts a CHAT_MODELS-like array or a Map/object. */
export function windowForModel(models, id) {
  if (!id) return 0;
  const clean = String(id).split("/").pop() || id;
  if (Array.isArray(models)) {
    const m = models.find((x) => x && (x.id === id || x.id === clean));
    return Number(m?.contextLength ?? 0) || 0;
  }
  if (models instanceof Map) return Number(models.get(id) ?? models.get(clean) ?? 0) || 0;
  if (models && typeof models === "object") return Number(models[id] ?? models[clean] ?? 0) || 0;
  return 0;
}

/**
 * Build a fetch wrapper. `next` is the upstream fetch (or a previous wrapper).
 * `getModels` returns the plugin's CHAT_MODELS (live catalog may override).
 * `enabled` may be a boolean or a function receiving the resolved model id
 * — a model-scoped guard (e.g. only sensenova-* whose 400 is ambiguous) needs
 * the id, which is only known after the body is read.
 */
export function guardFetch(next, getModels, enabled = true) {
  return async function senseNovaGuardFetch(input, init = {}) {
    const text = await readBodyText(input, init);
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    const on = typeof enabled === "function" ? enabled(modelIdOf(body)) : enabled;
    if (!on) return next(input, init);

    const window = body ? windowForModel(getModels?.(), modelIdOf(body)) : 0;
    if (!body || window <= 0) return next(input, init);

    const need = estimateNeed(body);
    if (need >= window) {
      // Do not send: we can prove from our side that the request cannot fit.
      return jsonResponse(400, {
        error: {
          type: "context_length_exceeded",
          code: "context_length_exceeded",
          message: `prompt is too long: about ${need} tokens, more than ${modelIdOf(body)}'s context window of ${window}`,
          prompt_tokens: need,
          limit: window,
        },
      });
    }
    return next(input, init);
  };
}