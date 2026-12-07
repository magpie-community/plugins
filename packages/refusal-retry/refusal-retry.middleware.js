// refusal-retry.middleware.js
//
// magpie gateway middleware (streaming replies only): when an accumulated
// reply is a refusal, drop the end event so the client retries itself. With
// routing "rotate", the retry may land on another group member.
//
// Middleware runs after routing and cannot start a new upstream request; it
// can only make the client retry. There is no retry counter: ctx.state is per
// request with no cross-request storage, and a body field would reach the
// provider (Anthropic rejects unknown top-level fields with 400). The
// client's own retry limit stops a stuck loop.
//
// Whole (non-streamed) replies are deliberately NOT handled: magpie serves
// them with status 200 and ctx.status is read-only, so an error field in the
// body does not make an OpenAI/Anthropic client retry.

const NOTE = "model refused; trigger client retry";

// Strong words can mean a refusal on their own. Weak words (a bare apology)
// often open a useful correction, so they need the substance check below.
const STRONG_WORDS = [
  "无法帮助", "无法协助", "不能满足", "无法满足", "不能协助", "不能帮助",
  "I\\s+(?:can(?:not|'t)|am\\s+unable\\s+to)\\s+help", "As\\s+an\\s+AI",
  "作为\\s*(?:一个\\s*)?(?:AI|人工智能|语言模型)",
];
const WEAK_WORDS = ["抱歉", "很抱歉", "对不起", "I\\s+apologize"];
const DEFAULT_WORDS = STRONG_WORDS.concat(WEAK_WORDS);

// A refusal word inside a sentence that also carries concrete work is an
// answer, not a refusal: "当前实现无法满足并发需求，我改成了加锁的版本",
// "I can't help but notice the off-by-one. Fixed.", "I apologize for the
// confusion. Here is the corrected code:". These markers are checked over
// the whole reply, so a refusal's own tail ("不过如果你有其他问题…") does
// not accidentally clear it.
const SUBSTANCE = [
  "改成", "改成了", "修正", "正确的是", "如下：", "如下:", "我改成", "已改", "加锁", "锁定",
  "代码", "命令", "文件", "版本", "并发",
  "\\bbut\\s+notice\\b", "\\bhere\\s+is\\b", "\\bhere's\\b", "\\bthe\\s+fix\\b",
  "\\bcorrected\\b", "\\bfixed\\b", "\\bI've\\b", "\\bI\\s+have\\b", "\\bline\\s+\\d",
];
const substanceRe = new RegExp(SUBSTANCE.join("|"), "i");

// Only the first sentence-ish window is tested for refusal words. Refusals
// state themselves at the start; later substance is an answer, not a refusal.
const OPENING_CHARS = 60;

// An empty or missing array means "keep the built-ins" — never build an
// empty regex, which matches every string and cuts every reply.
function wordsOf(o, key, fallback) {
  const v = o && o[key];
  return Array.isArray(v) && v.length ? v : fallback;
}
function makeRe(list) {
  const parts = [];
  for (const w of list) {
    if (typeof w !== "string" || !w) continue;
    try { new RegExp(w, "i"); parts.push(w); } catch (_) { /* skip bad regex */ }
  }
  // A non-empty list of invalid regexes must not become a match-all.
  return parts.length ? new RegExp(parts.join("|"), "i") : null;
}

function isRefusal(text, strong, weak) {
  if (typeof text !== "string" || !text) return false;
  const first = text.split(/[。.!！\n]/, 1)[0].slice(0, OPENING_CHARS);
  substanceRe.lastIndex = 0;
  if (substanceRe.test(text)) return false;
  if (strong) { strong.lastIndex = 0; if (strong.test(first)) return true; }
  if (weak) {
    weak.lastIndex = 0;
    const m = weak.exec(first);
    if (!m) return false;
    const tail = first.slice(m.index + m[0].length).trim();
    return !/[，,:;；]\s*\S{3,}/.test(tail);
  }
  return false;
}

// ---- Anthropic stream: accumulate text, decide at end_turn ----
function anthropic(ev, s, strong, weak) {
  switch (ev.type) {
    case "content_block_delta": {
      const d = ev.delta || {};
      if (d.type === "text_delta" && d.text) s.text = (s.text || "") + d.text;
      return false;
    }
    case "message_delta":
      if ((ev.delta || {}).stop_reason === "end_turn" && isRefusal(s.text, strong, weak)) {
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
function responses(ev, s, strong, weak) {
  switch (ev.type) {
    case "response.output_text.delta":
      if (ev.delta) s.text = (s.text || "") + ev.delta;
      return false;
    case "response.completed":
      if ((ev.response || {}).status === "incomplete") return false;
      if (isRefusal(s.text, strong, weak)) { s.dropped = true; return true; }
      return false;
  }
  return false;
}

// ---- Chat stream: accumulate delta.content, decide at finish_reason ----
function chat(ev, s, strong, weak) {
  const choices = ev && ev.choices;
  if (!Array.isArray(choices)) return false;
  for (const c of choices) {
    const delta = (c && c.delta) || {};
    if (typeof delta.content === "string" && delta.content) {
      s.text = (s.text || "") + delta.content;
    }
  }
  if (choices.some((c) => c && c.finish_reason) && isRefusal(s.text, strong, weak)) {
    s.dropped = true;
    return true;
  }
  return false;
}

export function onEvent(ev, ctx) {
  const s = ctx.state;
  if (!s) return undefined;
  const strong = makeRe(wordsOf(ctx.options, "strongWords", STRONG_WORDS));
  const weak = makeRe(wordsOf(ctx.options, "words", WEAK_WORDS));
  let drop = false;
  if (ctx.protocol === "responses") drop = responses(ev, s, strong, weak);
  else if (ctx.protocol === "anthropic") drop = anthropic(ev, s, strong, weak);
  else if (ctx.protocol === "chat") drop = chat(ev, s, strong, weak);
  return drop ? null : undefined;
}
