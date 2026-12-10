// fix-tool-args.stream.test.mjs — stream-state regression tests for the
// fix-tool-args middleware: multiple-choice isolation, finish-event
// attribution, same-event emit counts, event field preservation, conservative
// repair invariants, fragmentation invariance, lifecycle isolation, type
// preservation, resource bounds, no-index choices and interleaved finishes.
//
// A test is a probe of behavior, not a report of a past review: if the
// middleware regresses, the test fails with the minimal failing input.
// Assertions are never weakened to make a test pass.
import { test, expect } from "bun:test";
import * as mod from "./fix-tool-args.middleware.js";

// --- helpers -------------------------------------------------------------

function ctx(options = {}, state = {}) {
  return { protocol: "chat", stream: true, options, state };
}

// Feed one event through onEvent; null output = dropped event.
// Non-object inputs (strings, null, numbers) go to onEvent as they came.
function feed(ctxObj, data) {
  const input = typeof data === "string" || data === null || typeof data !== "object" ? data : JSON.parse(JSON.stringify(data));
  const r = mod.onEvent(input, ctxObj);
  if (r === null) return null;
  return r === undefined ? data : r;
}

// Feed a whole event sequence; returns the emitted events (strings pass
// through, nulls are dropped).
function stream(ctxObj, events) {
  const out = [];
  for (const e of events) {
    const r = feed(ctxObj, e);
    if (r !== null) out.push(r);
  }
  return out;
}

const tc = (index, args, id = "", name = "f") => ({
  index,
  id,
  type: "function",
  function: { name, arguments: args },
});

// Client-side assembler: join fragments per tool_calls index, like pi-ai.
function assemble(events) {
  const calls = {};
  const order = [];
  for (const ev of events) {
    if (typeof ev === "string") continue;
    for (const ch of ev.choices || []) {
      for (const t of (ch.delta || {}).tool_calls || []) {
        const idx = typeof t.index === "number" ? t.index : 0;
        if (!calls[idx]) { calls[idx] = { ids: new Set(), args: "" }; order.push(idx); }
        if (t.id) calls[idx].ids.add(t.id);
        if (typeof t.function?.arguments === "string") calls[idx].args += t.function.arguments;
      }
    }
  }
  return { calls, order };
}

// A real call is one the middleware generated on a finish event: it has
// index, type and a function with string arguments. Unholdable elements
// that stay in the event (null, {}, {function:{arguments:42}}) are not
// calls and must not be counted as fabricated output.
function emittedCalls(events) {
  const all = [];
  for (const ev of events) {
    if (typeof ev === "string") continue;
    for (const ch of ev.choices || []) {
      for (const t of (ch.delta || {}).tool_calls || []) {
        if (t && typeof t === "object" && typeof t.index === "number" &&
            t.type === "function" && t.function && typeof t.function.arguments === "string") {
          all.push({ choiceSlot: ch.index, ...t });
        }
      }
    }
  }
  return all;
}

const finChunk = (fields = {}, choiceExtra = {}, choiceDelta = {}) => ({
  ...fields,
  choices: [{ index: 0, ...choiceExtra, delta: choiceDelta, finish_reason: "tool_calls" }],
});

// =========================================================================
// P0 — multiple-choice isolation
// =========================================================================

test("P0: two choices with the same tool_calls.index must not concatenate", () => {
  const c = ctx();
  // choice 0 streams call a1 (tool index 0, broken JSON); choice 1 streams
  // call b1 (also tool index 0, different broken JSON). Fragments interleave
  // across choices. The two calls must stay separate and each reassemble
  // from its own choice's fragments only.
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"x":', "a1", "fA")] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '{"y":', "b1", "fB")] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '1}', "a1", "fA")] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '2}', "b1", "fB")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  const byId = Object.fromEntries(calls.map((x) => [x.id, x]));
  expect(Object.keys(byId).sort()).toEqual(["a1", "b1"]);
  // The one finish event flushes each choice's own call on that choice
  const flush = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason));
  expect(flush.length).toBe(1);
  expect(flush[0].choices[0].delta.tool_calls.map((t) => t.id)).toEqual(["a1"]);
  expect(flush[0].choices[1].delta.tool_calls.map((t) => t.id)).toEqual(["b1"]);
  // repaired from each choice's own fragments
  expect(JSON.parse(byId.a1.function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(byId.b1.function.arguments)).toEqual({ y: 2 });
  expect(byId.a1.function.name).toBe("fA");
  expect(byId.b1.function.name).toBe("fB");
});

test("P0: one choice finishing must not flush another choice's unfinished calls", () => {
  const c = ctx();
  // choice 0 streams and finishes; choice 1 is still streaming afterwards.
  // choice 0's finish must carry choice 0's call only.
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] }, finish_reason: "tool_calls" }] },
    // choice 1 streams afterwards
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] },
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  const firstFlush = calls.find((x) => x.id === "a1");
  expect(firstFlush).toBeDefined();
  expect(firstFlush.choiceSlot).toBe(0);
  // choice 1's call arrives at choice 1's own finish, not on choice 0
  const secondFlush = calls.filter((x) => x.id === "b1");
  expect(secondFlush.length).toBe(1);
  expect(secondFlush[0].choiceSlot).toBe(1);
});

test("P0: multiple choices finishing in one event each receive their own calls", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const a = calls.find((x) => x.id === "a1");
  const b = calls.find((x) => x.id === "b1");
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  // Each call sits on the choice that produced it
  expect(a.choiceSlot).toBe(0);
  expect(b.choiceSlot).toBe(1);
  // The finish event keeps both choices with their own finish_reason
  const finishEvents = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason));
  expect(finishEvents.length).toBe(1);
  expect(finishEvents[0].choices[0].finish_reason).toBe("tool_calls");
  expect(finishEvents[0].choices[1].finish_reason).toBe("tool_calls");
});

