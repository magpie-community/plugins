/**
 * SenseNova context-window guard (plugin-local). It never touches a request
 * before it is sent: every response that is not a 400, and every 400 that is
 * not the vendor's generic text, is returned untouched (HTTP 200 included).
 *
 * One classification runs after the vendor's generic 400, with one of two
 * estimates chosen by the setting:
 *
 * - Low (default): the deliberately low, under-count estimate. Character
 *   ratios are not a mathematical lower bound for arbitrary input, so a
 *   false positive remains possible; it re-labels only a 400 whose prompt
 *   already reaches the window by that estimate.
 *
 * The #7668 reasoning rewrite is a separate pre-send wrapper
 * (`reasoningAliasFetch`), with its own switch (default on). It is independent
 * of this guard: turning the guard off does not turn the rewrite off.
 *
 * Ratios are from API measurements (tests and PR discussion):
 * English/code 4-5 bytes/token (count 6), CJK 1 token per 2 chars for short
 * strings (count 0.4/char), digits ~3 chars/token, emoji 2, skin-tone 0,
 * per-character run caps measured on the API, images skipped, reply budget
 * not counted. The declared window is the threshold; direct probes show
 * ~280K is refused on this channel.
 */
// Under-count ratios (see header). Round down everywhere.
const ASCII_BYTES_PER_TOKEN = 6; // measured 4-5; 6 under-counts
const CJK_CHARS_PER_TOKEN = 0.4; // measured: 你好 = 1 token per 2 chars (0.5/char); long prose ~0.62-0.9/char; below the lowest measurement
const DIGIT_CHARS_PER_TOKEN = 3.5; // measured ~3; 3.5 under-counts
const EMOJI_TOKENS_PER_CHAR = 2; // measured 2 on the API

// Per-character run caps, measured by sending long single-character fills:
// a run of N identical characters costs ceil(N / cap) tokens. For short runs
// the per-character ratio is smaller and wins the `min`; the cap only lowers
// long runs.
const RUN_CAP_LETTER = 8; // measured: 'x' x1.8M = 225,000 tokens
const RUN_CAP_SPACE = 128; // measured: 21x over-count before the cap
const RUN_CAP_NEWLINE = 16; // measured: 5.3x over-count before the cap
const RUN_CAP_TAB = 8;
const RUN_CAP_PUNCT = 64; // measured on '='; conservative for other ASCII punctuation

// Template overhead per wire, measured as prompt_tokens minus the tokenized
// content: chat 127, Anthropic Messages 4, Responses 4. Chat uses 100 to stay
// below the measured value (the template varies with message/tool shape).
export const STRUCTURAL_BY_WIRE = { chat: 100, anthropic: 4, responses: 4 };

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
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

/** `run` characters of one class: per-character ratio, but run-capped.
 * The cap is `ceil(run / cap)`: short runs (a word, a couple of spaces) stay
 * on the per-character ratio; only long fills reach the measured cap. */
function cappedRun(run, tokensPerChar, cap) {
  return Math.min(run * tokensPerChar, Math.ceil(run / cap));
}

function isCjk(ch) {
  return (ch >= 0x4e00 && ch <= 0x9fff) || (ch >= 0x3400 && ch <= 0x4dbf) ||
    (ch >= 0xf900 && ch <= 0xfaff) || (ch >= 0x3040 && ch <= 0x30ff);
}

/**
 * Under-counting token estimate for a text run.
 * Counts UTF-16 code units by Unicode category — fast, allocation-free.
 */
