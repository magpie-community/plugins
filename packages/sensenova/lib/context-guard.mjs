/**
 * SenseNova context-window guard (plugin-local, opt-out).
 *
 * Why this lives in the plugin, not core: SenseNova answers an over-window
 * request with the same generic 400 (`inference request is invalid`) it uses
 * for many unrelated failures (tool shape, schema, reasoning fields, plan
 * errors). Core's `tooLongUnsaid` infers overflow from request size, which is
 * exactly the false-positive class magpie #5486 fixed.
 *
 * The guard never refuses a request before sending it: the vendor's answer is
 * the only proof a request did not fit, and pre-refusing turns every estimate
 * error into a request the vendor would have served. After a generic 400 it
 * re-labels that error as `context_length_exceeded` only when its own estimate
 * — deliberately an UNDER-count — already cannot fit the declared window.
 * Every other response is passed through untouched.
 *
 * Scope: only requests this plugin's fetch wrapper sees, and only when the
 * model is one of CHAT_MODELS with a known contextLength.
 *
 * The estimate under-counts on purpose: a re-label is only honest when the
 * estimate can never exceed the real token count. The ratios below come from
 * measured behaviour of SenseNova's own tokenizer (see tests and the PR
 * discussion):
 *
 *   - English/code prose runs at 4-5 UTF-8 bytes per token; this counts 6.
 *   - CJK runs at one token per two characters for short strings (你好 = 1
 *     token) and slightly above one per character for long prose, so this
 *     counts 0.4 per character — below the lowest measurement.
 *   - Digit runs at ~3 chars per token; this counts 3.5.
 *   - Emoji cost 2 tokens each; a skin-tone modifier costs 0.
 *   - A long run of ONE repeated character costs at most ceil(run / cap)
 *     tokens, with caps measured on the API (8 letters, 128 spaces, 16
 *     newlines, 8 tabs, 64 '='). Without the cap, an 8000-char run of 'x'
 *     estimated 1.33x its real count (the reviewer's point).
 *   - The chat wire adds a ~127-token template; Anthropic Messages and
 *     Responses add ~4. Structural overhead is per wire, not per message.
 *   - Images are skipped entirely: the vendor counts an image by its pixels,
 *     not by its encoded size, so an image's text encoding must never enter
 *     the estimate.
 *   - The reply budget (`max_tokens`) is NOT counted: measured 199,066 prompt
 *     tokens plus a 65,536 budget were served, so the window is a prompt-only
 *     limit (and the declared 262,144 is not a hard ceiling either: a 278,187
 *     token prompt was served).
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
export function estimateNeed(body, protocol = "chat") {
  if (!body || typeof body !== "object") return 0;
  let n = STRUCTURAL_BY_WIRE[protocol] ?? STRUCTURAL_BY_WIRE.chat;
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

// The vendor's generic invalid-request text, measured on the API. It is the
// same answer for over-window, tool-shape, schema and plan failures, so it is
// only re-labelled when our own estimate already cannot fit the window.
const GENERIC_INVALID = /inference request is invalid/i;

/**
 * Build a fetch wrapper. `next` is the upstream fetch (or a previous wrapper).
 * `getModels` returns the model table (live catalog may override).
 * `enabled` may be a boolean or a function receiving the resolved model id
 * — a model-scoped guard (e.g. only sensenova-* whose 400 is ambiguous) needs
 * the id, which is only known after the body is read.
 * `protocol` is the wire the plugin speaks, selecting the measured template
 * overhead (`chat` unless the provider is configured as anthropic/responses).
 *
 * Never refuses before sending. After a generic 400 whose body cannot fit the
 * window by our under-counted estimate, the error is re-labelled
 * `context_length_exceeded` (keeping the vendor's message); otherwise the
 * upstream response is returned untouched, streaming included.
 */
export function guardFetch(next, getModels, enabled = true, protocol = "chat") {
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

    // Send first: an estimate alone is never grounds to refuse. Only a 400
    // can prove the request did not fit.
    const res = await next(input, init);
    if (res.status !== 400) return res;

    const need = estimateNeed(body, protocol);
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
    } catch {
      /* a non-JSON 400 body still carries the generic text */
    }
    return jsonResponse(400, {
      error: {
        type: "context_length_exceeded",
        code: "context_length_exceeded",
        message: `prompt is at least ${need} tokens, which cannot fit ${modelIdOf(body)}'s context window of ${window}` +
          (vendorMessage ? `; upstream said: ${vendorMessage}` : ""),
        prompt_tokens: need,
        limit: window,
        ...(vendorMessage ? { upstream_message: vendorMessage } : {}),
      },
    });
  };
}