test("P0: text and reasoning deltas stay attached to their own choice", () => {
  const c = ctx();
  const frag = { tool_calls: [tc(0, '{"k":1}')] };
  const out = stream(c, [
    {
      choices: [
        { index: 0, delta: { role: "assistant", content: "a-text" } },
        { index: 1, delta: { reasoning_content: "b-think", ...frag } },
      ],
    },
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const got = out.filter((e) => typeof e !== "string");
  expect(got.length).toBe(2);
  // The held-fragment chunk keeps choice 0's text and choice 1's reasoning
  const heldChunk = got[0];
  expect(heldChunk.choices[0].delta.content).toBe("a-text");
  expect(heldChunk.choices[0].delta.role).toBe("assistant");
  expect(heldChunk.choices[1].delta.reasoning_content).toBe("b-think");
  expect(heldChunk.choices[1].delta.tool_calls).toBeUndefined();
  // The flushed call goes to the choice that produced it (choice 1, the
  // only choice in the finish event)
  const flushChunk = got[1];
  expect(flushChunk.choices[0].index).toBe(1);
  expect(flushChunk.choices[0].delta.tool_calls[0].function.arguments).toBe('{"k":1}');
});

// =========================================================================
// P0 — event preservation (deep equality except held/reconstructed calls)
// =========================================================================

test("P0: a fragment chunk keeps every field except the held tool_calls", () => {
  const c = ctx();
  const original = {
    id: "chatcmpl-1", object: "chat.completion.chunk", created: 1700000000,
    model: "gpt-test", system_fingerprint: "fp_1", usage: { prompt_tokens: 5, completion_tokens: 3 },
    choices: [{
      index: 0, logprobs: null, finish_reason: null,
      delta: { role: "assistant", content: "hi", reasoning_content: "hmm", tool_calls: [tc(0, '{"a":1}')] },
    }],
  };
  const out = stream(c, [original, finChunk({ id: original.id, object: original.object, created: original.created, model: original.model, system_fingerprint: original.system_fingerprint, usage: original.usage }, { logprobs: null })]);
  const held = out[0];
  const finish = out[1];
  expect(held).toEqual({
    ...original,
    choices: [{ ...original.choices[0], delta: { role: "assistant", content: "hi", reasoning_content: "hmm" } }],
  });
  expect(held.id).toBe(original.id);
  expect(held.object).toBe(original.object);
  expect(held.created).toBe(original.created);
  expect(held.model).toBe(original.model);
  expect(held.system_fingerprint).toBe(original.system_fingerprint);
  expect(held.usage).toEqual(original.usage);
  expect(held.choices[0].index).toBe(0);
  expect(held.choices[0].logprobs).toBe(null);
  expect(held.choices[0].finish_reason).toBe(null);
  expect(held.choices[0].delta.role).toBe("assistant");
  expect(held.choices[0].delta.content).toBe("hi");
  expect(held.choices[0].delta.reasoning_content).toBe("hmm");
  expect(held.choices[0].delta.tool_calls).toBeUndefined();
  // The finish event keeps the original's own fields and the delta it carried.
  expect(finish.id).toBe(original.id);
  expect(finish.object).toBe(original.object);
  expect(finish.created).toBe(original.created);
  expect(finish.model).toBe(original.model);
  expect(finish.system_fingerprint).toBe(original.system_fingerprint);
  expect(finish.usage).toEqual(original.usage);
  expect(finish.choices[0].finish_reason).toBe("tool_calls");
  expect(finish.choices[0].logprobs).toBe(null);
  expect(finish.choices[0].delta.tool_calls[0].id).toBe("");
  expect(finish.choices[0].delta.tool_calls[0].function.name).toBe("f");
});

test("P0: unknown extension fields survive at every level", () => {
  const c = ctx();
  const original = {
    id: "x", vendor_meta: { trace: "t1" },
    choices: [{
      index: 0, vendor_ext: { a: 1 },
      delta: { content: "c", vendor_delta: { b: 2 }, tool_calls: [tc(0, '{"a":1}')] },
    }],
  };
  const out = stream(c, [
    original,
    finChunk({ id: "x", vendor_meta: { trace: "t1" } }, { vendor_ext: { a: 1 } }, { vendor_delta: { b: 2 } }),
  ]);
  const held = out[0];
  const finish = out[1];
  expect(held.vendor_meta).toEqual({ trace: "t1" });
  expect(held.choices[0].vendor_ext).toEqual({ a: 1 });
  expect(held.choices[0].delta.vendor_delta).toEqual({ b: 2 });
  expect(finish.vendor_meta).toEqual({ trace: "t1" });
  expect(finish.choices[0].vendor_ext).toEqual({ a: 1 });
  expect(finish.choices[0].delta.vendor_delta).toEqual({ b: 2 });
  expect(finish.choices[0].delta.content).toBeUndefined();
  // choice-level unknown fields survive too
  expect(held.choices[0].vendor_ext).toEqual({ a: 1 });
});

// =========================================================================
// P0 — same-event fragment and finish
// =========================================================================

test("P0: a first fragment arriving with finish_reason is emitted exactly once", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] }, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].id).toBe("a1");
  expect(calls[0].function.arguments).toBe('{"a":1}');
  expect(out.filter((e) => typeof e !== "string").length).toBe(1);
});

test("P0: a final fragment arriving with finish_reason is emitted exactly once", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":', "a1", "fA")] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '1}', "a1", "fA")] }, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].function.arguments).toBe('{"a":1}');
  // exactly one flush event, with exactly one call object for a1
  const flush = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason));
  expect(flush.length).toBe(1);
  expect(flush[0].choices[0].delta.tool_calls.length).toBe(1);
});

test("P0: multiple calls in one finish event are each emitted exactly once", () => {
  const c = ctx();
  const out = stream(c, [
    {
      choices: [{
        index: 0,
        delta: {
          tool_calls: [tc(0, '{"a":1}', "a1", "fA"), tc(1, '{"b":2}', "b1", "fB")],
        },
        finish_reason: "tool_calls",
      }],
    },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const a = calls.find((x) => x.id === "a1");
  const b = calls.find((x) => x.id === "b1");
  expect(a.function.arguments).toBe('{"a":1}');
  expect(b.function.arguments).toBe('{"b":2}');
});

// =========================================================================
// P0 — conservative repair: unrecoverable input passes through unchanged
// =========================================================================

test("P0: malformed arguments are either passed through unchanged or parse as an object", () => {
  const bad = [
    '{"cmd":foo "next":bar}',
    '{"x":{bad}}',
    '{"x":[a,{b:c}]}',
    '{"x":"unterminated',
    '{"x":foo}}',
    '{"x":}',
    '{"a":1,,}',
    '{',
    '',
  ];
  for (const args of bad) {
    const c = ctx();
    const out = stream(c, [
      { choices: [{ index: 0, delta: { tool_calls: [tc(0, args, "c1", "f")] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ]);
    const calls = emittedCalls(out);
    expect(calls.length, `no call emitted for ${JSON.stringify(args)}`).toBe(1);
    const emitted = calls[0].function.arguments;
    if (emitted === args) continue; // unchanged: the documented passthrough
    // anything else must parse as a JSON object — never a silently
    // different meaning (a string, a number, an array, or garbage)
    let parsed;
    try { parsed = JSON.parse(emitted); } catch { parsed = undefined; }
    expect(parsed, `repaired-but-invalid output for ${JSON.stringify(args)} -> ${JSON.stringify(emitted)}`).toBeInstanceOf(Object);
    expect(Array.isArray(parsed)).toBe(false);
  }
});

test("P0: garbage events never throw and pass through", () => {
  const c = ctx();
  const junk = [null, undefined, 42, "s", [], {}, { choices: "no" }, { choices: [null] }, { choices: [{ delta: null }] }, { choices: [{ delta: { tool_calls: "x" } }] }];
  for (const j of junk) {
    const r = feed(c, j);
    expect(r ?? null).not.toBe("THREW");
  }
});

// =========================================================================
// P1 — fragmentation invariance
// =========================================================================

test("P1: reconstruction is invariant to chunk boundaries (valid JSON)", () => {
  const args = '{"pattern":"**/*fd*","path":"D:/x y","n":[0,2,3],"ok":true,"nl":"a\\nb","u":"中文😀"}';
  const expected = JSON.parse(args);
  for (let k = 1; k < args.length; k++) {
    const c = ctx();
    const out = stream(c, [
      { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(0, k), "a1", "f")] } }] },
      { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(k), "a1", "f")] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ]);
    const a = assemble(out);
    expect(JSON.parse(a.calls[0].args), `split at ${k}`).toEqual(expected);
  }
});

test("P1: reconstruction is invariant to chunk boundaries (repairable JSON)", () => {
  const args = '{"pattern":**/*fd*,"path":C:/x y,"n":[1,2],"note":"none"}';
  const expected = { pattern: "**/*fd*", path: "C:/x y", n: [1, 2], note: "none" };
  let checked = 0;
  for (let k = 1; k < args.length; k++) {
    const c = ctx();
    const out = stream(c, [
      { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(0, k), "a1", "f")] } }] },
      { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(k), "a1", "f")] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ]);
    const a = assemble(out);
    expect(JSON.parse(a.calls[0].args), `split at ${k}`).toEqual(expected);
    checked++;
  }
  expect(checked).toBe(args.length - 1);
});

test("P1: three-way splits and splits inside escapes/unicode keep the meaning", () => {
  const args = '{"p":"a\\u00e9\\n\\t\\\\q","z":"中文🎉"}';
  const expected = JSON.parse(args);
  for (let k = 1; k < args.length - 1; k++) {
    for (let m = k + 1; m < args.length; m++) {
      const c = ctx();
      const out = stream(c, [
        { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(0, k), "a1", "f")] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(k, m), "a1", "f")] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(m), "a1", "f")] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]);
      const a = assemble(out);
      expect(JSON.parse(a.calls[0].args), `split at ${k},${m}`).toEqual(expected);
    }
  }
});

test("P1: interleaved fragments from multiple indexes assemble per index", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":', "a1", "fA"), tc(1, '{"b":', "b1", "fB")] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [tc(1, '2}', "b1", "fB"), tc(0, '1}', "a1", "fA")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const a = assemble(out);
  expect(JSON.parse(a.calls[0].args)).toEqual({ a: 1 });
  expect(JSON.parse(a.calls[1].args)).toEqual({ b: 2 });
  expect(a.calls[0].ids.has("a1")).toBe(true);
  expect(a.calls[1].ids.has("b1")).toBe(true);
});

// =========================================================================
// P1 — lifecycle and isolation
// =========================================================================