export function estimateTokens(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  let n = 0;
  let digits = 0;
  for (let i = 0; i < text.length;) {
    const ch = text.charCodeAt(i);
    if (ch >= 0xd800 && ch <= 0xdbff) {
      // astral plane (surrogate pair): emoji / rare pictographs
      const cp = text.codePointAt(i);
      if (cp >= 0x1f3fb && cp <= 0x1f3ff) {
        // skin-tone modifier: a combining mark applied to the emoji before
        // it, not a pictograph of its own. Measured: 👍🏽 costs the same as 👍
        // (2 tokens for the pair), so the modifier adds nothing.
        i += 2; // skip low surrogate
        continue;
      }
      n += EMOJI_TOKENS_PER_CHAR;
      i += 2; // skip low surrogate
      continue;
    }
    // length of the run of this identical code unit
    let j = i + 1;
    while (j < text.length && text.charCodeAt(j) === ch) j++;
    const run = j - i;
    if (ch >= 0x30 && ch <= 0x39) {
      digits += run; // digit runs counted separately below
    } else if (ch === 0x20) {
      n += cappedRun(run, 1 / ASCII_BYTES_PER_TOKEN, RUN_CAP_SPACE);
    } else if (ch === 0x0a || ch === 0x0d) {
      n += cappedRun(run, 1 / 3, RUN_CAP_NEWLINE);
    } else if (ch === 0x09) {
      n += cappedRun(run, 1 / 3, RUN_CAP_TAB);
    } else if (ch >= 0x20 && ch <= 0x7e) {
      const letter = (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a);
      n += cappedRun(run, 1 / ASCII_BYTES_PER_TOKEN, letter ? RUN_CAP_LETTER : RUN_CAP_PUNCT);
    } else if (isCjk(ch)) {
      n += run * CJK_CHARS_PER_TOKEN; // CJK + kana + compat ideographs
    } else {
      // non-ASCII, non-CJK (accented latin, arrows, box drawing...):
      // measured ~3.5 bytes/token for western content; count 0.25
      n += run * (ch >= 0x80 && ch <= 0xff ? 1 / 4 : 1 / 3);
    }
    i = j;
  }
  if (digits > 0) n += digits / DIGIT_CHARS_PER_TOKEN;
  return n;
}

/**
 * Generous estimator: a recall-oriented heuristic, not a tokenizer or a
 * mathematical upper bound. Instead of one flat multiplier it uses the
 * Shannon entropy of the character distribution as a proxy for tokenization
 * efficiency: high-entropy alphanumeric/base64 text needs a larger margin,
 * while low-entropy runs stay covered by the run-capped under-count. Bands
 * were calibrated on 33 API-measured families (21 training + 12 held-out);
 * on that measured corpus no family fell below the API count and the largest
 * over-count was ~3.1x.
 */
export function estimateTokensHigh(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  const counts = new Map();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    entropy -= p * Math.log2(p);
  }
  const margin = entropy < 1 ? 1.8
    : entropy < 3 ? 2.2
    : entropy < 4 ? 4.1
    : entropy < 5 ? 3.4
    : entropy < 6 ? 4.4
    : 5.2;
  return Math.ceil(estimateTokens(text) * margin + text.length * 0.01);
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
 * Rough token need of a body's PROMPT (under-counted, see header).
 * Does not count the reply budget: measured 199,066 prompt + 65,536 budget
 * were served, so the window is a prompt-only limit.
 *
 * Covers all three wires the plugin can speak (`protocol` selects the
 * measured template overhead):
 *   chat       — messages[] with content strings/parts, tool_calls, tools
 *   anthropic  — messages[] with blocks, TOP-LEVEL system, tools
 *   responses  — instructions, input (string or items), tools
 */
