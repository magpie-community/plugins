// refusal-retry.middleware.js
//
// magpie gateway middleware: when a reply OPENS with a refusal, drop the
// end-of-reply event so the client sees the stream break early and retries
// itself. With routing "rotate", the retry lands on another group member.
//
// Like @magpie-community/middleware-empty-reply, middleware runs after
// routing and cannot start a new upstream request itself: it can only make
// the client retry. There is no retry counter here: magpie's ctx.state is
// per request with no cross-request storage, and a field added to the body
// would reach the provider (Anthropic rejects unknown top-level fields with
// 400). The client's own retry limit stops a stuck loop; the README records
// the observed limits in Claude Code and codex-cli.
//
// Detection uses only a short opening window of the accumulated reply, never
// individual deltas: a refusal split across tokens ("I", " apologize") is
// caught, while a useful answer that merely says "I apologize for the
// confusion, here is the fix" is not treated as a refusal.

const NOTE = "model refused; trigger client retry";
// Strong words are a refusal on their own. Weak words (a bare apology) may
// also open a useful answer, so those check for substance in the same clause.
const STRONG_WORDS = [
  "无法帮助", "无法协助", "不能满足", "无法满足", "不能协助", "不能帮助",
  "I\\s+(?:can(?:not|'t)|am\\s+unable\\s+to)\\s+help", "As\\s+an\\s+AI",
  "作为\\s*(?:一个\\s*)?(?:AI|人工智能|语言模型)",
];
const WEAK_WORDS = ["抱歉", "很抱歉", "对不起", "I\\s+apologize"];
const DEFAULT_WORDS = STRONG_WORDS.concat(WEAK_WORDS);
// Only the first sentence-ish window is examined. Real refusals state
// themselves at the start; later substance is an answer, not a refusal.
const OPENING_CHARS = 60;

function opt(o, k, d) {
  return o && o[k] !== undefined && o[k] !== null ? o[k] : d;
}

function makeRe(list) {
  const parts = [];
  for (const w of list) {
    if (typeof w !== "string" || !w) continue;
    try { new RegExp(w, "i"); parts.push(w); } catch (_) { /* skip bad regex */ }
  }
  return new RegExp(parts.join("|"), "i");
}
function refusalRe(o) {
  const words = opt(o, "words", DEFAULT_WORDS);
  const list = Array.isArray(words) ? words : DEFAULT_WORDS;
  return makeRe(list);
}

// Decide once, on the FIRST SENTENCE of the accumulated text. Refusals
// state themselves in the first sentence ("抱歉，我无法满足这个请求。"),
// while a useful answer that merely apologizes ("I apologize for the
// confusion; here is the fix") puts its substance in that same sentence —
// so the tail after the matched word is checked for substance.
function isRefusal(text, re, o) {
  if (typeof text !== "string" || !text) return false;
  const first = text.split(/[。.!！\n]/, 1)[0].slice(0, OPENING_CHARS);
  // Strong refusal words decide immediately. A bare apology is ambiguous:
  // "抱歉，我无法满足" is a refusal, but "抱歉，上段代码有误，修正如下"
  // is an answer — so only a weak word needs the substance check.
  const strong = makeRe(opt(o, "strongWords", STRONG_WORDS));
  strong.lastIndex = 0;
  if (strong.test(first)) return true;
  re.lastIndex = 0;
  const m = re.exec(first);
  if (!m) return false;
  const tail = first.slice(m.index + m[0].length).trim();
  // A weak word followed by an explanation ("for the confusion; here is...")
  // or a concrete fix is an answer. A bare "抱歉/对不起" with no such tail
  // is treated as a refusal.
  return !/[，,:;；]\s*\S{3,}/.test(tail);
}

// ---- Anthropic stream: accumulate text, decide at end_turn ----
function anthropic(ev, s, re, o) {
  switch (ev.type) {
    case "content_block_delta": {
      const d = ev.delta || {};
      if (d.type === "text_delta" && d.text) s.text = (s.text || "") + d.text;
      return false;
    }
    case "message_delta":
      if ((ev.delta || {}).stop_reason === "end_turn" && isRefusal(s.text, re, o)) {
        s.dropped = true;
        return true;
      }
      return false;
    case "message_stop":
      return !!s.dropped;
  }
  return false;
}

// ---- Responses stream: accumulate output_text, decide at completed ----
function responses(ev, s, re, o) {
  switch (ev.type) {
    case "response.output_text.delta":
      if (ev.delta) s.text = (s.text || "") + ev.delta;
      return false;
    case "response.completed":
      if ((ev.response || {}).status === "incomplete") return false;
      if (isRefusal(s.text, re, o)) { s.dropped = true; return true; }
      return false;
  }
  return false;
}

// ---- Chat stream: accumulate delta.content, decide at finish_reason ----
function chat(ev, s, re, o) {
  const choices = ev && ev.choices;
  if (!Array.isArray(choices)) return false;
  for (const c of choices) {
    const delta = (c && c.delta) || {};
    if (typeof delta.content === "string" && delta.content) {
      s.text = (s.text || "") + delta.content;
    }
  }
  if (choices.some((c) => c && c.finish_reason) && isRefusal(s.text, re, o)) {
    s.dropped = true;
    return true;
  }
  return false;
}

export function onEvent(ev, ctx) {
  const s = ctx.state;
  if (!s) return undefined;
  const re = refusalRe(ctx.options);
  let drop = false;
  if (ctx.protocol === "responses") drop = responses(ev, s, re, ctx.options);
  else if (ctx.protocol === "anthropic") drop = anthropic(ev, s, re, ctx.options);
  else if (ctx.protocol === "chat") drop = chat(ev, s, re, ctx.options);
  return drop ? null : undefined;
}

// Whole (non-streamed) replies: decide on the opening only.
export function onResponse(body, ctx) {
  if (!body) return undefined;
  const re = refusalRe(ctx.options);
  if (ctx.protocol === "anthropic" && body.type === "message" && body.stop_reason === "end_turn") {
    const text = (body.content || []).filter((p) => p && p.type === "text").map((p) => p.text || "").join("");
    if (isRefusal(text, re, ctx.options)) return { type: "error", error: { type: "api_error", message: NOTE } };
  }
  if (ctx.protocol === "responses" && body.status === "completed") {
    const text = ((body.output || []).flatMap((o) => (o.content || []).map((p) => p.text || ""))).join("");
    if (isRefusal(text, re, ctx.options)) return { ...body, status: "failed", error: { code: "refusal_retry", message: NOTE } };
  }
  if (ctx.protocol === "chat" && Array.isArray(body.choices)) {
    const text = body.choices.map((c) => (c && c.message && c.message.content) || "").join("");
    if (isRefusal(text, re, ctx.options)) return { ...body, error: { message: NOTE } };
  }
  return undefined;
}