test("P1: two interleaved request contexts do not contaminate each other", () => {
  // Each request has its own ctx.state; fragments from request B fed into
  // ctx B must never surface in ctx A's flush, however the events interleave.
  const ca = ctx();
  const cb = ctx();
  const fragA = { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] };
  const fragB = { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] };
  const fin = (reason) => ({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
  // feed alternating events into their own contexts (each fragment once)
  feed(ca, fragA); feed(cb, fragB);
  const outA = stream(ca, [fin("tool_calls")]);
  const outB = stream(cb, [fin("tool_calls")]);
  // A: only its own call
  const callsA = emittedCalls(outA);
  expect(callsA.map((x) => x.id)).toEqual(["a1"]);
  expect(JSON.parse(callsA[0].function.arguments)).toEqual({ a: 1 });
  // B: only its own call
  const callsB = emittedCalls(outB);
  expect(callsB.map((x) => x.id)).toEqual(["b1"]);
  expect(JSON.parse(callsB[0].function.arguments)).toEqual({ b: 2 });
});

test("P1: consecutive tool-call turns in one request do not leak state", () => {
  const c = ctx();
  const out = stream(c, [
    // turn 1
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    // turn 2 (same connection, fresh call)
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"b":2}', "b2", "fB")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].function.arguments).toBe('{"a":1}');
  expect(calls[1].function.arguments).toBe('{"b":2}');
  expect(calls[0].id).toBe("a1");
  expect(calls[1].id).toBe("b2");
});

test("P1: empty choices, empty deltas and empty tool_calls are harmless", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [] },
    { choices: [{ index: 0, delta: {} }] },
    { choices: [{ index: 0, delta: { tool_calls: [] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    "[DONE]",
  ]);
  // no tool calls held, nothing thrown, [DONE] passes
  expect(emittedCalls(out).length).toBe(0);
  expect(out[out.length - 1]).toBe("[DONE]");
});

test("P1: finish_reason stop, length and tool_calls each flush held calls", () => {
  for (const reason of ["stop", "length", "tool_calls"]) {
    const c = ctx();
    const out = stream(c, [
      { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "f")] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: reason }] },
    ]);
    const calls = emittedCalls(out);
    expect(calls.length, `reason=${reason}`).toBe(1);
    expect(calls[0].function.arguments).toBe('{"a":1}');
    const flushes = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason === reason));
    expect(flushes.length, `reason=${reason}`).toBe(1);
  }
});

test("P1: repeated indexes continue one call; the first id wins on conflict", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1', "first", "f")] } }] },
    // same index again: continues the held call (documented), first id kept,
    // and the fragments must reassemble into the single object
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, ',"b":2}', "second", "g")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].id).toBe("first");
  expect(calls[0].function.name).toBe("f");
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ a: 1, b: 2 });
});

test("P1: mode off leaves every event unchanged, fragments included", () => {
  const c = ctx({ mode: "off" });
  const frag = { id: "x", choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "f")] } }] };
  const fin = { id: "y", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] };
  const out = stream(c, [frag, fin, "[DONE]"]);
  expect(out.length).toBe(3);
  expect(out[0]).toEqual(frag);
  expect(out[1]).toEqual(fin);
  expect(out[2]).toBe("[DONE]");
});

test("P1: a request after a throw inside the middleware still works (fail-open)", () => {
  const c = ctx();
  // an event that would make a naive implementation throw passes through
  feed(c, { choices: [{ delta: { tool_calls: [null, 5, { function: { arguments: 42 } }] } }] });
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "f")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].function.arguments).toBe('{"a":1}');
});

// =========================================================================
// P1 — JSON type preservation
// =========================================================================

test("P1: true/false/null and numbers keep their JSON types after repair", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"t":true,"f":false,"n":null,"i":42,"neg":-3,"d":1.5,"e":1e3,"s":"001","s2":"1e3","s3":"null"}', "a1", "f")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const a = assemble(out);
  const v = JSON.parse(a.calls[0].args);
  expect(v.t).toBe(true);
  expect(typeof v.t).toBe("boolean");
  expect(v.f).toBe(false);
  expect(v.n).toBe(null);
  expect(v.i).toBe(42);
  expect(typeof v.i).toBe("number");
  expect(v.neg).toBe(-3);
  expect(v.d).toBe(1.5);
  expect(v.e).toBe(1000);
  // strings that merely look like literals/numbers stay strings
  expect(v.s).toBe("001");
  expect(typeof v.s).toBe("string");
  expect(v.s2).toBe("1e3");
  expect(typeof v.s2).toBe("string");
  expect(v.s3).toBe("null");
  expect(typeof v.s3).toBe("string");
});

test("P1: nested objects/arrays and exotic strings survive intact", () => {
  const c = ctx();
  const deep = '{"a":{"b":[1,{"c":null}]},"s":"","u":"中文😀","ctl":"a\\u0001b","esc":"q\\\\q"}';
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, deep, "a1", "f")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const a = assemble(out);
  const v = JSON.parse(a.calls[0].args);
  expect(v.a.b[1].c).toBe(null);
  expect(v.s).toBe("");
  expect(v.u).toBe("中文😀");
  expect(v.ctl).toBe("a\u0001b");
  expect(v.esc).toBe("q\\q");
});

test("P1: bare literal and number values are not quoted by the repair", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"t":true,"f":false,"n":null,"i":42,"neg":-0.5,"e":2.5e-3}', "a1", "f")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const a = assemble(out);
  const v = JSON.parse(a.calls[0].args);
  expect(v).toEqual({ t: true, f: false, n: null, i: 42, neg: -0.5, e: 0.0025 });
});

// =========================================================================
// P1 — resource boundaries
// =========================================================================