export function estimateNeed(body, protocol = "chat", { high = false } = {}) {
  if (!body || typeof body !== "object") return 0;
  const tokens = high ? estimateTokensHigh : estimateTokens;
  let n = STRUCTURAL_BY_WIRE[protocol] ?? STRUCTURAL_BY_WIRE.chat;
  for (const m of body?.messages ?? []) {
    n += tokens(messageText(m));
    // assistant tool calls: the arguments are JSON the model must reason over
    for (const call of m?.tool_calls ?? []) {
      n += tokens(typeof call?.function?.arguments === "string"
        ? call.function.arguments : "");
    }
  }
  // Anthropic Messages: the system prompt is a top-level field, not a message
  n += tokens(contentText(body?.system));
  // Responses: instructions, and input as a string or a list of items
  if (typeof body?.instructions === "string") n += tokens(body.instructions);
  const input = body?.input;
  if (typeof input === "string") {
    n += tokens(input);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") {
        n += tokens(item);
        continue;
      }
      if (!item || typeof item !== "object") continue;
      n += tokens(contentText(item.content));
      n += tokens(partText(item));
    }
  }
  // tool definitions are part of the prompt the vendor must encode.
  // An empty/absent tools list contributes nothing: JSON.stringify([]) is
  // "[]", two characters that would round up to a whole token of noise.
  const tools = body?.tools;
  if (typeof tools === "string") {
    if (tools.length > 0) n += tokens(tools);
  } else if (Array.isArray(tools) && tools.length > 0) {
    n += tokens(JSON.stringify(tools));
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

// The vendor's generic invalid-request text, measured on the API. It is the
// same answer for over-window, tool-shape, schema and plan failures, so it is
// only re-labelled when our own estimate already cannot fit the window.
const GENERIC_INVALID = /inference request is invalid/i;

/**
 * magpie#7668: streamed and non-streamed SenseNova 6.8 Flash chat rejects a
 * replayed `reasoning` alias. Direct probes saw 400 for equal strings,
 * different strings, object/number values, on user/tool messages and without
 * streaming — but that is what the probes saw, not what this code does. Only
 * an assistant turn that carries both `reasoning` and `reasoning_content` is
 * rewritten (see `dropReasoningAliases`); a lone `reasoning` is real reasoning
 * text and is left intact, and user/tool turns are never touched. Magpie core
 * keeps `reasoning_content` and drops only `reasoning`; this follows the same
 * rule so the reasoning text is not lost. `reasoning_details` is left
 * untouched. The id set is exact: a parts test also matches ids like
 * `sensenova-6.5-flash-128k` that were never measured.
 */
const FLASH68_IDS = new Set(["sensenova-6.8-flash-lite", "sensenova-6.8-flash"]);

export function isFlash68(modelId) {
  return FLASH68_IDS.has(String(modelId ?? "").split("/").pop()?.toLowerCase() ?? "");
}

function isChatCompletions(input) {
  try {
    const raw = input instanceof Request ? input.url : String(input);
    return new URL(raw, "http://localhost").pathname.endsWith("/chat/completions");
  } catch {
    return false;
  }
}

function dropReasoningAliases(body) {
  if (!Array.isArray(body.messages)) return false;
  let changed = false;
  for (const message of body.messages) {
    if (!message || typeof message !== "object" || message.role !== "assistant") continue;
    // magpie#7668: a replayed `reasoning` alias is only a problem when
    // `reasoning_content` is also present. A lone `reasoning` is real
    // reasoning text (clients such as pi send thinking that way), so leave it
    // intact. Keep `reasoning_content` in the both-present case.
    if (!Object.hasOwn(message, "reasoning") || !Object.hasOwn(message, "reasoning_content")) continue;
    delete message.reasoning;
    changed = true;
  }
  return changed;
}

/**
 * Standalone pre-send normalization for magpie#7668. It is independent of the
 * context guard: turning the guard off must not turn off this fix, and a
 * request whose body is not covered here goes out unchanged. Only supported
 * SenseNova 6.8 Flash chat-completions requests are rewritten: an assistant
 * turn carrying both `reasoning` and `reasoning_content` loses only
 * `reasoning`, and `reasoning_content` is kept. A lone `reasoning`, user/tool
 * messages and every other model or path pass through untouched.
 */
export function reasoningAliasFetch(next) {
  return async function normalizeReasoning(input, init = {}) {
    const text = await readBodyText(input, init);
    // Cheap common-path guard: without a reasoning JSON key there is nothing
    // to repair, so do not parse the body (and do not read it again).
    if (!text || !text.includes('"reasoning"')) return next(input, init);
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    if (!body || !isFlash68(modelIdOf(body)) || !isChatCompletions(input) || !dropReasoningAliases(body)) {
      return next(input, init);
    }
    // Fetch semantics: an explicit init.headers overrides the Request's
    // headers; an absent OR explicitly-undefined member leaves them in effect.
    const source = init.headers !== undefined
      ? init.headers
      : (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(source);
    headers.delete("content-length");
    return next(input, { ...init, headers, body: JSON.stringify(body) });
  };
}

/**
 * Build a fetch wrapper. `next` is the upstream fetch (or a previous wrapper).
 * `getModels` returns the model table (live catalog may override).
 * `enabled` may be a boolean or a function receiving the resolved model id
 * — a model-scoped guard needs the id, which is only known after the body
 * is read. `protocol` selects the measured template overhead.
 *
 * One classification, after the vendor's generic 400, with one of two
 * estimates:
 *
 * - Generous (`generousEstimate` true, opt-in): the deliberately generous,
 *   recall-oriented estimate. It is an empirical heuristic, not a tokenizer
 *   or a mathematical upper bound; a false positive may cause an extra
 *   compaction/retry upstream, but never blocks a request already served.
 * - Low (default): the deliberately low, under-count estimate. It is not a
 *   mathematical lower bound either, so a false positive remains possible;
 *   it re-labels only a 400 whose prompt already reaches the window by that
 *   estimate, which is the reviewer's requested default.
 *
 * Nothing is judged before sending: a request the vendor serves is never
 * blocked locally. The #7668 reasoning rewrite is a separate wrapper
 * (`reasoningAliasFetch`), independent of this guard.
 */
export function guardFetch(next, getModels, enabled = true, protocol = "chat", { generousEstimate = false } = {}) {
  return async function senseNovaGuardFetch(input, init = {}) {
    // Off for every caller: do not even read the body.
    if (enabled === false) return next(input, init);

    const text = await readBodyText(input, init);
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    const on = typeof enabled === "function" ? enabled(modelIdOf(body)) : Boolean(enabled);
    if (!on || !body) return next(input, init);

    const window = windowForModel(getModels?.(), modelIdOf(body));
    if (window <= 0) return next(input, init);

    // Send first. Nothing is judged before the request goes out, so a request
    // the vendor serves is never blocked locally.
    const res = await next(input, init);
    if (res.status !== 400) return res;

    // Only the vendor's generic 400 is classified, with the estimate the
    // setting chose: the low under-count by default, or the generous one when
    // explicitly opted into.
    const need = estimateNeed(body, protocol, { high: generousEstimate });
    if (need < window) return res;

    let errText = "";
    try {
      errText = await res.clone().text();
    } catch {
      return res;
    }
    if (!GENERIC_INVALID.test(errText)) return res;

    let vendorMessage = "";
    try {
      const parsed = JSON.parse(errText);
      const msg = parsed?.error?.message ?? parsed?.message;
      if (typeof msg === "string") vendorMessage = msg;
      else vendorMessage = errText; // JSON without a message: keep the raw body
    } catch {
      vendorMessage = errText; // non-JSON generic 400: preserve the vendor text
    }
    return jsonResponse(400, {
      error: {
        type: "context_length_exceeded",
        code: "context_length_exceeded",
        message: `${generousEstimate ? "generous" : "low"} estimate ${need} tokens reaches ${modelIdOf(body)}'s declared context window of ${window}` +
          (vendorMessage ? `; upstream said: ${vendorMessage}` : "") + " (post-error check)",
        prompt_tokens: need,
        limit: window,
        ...(vendorMessage ? { upstream_message: vendorMessage } : {}),
      },
    });
  };
}