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
 */

const DEFAULT_CHAR_DIVISOR = 3; // qoder windowFor(): conservative UTF-8 bytes / 3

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
    if (typeof b?.text === "function") return await b.text();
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

/** Rough token need: UTF-8 JSON bytes / 3 + reply budget (qoder pattern). */
export function estimateNeed(body) {
  let bytes = 0;
  try {
    bytes = new TextEncoder().encode(JSON.stringify({
      m: body?.messages ?? [],
      t: body?.tools ?? [],
    })).length;
  } catch {
    bytes = 0;
  }
  const reply = Math.max(0, Number(body?.max_tokens ?? body?.max_completion_tokens ?? 0) || 0);
  return Math.ceil(bytes / DEFAULT_CHAR_DIVISOR) + reply;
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
 * `enabled` may be a boolean or a function returning boolean.
 */
export function guardFetch(next, getModels, enabled = true) {
  return async function senseNovaGuardFetch(input, init = {}) {
    const on = typeof enabled === "function" ? enabled() : enabled;
    if (!on) return next(input, init);

    const text = await readBodyText(input, init);
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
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