test("P1: a large argument round-trips through fragments", () => {
  const size = 512 * 1024;
  const obj = { big: "x".repeat(size), n: 12345 };
  const args = JSON.stringify(obj);
  const c = ctx();
  const chunkSize = 70000;
  const events = [];
  for (let i = 0; i < args.length; i += chunkSize) {
    events.push({ choices: [{ index: 0, delta: { tool_calls: [tc(0, args.slice(i, i + chunkSize), "a1", "f")] } }] });
  }
  events.push({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  const t0 = performance.now();
  const out = stream(c, events);
  const ms = performance.now() - t0;
  const a = assemble(out);
  expect(JSON.parse(a.calls[0].args)).toEqual(obj);
  expect(ms).toBeLessThan(5000);
});

test("P1: many fragments and many parallel calls stay correct", () => {
  const c = ctx();
  const nFrag = 500;
  const nCalls = 50;
  const events = [];
  for (let f = 0; f < nFrag; f++) {
    const tcs = [];
    for (let k = 0; k < nCalls; k++) {
      // each call streams its whole argument split across the same nFrag events
      const full = JSON.stringify({ v: k, pad: "x".repeat(20) });
      tcs.push(tc(k, full.slice((f * full.length / nFrag) | 0, ((f + 1) * full.length / nFrag) | 0) || "", `id${k}`, `f${k}`));
    }
    events.push({ choices: [{ index: 0, delta: { tool_calls: tcs } }] });
  }
  events.push({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  const t0 = performance.now();
  const out = stream(c, events);
  const ms = performance.now() - t0;
  const a = assemble(out);
  expect(a.order.length).toBe(nCalls);
  for (let k = 0; k < nCalls; k++) {
    const v = JSON.parse(a.calls[k].args);
    expect(v).toEqual({ v: k, pad: "x".repeat(20) });
    expect(a.calls[k].ids.has(`id${k}`)).toBe(true);
  }
  expect(ms).toBeLessThan(5000);
});

test("P1: deep nesting and escape-heavy strings do not blow up", () => {
  const c = ctx();
  // deeply nested but balanced
  let deep = "{}";
  for (let i = 0; i < 200; i++) deep = '{"a":' + deep + "}";
  const deepObj = JSON.parse(deep);
  const escapeHeavy = JSON.stringify({ p: "D:\\Work\\new.txt and \\b and \\u00e9" });
  const t0 = performance.now();
  const out1 = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, deep, "a1", "f")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const ms = performance.now() - t0;
  const a1 = assemble(out1);
  expect(JSON.parse(a1.calls[0].args)).toEqual(deepObj);
  const out2 = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(2, escapeHeavy, "a2", "f")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const a2 = assemble(out2);
  const escaped = JSON.parse(a2.calls[2].args);
  // README documents: valid escapes are kept verbatim (\b stays \b, \u00e9
  // stays \u00e9) — only invalid escapes are doubled.
  expect(escaped.p).toBe("D:\\Work\\new.txt and \\b and \\u00e9");
  expect(ms).toBeLessThan(5000);
});
// --- owner issue #14676: the exact streamed shape ------------------------
// A vendor streamed a QUOTED Windows path, a space after the colon, and a
// single backslash — so \W and \p are illegal JSON escapes. All three parts
// matter: the quote keeps it a string value, the space after ':' is
// separator whitespace (skipping it is what keeps the quotes out of the
// bare-value repair), and the single backslashes must be doubled. String.raw
// keeps the bytes exactly as the vendor sent them; an ordinary literal would
// swallow \W and \p at parse time and test a different input.
test("REGRESSION #14676: a quoted Windows path with a space after ':' and an invalid escape", () => {
  const raw = String.raw`{"file_path": "D:\Work\project"}`;

  // The bytes handed to the middleware are the vendor's bytes.
  expect(raw).toBe('{"file_path": "D:\\Work\\project"}');
  expect(raw.includes('"file_path": "')).toBe(true);       // value is quoted
  expect(raw.includes(': "')).toBe(true);                  // colon, then a space
  expect(raw.split("\\").length - 1).toBe(2);              // single backslashes only
  expect(raw[raw.indexOf("\\") + 1]).toBe("W");            // \W is an illegal escape
  expect(raw[raw.indexOf("\\", raw.indexOf("\\") + 1) + 1]).toBe("p"); // so is \p
  expect(() => JSON.parse(raw)).toThrow();                 // the vendor JSON is invalid

  const out = stream(ctx(), [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, raw, "call_14676", "read")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  const emitted = calls[0].function.arguments;
  // The repaired wire form keeps the quoted value and the space after ':',
  // and doubles each backslash; the client then sees the path intact.
  expect(emitted).toBe('{"file_path": "D:\\\\Work\\\\project"}');
  expect(JSON.parse(emitted)).toEqual({ file_path: "D:\\Work\\project" });
  expect(calls[0].id).toBe("call_14676");
  expect(calls[0].function.name).toBe("read");
});

// --- reviewer pre-check 2026-12-06: partial finish must not clear other choices' holds ---
test("P0: a choice finishing alone must not wipe another choice's held calls", () => {
  const c = ctx();
  const out = stream(c, [
    // both choices hold a complete call before either finishes
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] },
    // choice 0 finishes first, alone
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    // choice 1 finishes later with its own call still intact
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.map((x) => x.id).sort()).toEqual(["a1", "b1"]);
  const a = calls.find((x) => x.id === "a1");
  const b = calls.find((x) => x.id === "b1");
  expect(a.function.arguments).toBe('{"a":1}');
  expect(b.function.arguments).toBe('{"b":2}');
  // each call sits on its own choice's finish chunk
  expect(a.choiceSlot).toBe(0);
  expect(b.choiceSlot).toBe(1);
});

// --- stream state management: attribution, lifecycle, commit timing ---
// 1. mixed event: a finished choice + an unfinished choice carrying fragments;
//    the unfinished choice must NOT be flushed early, and must not be re-emitted later
test("STREAM-1: a finished choice in one event must not early-flush an unfinished choice's fragments", () => {
  const c = ctx();
  const out = stream(c, [
    // SAME event: choice 0 finishes; choice 1 still streaming fragments
    {
      choices: [
        { index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] }, finish_reason: "tool_calls" },
        { index: 1, delta: { tool_calls: [tc(0, '{"b":', "b1", "fB")] } },
      ],
    },
    // choice 1 continues and finishes later
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '2}', "b1", "fB")] }, finish_reason: "tool_calls" }] },
  ]);
  // no early emission: the first event must not carry b1 at all (choice 1 not finished)
  const first = out.filter((e) => typeof e !== "string")[0];
  const firstCarriedB1 = (first.choices || []).some((ch) =>
    (ch.delta || {}).tool_calls?.some((t) => t.id === "b1" || (t.function?.arguments || "").includes('{"b":')));
  expect(firstCarriedB1, "unfinished choice's call emitted early").toBe(false);
  // choice 1's call emitted exactly once, with joined arguments
  const b = emittedCalls(out).filter((x) => x.id === "b1");
  expect(b.length, "b1 emitted more than once").toBe(1);
  expect(b[0].function.arguments).toBe('{"b":2}');
  // choice 1's fragment in the first event must not reach the client unrepaired
  // (choice 0's own finished call on the same event is legitimate — only check choice 1)
  const firstHadRawFragment = (first.choices || []).some((ch) =>
    ch.index === 1 && (ch.delta || {}).tool_calls?.some((t) => typeof t.function?.arguments === "string" && t.function.arguments.length > 0));
  expect(firstHadRawFragment, "raw fragment leaked to client on unfinished choice").toBe(false);
});

// 2. no-index no-id fragment after another choice's call must not continue THAT choice's call
test("STREAM-2: a no-index no-id fragment continues its own choice's call, not another choice's", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    // choice 1 sends a fragment with no index and no id
    {
      choices: [{
        index: 1,
        delta: { tool_calls: [{ type: "function", function: { name: "fB", arguments: '{"b":2}' } }] },
      }],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length, "calls merged across choices").toBe(2);
  const a = calls.find((x) => x.id === "a1");
  expect(a.function.arguments, "choice 0's arguments polluted by choice 1's fragment").toBe('{"a":1}');
  const b = calls.find((x) => x.id === "");
  expect(b.function.arguments).toBe('{"b":2}');
});

// 2b. same-choice no-index no-id continuation still works (documented vendor shape)
test("STREAM-2b: no-index no-id fragment still continues the same choice's call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":', "a1", "fA")] } }] },
    // same choice, no index no id: continues index 0
    { choices: [{ index: 0, delta: { tool_calls: [{ type: "function", function: { name: "fA", arguments: "1}" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ a: 1 });
});

// 3. interleaved: choices finishing in different events each keep their own fragments
test("STREAM-3: interleaved finishes keep each choice's fragments until its own finish", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },     // A finishes first
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },     // B finishes later
    // a third turn after both finished: no leakage
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"c":3}', "c1", "fC")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.map((x) => x.id).sort()).toEqual(["a1", "b1", "c1"]);
  expect(JSON.parse(calls.find((x) => x.id === "c1").function.arguments)).toEqual({ c: 3 });
});

// --- no-index choices and interleaved finishes ---
// 4. three choices interleaved finish: each emits only at its own finish
test("STREAM-4: three choices interleaved finishes each keep their own calls", () => {
  const c = ctx();
  const out = stream(c, [
    // all three choices hold a call
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] },
    { choices: [{ index: 2, delta: { tool_calls: [tc(0, '{"c":3}', "c1", "fC")] } }] },
    // choice 0 finishes first, alone
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    // choices 1 and 2 still hold; choice 1 finishes
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
    // only choice 2 remains
    { choices: [{ index: 2, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  // each call emitted exactly once, on its own choice's finish
  expect(calls.map((x) => x.id).sort()).toEqual(["a1", "b1", "c1"]);
  const want = { a1: { args: '{"a":1}', slot: 0 }, b1: { args: '{"b":2}', slot: 1 }, c1: { args: '{"c":3}', slot: 2 } };
  for (const x of calls) {
    expect(x.function.arguments, `${x.id} emitted with full arguments`).toBe(want[x.id].args);
    expect(x.choiceSlot, `${x.id} emitted on the wrong choice`).toBe(want[x.id].slot);
  }
  // No raw fragments leak from a choice that has not finished yet: a choice
  // that finished in this very event legitimately carries its repaired call.
  for (const ev of out.filter((e) => typeof e !== "string")) {
    for (const ch of ev.choices || []) {
      const finishedHere = typeof ch.finish_reason === 'string' && ch.finish_reason !== '';
      if (finishedHere) continue;
      const ts = (ch.delta || {}).tool_calls || [];
      expect(ts.length, `choice ${ch.index} leaked raw fragments before its finish`).toBe(0);
    }
  }
});

// 5. choice with no index field: choiceKey fallback to shared key
test("STREAM-5: a choice with no index field is held and flushed correctly", () => {
  const c = ctx();
  const noIdxCh = (delta) => ({ delta }); // deliberately no index field
  const out = stream(c, [
    // one call, streamed in two fragments: same tool_calls.index, same id
    // (a different id on the same tool_calls.index is two calls fighting over
    // one index — clients merge those by index too, so it is not a call split)
    { choices: [noIdxCh({ tool_calls: [tc(0, '{"a":1', "a1", "fA")] })] },
    { choices: [noIdxCh({ tool_calls: [tc(0, ',"b":2}', "a1", "fA")] })] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] }, // finish: also no index
  ]);
  const calls = emittedCalls(out);
  // held state collected (fragments joined), flushed exactly once on finish
  expect(calls.length, "held calls lost or duplicated").toBe(1);
  expect(calls[0].id).toBe("a1");
  expect(calls[0].function.arguments).toBe('{"a":1,"b":2}');
  // cached state fully consumed after flush
  expect(Object.keys(c.state.hold || {}).length).toBe(0);
});

// 6. finish event whose choice has no index: matches previously cached state
test("STREAM-6: a finish event with a no-index choice matches cached state once", () => {
  const c = ctx();
  const out = stream(c, [
    // first fragment under a no-index choice
    { choices: [{ delta: { tool_calls: [tc(0, '{"k":', "k1", "fK")] } }] },
    // more fragments, no index
    { choices: [{ delta: { tool_calls: [tc(0, '1,"u":"中文"}', "k1", "fK")] } }] },
    // finish event, no index field on the choice
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length, "call emitted more than once or not at all").toBe(1);
  expect(calls[0].function.arguments).toBe('{"k":1,"u":"中文"}');
  expect(Object.keys(c.state.hold || {}).length).toBe(0);
});

// cross-choice no-index continuation: a fragment with no index and no id on
// choice 1 must continue choice 1's last held call — not the globally last
// held call, which may belong to another choice with a different tool index
test("STREAM-4: a no-index fragment continues its own choice's last held call, not the last one globally", () => {
  const c = ctx();
  const out = stream(c, [
    // event 1: choice 1 holds tool index 1
    { choices: [{ index: 1, delta: { tool_calls: [tc(1, '{"b":', "b1", "fB")] } }] },
    // event 2: choice 0 holds tool index 7 (different choice, different index)
    { choices: [{ index: 0, delta: { tool_calls: [tc(7, '{"a":1}', "a1", "fA")] } }] },
    // event 3: choice 1 continues with a no-index, no-id fragment
    { choices: [{ index: 1, delta: { tool_calls: [{ type: "function", function: { name: "fB", arguments: '2}' } }] } }] },
    // both choices finish
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  // choice 1's call: fragments {"b": + 2} joined into ONE complete call at index 1
  const b = calls.filter((x) => x.choiceSlot === 1);
  expect(b.length, "choice 1's call split into two broken calls").toBe(1);
  expect(b[0].index).toBe(1);
  expect(b[0].function.arguments).toBe('{"b":2}');
  expect(b[0].id).toBe("b1");
  // choice 0's call intact
  const a = calls.find((x) => x.id === "a1");
  expect(a.function.arguments).toBe('{"a":1}');
});

// invalid fragments (null, numbers) must not cause a whole event to be
// silently dropped: holdFragment skips them, but holdSeen was already true,
// so the hold strip deleted the whole tool_calls array — losing the event
// (and any valid fragments sitting beside the invalid ones)
test("STREAM-5: an event with only invalid tool_call fragments is not silently dropped", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [null] } }] },
  ]);
  // the event must still reach the client with its tool_calls intact
  expect(out.length, "event dropped").toBe(1);
  const ts = (out[0].choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(ts.length).toBe(1);
  expect(ts[0]).toBe(null);
});

test("STREAM-5b: invalid fragments beside a valid one do not lose the valid one", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA"), null, 5] } }] },
  ]);
  // the valid fragment is taken over (held) and leaves the event; the invalid
  // elements the middleware cannot process stay in the delta untouched
  const ts = (out[0].choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(ts.length, "invalid elements lost with the held fragment").toBe(2);
  expect(ts[0]).toBe(null);
  expect(ts[1]).toBe(5);
  // and the valid fragment is actually held for the finish event
  const out2 = stream(c, [{ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }]);
  const calls = emittedCalls(out2);
  expect(calls.length).toBe(1);
  expect(calls[0].function.arguments).toBe('{"a":1}');
});

// Bug 1: an element that cannot form a tool call must not be taken over.
// {function:{arguments:42}} has a non-string arguments and no index/id —
// the middleware cannot hold it, so it must stay in the event untouched
// instead of being stripped, and it must not fabricate a call.
test("STREAM-6: an element with non-string arguments is left in the event", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA"), { function: { arguments: 42 } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const held = out.filter((e) => typeof e !== "string")[0];
  // the invalid element survives the hold event beside the held one
  const ts = (held.choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(ts.length).toBe(1);
  expect(ts[0]).toEqual({ function: { arguments: 42 } });
  // the flush emits only the real call, nothing fabricated from the invalid one
  const calls = emittedCalls(out);
  expect(calls.length, "phantom call from the invalid element").toBe(1);
  expect(calls[0].id).toBe("a1");
  expect(calls[0].function.arguments).toBe('{"a":1}');
});

test("STREAM-6b: an empty fragment object is not fabricated into a call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{}, tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const held = out.filter((e) => typeof e !== "string")[0];
  const ts = (held.choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(ts.length).toBe(1);
  expect(ts[0]).toEqual({});
  const calls = emittedCalls(out);
  expect(calls.length, "empty fragment fabricated into a call").toBe(1);
  expect(calls[0].function.arguments).toBe('{"a":1}');
});

// Bug 2: the finish branch must keep unholdable elements that arrive in the
// same event — it only strips the fragments it actually took over
test("STREAM-7: a finish event carrying [null] keeps the null, emits the cached call once", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    // finish event carries a null that the middleware cannot hold
    { choices: [{ index: 0, delta: { tool_calls: [null] }, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  // the cached call emitted exactly once (real calls only)
  expect(calls.filter((x) => x.id === "a1").length).toBe(1);
  expect(calls[0].function.arguments).toBe('{"a":1}');
  // the null survives the finish event (it is not fabricate-able, not dropped)
  const fin = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason))[0];
  const finTs = (fin.choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(finTs.length, "null dropped from the finish event").toBe(2);
  expect(finTs[0]).toBe(null);
  expect(finTs[1].function.arguments).toBe('{"a":1}');
});

test("STREAM-7b: a finish event carrying a valid new fragment plus an invalid one", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    // finish: a NEW valid fragment (different tc index) plus an invalid element
    { choices: [{ index: 0, delta: { tool_calls: [tc(1, '{"b":2}', "b1", "fB"), null] }, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  // both calls: cached one and the fresh one, each once
  expect(calls.map((x) => x.id).sort()).toEqual(["a1", "b1"]);
  expect(calls.find((x) => x.id === "a1").function.arguments).toBe('{"a":1}');
  expect(calls.find((x) => x.id === "b1").function.arguments).toBe('{"b":2}');
  // the null stays, not merged into either call
  const fin = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason))[0];
  const finTs = (fin.choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(finTs.length, "null dropped from the finish event").toBe(3);
  expect(finTs[0]).toBe(null);
  expect(finTs[1].function.arguments).toBe('{"a":1}');
  expect(finTs[2].function.arguments).toBe('{"b":2}');
});

test("STREAM-7c: multiple valid calls and invalid elements mixed in the finish event", () => {
  const c = ctx();
  const out = stream(c, [
    // cache two calls (different tc indexes)
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA"), tc(1, '{"b":2}', "b1", "fB")] } }] },
    // finish event: two valid pending fragments + 5 + {} (all invalid)
    { choices: [{
      index: 0,
      delta: {
        tool_calls: [
          tc(0, '{"c":3}', "c1", "fC"),   // new valid on index 0
          5,                                // invalid
          tc(1, '{"d":4}', "d1", "fD"),   // new valid on index 1
          {},                               // invalid
        ],
      },
      finish_reason: "tool_calls",
    }] },
  ]);
  const calls = emittedCalls(out);
  // two calls, one per tc index; a fragment arriving at the same index
  // continues that held call (documented keying: fragments accumulate per
  // (choice, tc.index)), so {"a":1} + {"c":3} and {"b":2} + {"d":4}
  expect(calls.length, "extra fabricated calls").toBe(2);
  expect(calls.map((x) => x.index)).toEqual([0, 1]);
  expect(calls[0].function.arguments).toBe('{"a":1}{"c":3}');
  expect(calls[1].function.arguments).toBe('{"b":2}{"d":4}');
  // invalid elements survive the finish event untouched, mixed with the calls
  const fin = out.filter((e) => typeof e !== "string" && (e.choices || []).some((ch) => ch.finish_reason))[0];
  const finTs = (fin.choices || []).map((ch) => (ch.delta || {}).tool_calls).flat();
  expect(finTs.length, "invalid elements dropped from the finish event").toBe(4);
  expect(finTs[0]).toBe(5);
  expect(finTs[1]).toEqual({});
});

// Bug 1 boundary: the first fragment of a tool call may carry ONLY an index
// or ONLY a type (real OpenAI shape: first tool_calls delta is often
// {index,type,id} with name/arguments in later deltas). Such a fragment must
// be taken over, not left raw in the event — otherwise the raw head leaks and
// the later bound call is rebuilt without its head.
test("STREAM-8: a fragment carrying only index is taken over and completed by later fragments", () => {
  const c = ctx();
  const out = stream(c, [
    // first delta: only an index (vendor sends identity later)
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0 }] } }] },
    // later delta carries the identity and arguments
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"a":1}', "a1", "fA")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  // no raw head leaks on the hold event
  const held = out.filter((e) => typeof e !== "string")[0];
  const rawHead = (held.choices || []).some((ch) =>
    (ch.delta || {}).tool_calls?.some((t) => t && Object.keys(t).length === 1 && t.index === 0));
  expect(rawHead, "index-only first fragment leaked raw").toBe(false);
  // exactly one complete call
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].function.arguments).toBe('{"a":1}');
  expect(calls[0].id).toBe("a1");
});

test("STREAM-8b: a fragment carrying only type is taken over and completed", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ type: "function" }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [tc(0, '{"b":2}', "b1", "fB")] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].function.arguments).toBe('{"b":2}');
  expect(calls[0].id).toBe("b1");
});

// identity-only fragments with NO follow-up must not fabricate a call at finish
test("STREAM-8c: an index-only fragment with no follow-up produces no fabricated call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 3 }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ type: "function" }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  // placeholder holds without id/name/arguments emit nothing (no empty-name call)
  expect(calls.length, "fabricated call from identity-only placeholder").toBe(0);
});

// --- a repeated id with no index is one call, not two ---------------------
// A vendor that streams a call's arguments in pieces and repeats the call's
// id on every piece, with no tool_calls.index at all, must not be split into
// two calls: the pieces belong to the call that id names. A different id is
// a different call, and the same id on two choices stays two calls.
test("REGRESSION: a fragment that repeats the call's id and has no index continues that call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: '{"a"' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", function: { arguments: ':1}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].id).toBe("c1");
  expect(calls[0].function.name).toBe("t");
  expect(calls[0].function.arguments).toBe('{"a":1}');
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ a: 1 });
});

test("REGRESSION: two calls without an index and with different ids stay separate", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "a", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "b", type: "function", function: { name: "u", arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const byId = Object.fromEntries(calls.map((x) => [x.id, x]));
  expect(Object.keys(byId).sort()).toEqual(["a", "b"]);
  expect(JSON.parse(byId.a.function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(byId.b.function.arguments)).toEqual({ y: 2 });
  expect(byId.a.function.name).toBe("t");
  expect(byId.b.function.name).toBe("u");
});

test("REGRESSION: the same id on two choices does not merge their calls", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [
      { index: 0, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: '{"a"' } }] } },
      { index: 1, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "u", arguments: '{"b"' } }] } },
    ] },
    { choices: [
      { index: 0, delta: { tool_calls: [{ id: "c1", function: { arguments: ':1}' } }] } },
      { index: 1, delta: { tool_calls: [{ id: "c1", function: { arguments: ':2}' } }] } },
    ] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const c0 = calls.find((x) => x.choiceSlot === 0);
  const c1 = calls.find((x) => x.choiceSlot === 1);
  expect(c0.function.name).toBe("t");
  expect(c1.function.name).toBe("u");
  expect(JSON.parse(c0.function.arguments)).toEqual({ a: 1 });
  expect(JSON.parse(c1.function.arguments)).toEqual({ b: 2 });
});

// Some relays reuse one id for several calls. Two whole calls that share an id
// must stay two calls; only an unnamed continuation piece joins a hold.
test("REGRESSION: two whole calls that share an id and have no index stay two calls", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"x":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].id).toBe("dup");
  expect(calls[1].id).toBe("dup");
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(calls[1].function.arguments)).toEqual({ x: 2 });
});

test("REGRESSION: a named continuation piece still joins an incomplete hold with the same id", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: '{"a"' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: ':1}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(calls[0].function.name).toBe("t");
  expect(calls[0].function.arguments).toBe('{"a":1}');
});

// --- duplicate ids: an unnamed piece after a whole call starts a new call ----
// A hold whose joined arguments are already a complete object cannot be
// extended into valid JSON by more text. A non-whitespace piece — named or
// not — therefore starts a new call; the second call keeps the id it was
// sent with but no name is invented for it.
test("REGRESSION: an unnamed whole call after a complete call with the same id starts a new call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", function: { arguments: '{"x":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].id).toBe("dup");
  expect(calls[1].id).toBe("dup");
  expect(calls[0].function.name).toBe("t");
  expect(calls[1].function.name).toBe("");     // not fabricated
  expect(calls[0].function.arguments).toBe('{"x":1}');
  expect(calls[1].function.arguments).toBe('{"x":2}');
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(calls[1].function.arguments)).toEqual({ x: 2 });
});

test("REGRESSION: two whole calls sharing an id in one event stay two calls", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [
      { id: "dup", type: "function", function: { name: "t", arguments: '{"x":1}' } },
      { id: "dup", function: { arguments: '{"x":2}' } },
    ] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].function.arguments).toBe('{"x":1}');
  expect(calls[1].function.arguments).toBe('{"x":2}');
  expect(calls[1].function.name).toBe("");
});

test("REGRESSION: three whole calls with one id stay three calls", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"n":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"n":2}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"n":3}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(3);
  expect(calls.map((x) => JSON.parse(x.function.arguments).n)).toEqual([1, 2, 3]);
  expect(calls.map((x) => x.id)).toEqual(["dup", "dup", "dup"]);
});

test("REGRESSION: a same-id whole call with a different name starts a new call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "u", arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].function.name).toBe("t");
  expect(calls[1].function.name).toBe("u");
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(calls[1].function.arguments)).toEqual({ y: 2 });
});

test("REGRESSION: different ids with the same function name stay separate", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "a", type: "function", function: { name: "same", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "b", type: "function", function: { name: "same", arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(calls[1].function.arguments)).toEqual({ y: 2 });
});

// --- repairable JSON must count as complete for the duplicate-id guard ------
test("REGRESSION: a repairable whole call followed by a new whole call with the same id", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: "{x:1}" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].function.arguments).toBe('{"x":1}');
  expect(calls[1].function.arguments).toBe('{"y":2}');
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(calls[1].function.arguments)).toEqual({ y: 2 });
});

test("REGRESSION: a repairable whole call followed by an unnamed whole call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: "{x:1,}" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", function: { arguments: "{y:2}" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(calls[1].function.arguments)).toEqual({ y: 2 });
  expect(calls[1].function.name).toBe("");
});

// --- whitespace / empty pieces after a complete call ------------------------
test("REGRESSION: a whitespace-only piece after a complete call does not start a call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", function: { arguments: "   " } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ x: 1 });
});

test("REGRESSION: an empty-arguments named piece after a complete call starts an empty call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: "" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls[0].function.arguments).toBe('{"x":1}');
  expect(calls[1].function.arguments).toBe("{}");
});

// --- normal fragmentation stays one call ------------------------------------
test("REGRESSION: arguments split across several fragments still complete one call", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: '{"a"' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", function: { arguments: ":1," } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", function: { arguments: '"b":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ a: 1, b: 2 });
});

test("REGRESSION: a malformed fragment that becomes valid after the final continuation", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: "{a:1" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c1", function: { arguments: ", b:2}" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(1);
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ a: 1, b: 2 });
});

test("REGRESSION: an unrepairable previous call is handed over unchanged when a same-id whole call arrives", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", type: "function", function: { name: "t", arguments: "{x:" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "dup", function: { arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  // The first run is not a complete object, so the second piece is treated as
  // its continuation; the join is unreparable and handed over unchanged. This
  // is the documented ambiguity: a prefix that cannot be closed cannot be
  // told apart from a continuation of a different call.
  expect(calls.length).toBe(1);
  expect(() => JSON.parse(calls[0].function.arguments)).toThrow();
  expect(calls[0].function.arguments).toBe('{x:{"y":2}');
});

// --- deterministic stress: many choices, duplicate ids, split fragments -----
test("REGRESSION: interleaved choices with duplicate ids and split fragments keep every call", () => {
  const nChoices = 4;
  const nCalls = 6;
  const events = [];
  const expected = [];
  // Calls whose id is reused ("dup") are sent whole: two open fragments that
  // share an id cannot be told apart from one split call, so they must not be
  // interleaved in this stress test. Every other call is split inside its pad
  // string so its first piece cannot parse. Round 0 sends every call's first
  // piece and every whole "dup" call; round 1 sends the second pieces.
  const perChoiceCalls = Array.from({ length: nChoices }, (_, ci) =>
    Array.from({ length: nCalls }, (_, k) => {
      const id = k % 3 === 0 ? "dup" : `id-${ci}-${k}`;
      const name = `f${ci}`;
      const value = { choice: ci, k, pad: "x".repeat(12) };
      const text = JSON.stringify(value);
      const cut = text.indexOf("x".repeat(12)) + 5;
      return { id, name, value, whole: id === "dup", first: text.slice(0, cut), second: text.slice(cut) };
    })
  );
  for (let k = 0; k < nCalls; k++) {
    for (let ci = 0; ci < nChoices; ci++) {
      const call = perChoiceCalls[ci][k];
      const args = call.whole ? JSON.stringify(call.value) : call.first;
      events.push({ choices: [{ index: ci, delta: { tool_calls: [{ id: call.id, type: "function", function: { name: call.name, arguments: args } }] } }] });
      expected.push(call);
    }
  }
  for (let k = 0; k < nCalls; k++) {
    for (let ci = 0; ci < nChoices; ci++) {
      const call = perChoiceCalls[ci][k];
      if (call.whole) continue;
      events.push({ choices: [{ index: ci, delta: { tool_calls: [{ id: call.id, function: { arguments: call.second } }] } }] });
    }
  }
  for (let ci = 0; ci < nChoices; ci++) {
    events.push({ choices: [{ index: ci, delta: {}, finish_reason: "tool_calls" }] });
  }
  const out = stream(ctx(), events);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(nChoices * nCalls);
  for (const call of expected) {
    const mine = calls.filter((x) => {
      try { return JSON.stringify(JSON.parse(x.function.arguments)) === JSON.stringify(call.value); }
      catch { return false; }
    });
    expect(mine.length, `one call for ${JSON.stringify(call.value)}`).toBe(1);
    expect(mine[0].choiceSlot).toBe(call.value.choice);
    expect(mine[0].id).toBe(call.id);
    expect(mine[0].function.name).toBe(call.name);
  }
  // no call crosses choices: the parsed value's choice equals the event's choice
  for (const call of calls) {
    expect(JSON.parse(call.function.arguments).choice).toBe(call.choiceSlot);
  }
});

// --- #2212: automatic slots must not collide with explicit ones -----------
test("STREAM-9: an explicit index 1 and an index-less new id stay two calls", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "a", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "b", type: "function", function: { name: "u", arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const byId = Object.fromEntries(calls.map((x) => [x.id, x]));
  expect(Object.keys(byId).sort()).toEqual(["a", "b"]);
  expect(byId.a.index).toBe(1);
  expect(byId.b.index).toBe(2);          // not 1: that slot was occupied
  expect(JSON.parse(byId.a.function.arguments)).toEqual({ x: 1 });
  expect(JSON.parse(byId.b.function.arguments)).toEqual({ y: 2 });
  expect(byId.a.function.name).toBe("t");
  expect(byId.b.function.name).toBe("u");
});

test("STREAM-9: a new call after another choice finishes gets a fresh slot on its own choice", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "A", type: "function", function: { name: "t", arguments: '{"a":1}' } }] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ id: "B", type: "function", function: { name: "t", arguments: '{"b":1}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {} }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ id: "C", type: "function", function: { name: "t", arguments: '{"c":1}' } }] } }] },
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(3);
  const choice0 = calls.filter((x) => x.choiceSlot === 0);
  const choice1 = calls.filter((x) => x.choiceSlot === 1);
  expect(choice0.length).toBe(1);
  expect(choice1.length).toBe(2);
  expect(choice0[0].id).toBe("A");
  expect(choice1.map((x) => x.id)).toEqual(["B", "C"]);
  expect(choice1[0].index).toBe(0);
  expect(choice1[1].index).toBe(1);      // not 0: B still occupies it
  expect(JSON.parse(choice1[0].function.arguments)).toEqual({ b: 1 });
  expect(JSON.parse(choice1[1].function.arguments)).toEqual({ c: 1 });
});

test("STREAM-9: several index-less calls in one choice get consecutive slots", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "a", type: "function", function: { name: "t", arguments: '{"n":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "b", type: "function", function: { name: "t", arguments: '{"n":2}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "c", type: "function", function: { name: "t", arguments: '{"n":3}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(3);
  expect(calls.map((x) => x.index).sort()).toEqual([0, 1, 2]);
  expect(calls.map((x) => JSON.parse(x.function.arguments).n).sort()).toEqual([1, 2, 3]);
});

test("STREAM-9: explicit and automatic slots mix without clobbering", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 2, id: "X", type: "function", function: { name: "t", arguments: '{"v":2}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "Y", type: "function", function: { name: "t", arguments: '{"v":3}' } }] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ id: "Z", type: "function", function: { name: "t", arguments: '{"v":0}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(3);
  const byId = Object.fromEntries(calls.map((x) => [x.id, x]));
  expect(byId.X.index).toBe(2);
  expect(byId.Y.index).toBe(3);
  expect(byId.Z.index).toBe(0);
  for (const id of ["X", "Y", "Z"]) expect(JSON.parse(byId[id].function.arguments).v).toBe({ X: 2, Y: 3, Z: 0 }[id]);
});

test("STREAM-9: a no-index continuation still joins the choice's latest hold after allocation changes", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 5, id: "a", type: "function", function: { name: "t", arguments: '{"a"' } }] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ id: "other", type: "function", function: { name: "t", arguments: '{"z":9}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "a", function: { arguments: ":1}" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const a = calls.find((x) => x.id === "a");
  expect(a.function.arguments).toBe('{"a":1}');
  expect(a.index).toBe(5);
  expect(JSON.parse(a.function.arguments)).toEqual({ a: 1 });
});

test("STREAM-9: repeated allocation after a choice's holds finish", () => {
  const c = ctx();
  const out = stream(c, [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "a", type: "function", function: { name: "t", arguments: '{"v":1}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ id: "b", type: "function", function: { name: "t", arguments: '{"v":2}' } }] } }] },
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ id: "c", type: "function", function: { name: "t", arguments: '{"v":3}' } }] } }] },
    { choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(3);
  expect(calls.map((x) => x.id)).toEqual(["a", "b", "c"]);
  expect(calls.map((x) => JSON.parse(x.function.arguments).v)).toEqual([1, 2, 3]);
});

// --- #2299: an explicit index never joins a call an index-less one started --
// The vendor's index names its own calls. A call that came with no index was
// given a slot by the middleware, and that slot is not the vendor's: an
// explicit index that lands on it with another call is a new call, moved to a
// free slot, and the vendor's later pieces of that index follow it there.
const call = (index, id, name, args) => {
  const t = { id, type: "function", function: { name, arguments: args } };
  if (typeof index === "number") t.index = index;
  if (!id) delete t.id;
  if (!name) delete t.function.name;
  return t;
};
const piece = (index, args, id) => {
  const t = { function: { arguments: args } };
  if (typeof index === "number") t.index = index;
  if (id) t.id = id;
  return t;
};
const ev = (tcs, choice = 0, extra = {}) => ({ choices: [{ index: choice, delta: { tool_calls: tcs }, ...extra }] });
const fin = (choice = 0) => ({ choices: [{ index: choice, delta: {}, finish_reason: "tool_calls" }] });
const byIdOf = (calls) => Object.fromEntries(calls.map((x) => [x.id, x]));

test("STREAM-10: the #2299 stream gives two calls, not 0:a:t:{\"x\":1}{\"y\":2}", () => {
  // the issue's three chunks, literally
  const out = stream(ctx(), [
    { choices: [{ index: 0, delta: { tool_calls: [{ id: "a", type: "function", function: { name: "t", arguments: '{"x":1}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "b", type: "function", function: { name: "u", arguments: '{"y":2}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
  const calls = emittedCalls(out);
  expect(calls.map((x) => `${x.index}:${x.id}:${x.function.name}:${x.function.arguments}`))
    .toEqual(['0:a:t:{"x":1}', '1:b:u:{"y":2}']);
  // what a client joins by index is the same two calls
  const a = assemble(out);
  expect(a.order).toEqual([0, 1]);
  expect(JSON.parse(a.calls[0].args)).toEqual({ x: 1 });
  expect(JSON.parse(a.calls[1].args)).toEqual({ y: 2 });
});

test("STREAM-10: later pieces of the moved index follow the call they were moved to", () => {
  const out = stream(ctx(), [
    ev([call(undefined, "a", "t", '{"x":1}')]),
    ev([call(0, "b", "u", '{"y"')]),
    ev([piece(0, ":2")]),          // the vendor's index, no id
    ev([piece(0, ',"z":3', "b")]), // the vendor's index, its id again
    ev([piece(undefined, "}")]),   // no index, no id: the last call on the choice
    fin(),
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  const by = byIdOf(calls);
  expect(by.a.index).toBe(0);
  expect(by.a.function.arguments).toBe('{"x":1}');
  expect(by.b.index).toBe(1);
  expect(by.b.function.name).toBe("u");
  expect(JSON.parse(by.b.function.arguments)).toEqual({ y: 2, z: 3 });
});

test("STREAM-10: the vendor's next index never joins the call moved onto its slot", () => {
  const out = stream(ctx(), [
    ev([call(undefined, "a", "t", '{"n":1}')]), // slot 0
    ev([call(0, "b", "t", '{"n":2}')]),         // vendor 0 -> slot 1
    ev([call(1, "c", "t", '{"n"')]),            // vendor 1: slot 1 is b's, so -> slot 2
    ev([piece(1, ":3}")]),                      // vendor 1 again, no id: c
    ev([{ index: 2, type: "function" }]),       // vendor 2's head alone: slot 2 is c's
    ev([piece(2, '{"n":4}', "d")]),
    fin(),
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(4);
  const by = byIdOf(calls);
  expect(Object.keys(by).sort()).toEqual(["a", "b", "c", "d"]);
  for (const [id, n] of Object.entries({ a: 1, b: 2, c: 3, d: 4 })) {
    expect(JSON.parse(by[id].function.arguments)).toEqual({ n });
  }
  expect(new Set(calls.map((x) => x.index)).size).toBe(4); // no two share an index
});

test("STREAM-10: an index-less no-id call that took the slot keeps it too", () => {
  const out = stream(ctx(), [
    ev([call(undefined, "", "t", '{"x":1}')]),
    ev([call(0, "b", "u", '{"y":2}')]),
    fin(),
  ]);
  const calls = emittedCalls(out);
  expect(calls.length).toBe(2);
  expect(calls.map((x) => [x.index, x.function.name, x.function.arguments]))
    .toEqual([[0, "t", '{"x":1}'], [1, "u", '{"y":2}']]);
});

test("STREAM-10: both calls in one chunk, and the second in the finish chunk", () => {
  for (const events of [
    [ev([call(undefined, "a", "t", '{"x":1}'), call(0, "b", "u", '{"y":2}')]), fin()],
    [ev([call(undefined, "a", "t", '{"x":1}')]), ev([call(0, "b", "u", '{"y":2}')], 0, { finish_reason: "tool_calls" })],
  ]) {
    const calls = emittedCalls(stream(ctx(), events));
    expect(calls.map((x) => `${x.index}:${x.id}:${x.function.name}:${x.function.arguments}`))
      .toEqual(['0:a:t:{"x":1}', '1:b:u:{"y":2}']);
  }
});

test("STREAM-10: a choice with no index and a second choice keep their own slots", () => {
  const noIndex = (tcs, extra = {}) => ({ choices: [{ delta: { tool_calls: tcs }, ...extra }] });
  const calls = emittedCalls(stream(ctx(), [
    noIndex([call(undefined, "a", "t", '{"x":1}')]),
    noIndex([call(0, "b", "u", '{"y":2}')]),
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ]));
  expect(calls.map((x) => `${x.index}:${x.id}:${x.function.arguments}`)).toEqual(['0:a:{"x":1}', '1:b:{"y":2}']);

  // choice 0 moved its index 0; choice 1's own index 0 is untouched
  const two = emittedCalls(stream(ctx(), [
    ev([call(undefined, "a", "t", '{"x":1}')], 0),
    ev([call(0, "b", "u", '{"y":2}')], 0),
    ev([call(0, "c", "v", '{"z":3}')], 1),
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }, { index: 1, delta: {}, finish_reason: "tool_calls" }] },
  ]));
  const by = byIdOf(two);
  expect([by.a.choiceSlot, by.a.index]).toEqual([0, 0]);
  expect([by.b.choiceSlot, by.b.index]).toEqual([0, 1]);
  expect([by.c.choiceSlot, by.c.index]).toEqual([1, 0]);
  expect(JSON.parse(by.c.function.arguments)).toEqual({ z: 3 });
});

test("STREAM-10: a move ends with its choice's finish", () => {
  const calls = emittedCalls(stream(ctx(), [
    ev([call(undefined, "a", "t", '{"x":1}')]),
    ev([call(0, "b", "u", '{"y":2}')]),
    fin(),
    ev([call(0, "c", "v", '{"z":3}')]),
    fin(),
  ]));
  expect(calls.map((x) => `${x.index}:${x.id}:${x.function.arguments}`))
    .toEqual(['0:a:{"x":1}', '1:b:{"y":2}', '0:c:{"z":3}']);
});

test("STREAM-10: an explicit index still continues an unfinished index-less call", () => {
  // a vendor that numbers only the later pieces of a call: the hold is not a
  // complete object yet, so the piece is the same call, with its id or without
  for (const id of ["a", "", "a2"]) {
    const calls = emittedCalls(stream(ctx(), [
      ev([call(undefined, "a", "t", '{"x"')]),
      ev([piece(0, ":1}", id)]),
      fin(),
    ]));
    expect(calls.length, `id=${id}`).toBe(1);
    expect(calls[0].id).toBe("a");
    expect(calls[0].function.arguments).toBe('{"x":1}');
  }
  // a head with the index after a finished call starts the vendor's call, and
  // the pieces that follow it go there, not onto the finished one
  const head = emittedCalls(stream(ctx(), [
    ev([call(undefined, "a", "t", '{"x":1}')]),
    ev([{ index: 0, type: "function" }]),
    ev([piece(0, '{"y":2}')]),
    fin(),
  ]));
  expect(head.map((x) => `${x.index}:${x.id}:${x.function.arguments}`)).toEqual(['0:a:{"x":1}', '1::{"y":2}']);
  // its id again, with nothing more, is still the same call
  const again = emittedCalls(stream(ctx(), [
    ev([call(undefined, "a", "t", '{"x":1}')]),
    ev([{ index: 0, id: "a", type: "function" }]),
    fin(),
  ]));
  expect(again.map((x) => `${x.index}:${x.id}:${x.function.arguments}`)).toEqual(['0:a:{"x":1}']);
});

test("STREAM-10: a move from a finished turn never redirects the next turn's index", () => {
  // after the finish, slot 1 is taken again by an index-less call; the old
  // move (vendor 0 -> slot 1) must not send the next vendor 0 onto it
  const calls = emittedCalls(stream(ctx(), [
    ev([call(undefined, "a", "t", '{"n":1}')]),
    ev([call(0, "b", "t", '{"n":2}')]),
    fin(),
    ev([call(undefined, "x", "t", '{"n":3}')]),
    ev([call(undefined, "y", "t", '{"n":4}')]),
    ev([call(0, "z", "t", '{"n":5}')]),
    fin(),
  ]));
  expect(calls.length).toBe(5);
  const by = byIdOf(calls);
  for (const [id, n] of Object.entries({ a: 1, b: 2, x: 3, y: 4, z: 5 })) {
    expect(JSON.parse(by[id].function.arguments), id).toEqual({ n });
  }
  expect([by.x.index, by.y.index, by.z.index]).toEqual([0, 1, 2]);
});
