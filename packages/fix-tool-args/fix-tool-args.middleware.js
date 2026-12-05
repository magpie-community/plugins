// fix-tool-args.middleware.js — magpie gateway middleware
//
// Repairs tool-call arguments a vendor streams as invalid JSON, before the
// agent client parses them. A model that drops the quotes around a string
// value — e.g. xfyun spark-x2.6 streaming {"pattern":**/*fd86512e*} — dies
// in a strict client (pi-ai / DeepSeek Harness) with MALFORMED_RESPONSE and
// the whole turn is lost.
//
// Semantics (magpie internal/middleware/run.go, verified): onEvent receives
// the parsed JSON of one SSE data line. Return undefined to leave the event
// byte-for-byte as it was; return an object to replace the data line;
// return null to drop it. ctx.state is shared by the request's hooks. A
// throwing hook is logged and its input passes as it was (fail-open), so
// every path below also try/catches.
//
// What it does on an OpenAI chat stream:
//   - chunks whose delta carries tool_calls argument fragments are held in
//     ctx.state (per tool index; id/name kept from the first fragment).
//     Only the tool_calls are taken out of the delta; the chunk's content,
//     reasoning_content and role still go to the client, and the chunk's
//     own fields (usage, id, model) go with it;
//   - every other chunk passes through untouched;
//   - when the chunk carrying finish_reason arrives, all held fragments are
//     joined and parsed. Valid JSON is emitted as it was joined. Invalid
//     JSON goes through a conservative repair (bare keys and bare values
//     get quoted, except values that are exactly a JSON literal or number;
//     trailing commas dropped; control chars and invalid escapes inside
//     strings fixed) and the repaired form is emitted with the ORIGINAL
//     finish_reason and the rest of its delta preserved. If even the
//     repaired form is not an object, the fragments are emitted as they
//     came — the client sees the same failure it would have seen without
//     this middleware, never a lie;
//   - a stream cut before finish_reason, or one that ends at [DONE] with no
//     finish_reason, leaves the fragments held: magpie has no end-of-stream
//     hook (the client loses a call it could not have parsed anyway).
//
// One emitted chunk carries every held call in its delta.tool_calls array;
// clients merge fragments by index, so one whole-argument fragment per
// call is exactly what a well-behaved vendor would have sent. A fragment
// with no index and no id continues the last held call.
//
// mode option: "repair" (default) repairs; "off" passes everything.

export function onEvent(ev, ctx) {
  try {
    if (ctx.options && ctx.options.mode === 'off') return;
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return;
    const choices = ev.choices;
    if (!Array.isArray(choices)) return;

    let holdSeen = false;
    let finishSeen = false;
    for (const ch of choices) {
      if (!ch || !ch.delta) continue;
      const calls = ch.delta.tool_calls;
      if (Array.isArray(calls)) {
        for (const tc of calls) {
          holdFragment(ctx, tc);
          holdSeen = true;
        }
      }
      if (typeof ch.finish_reason === 'string' && ch.finish_reason !== '') {
        finishSeen = true;
      }
    }

    if (holdSeen && !finishSeen) {
      // Hold: strip tool_calls from the deltas but keep everything else
      // (content, reasoning_content, role) in the event, and keep the
      // event's own fields (usage, id, model) whatever its deltas hold.
      // The event is dropped only when it carried nothing but the
      // fragments it now holds.
      const out = {};
      for (const k in ev) if (k !== 'choices') out[k] = ev[k];
      let kept = false;
      out.choices = choices.map((ch) => {
        if (!ch || !ch.delta || !Array.isArray(ch.delta.tool_calls)) return ch;
        const d = { ...ch.delta };
        delete d.tool_calls;
        if (Object.keys(d).length > 0) kept = true;
        return { ...ch, delta: d };
      });
      // An event that carried only fragments still carries its own fields
      // (usage among them), so it goes on with an empty delta.
      return kept || hasOwnFields(ev) ? out : null;
    }
    if (!finishSeen) return;                        // nothing of ours

    // The finish chunk: flush every held call, repaired, in one chunk.
    const order = (ctx.state && ctx.state.holdOrder) || [];
    const held = [];
    for (const idx of order) {
      const h = ctx.state.hold[idx];
      if (h) held.push(h);
    }
    ctx.state.hold = {};
    ctx.state.holdOrder = [];
    if (held.length === 0) return;                  // finish without calls

    const calls = [];
    for (const h of held) {
      calls.push({
        index: h.index,
        id: h.id,
        type: 'function',
        function: { name: h.name, arguments: repairedArgs(h.frags.join('')) },
      });
    }

    // Rebuild the finish chunk: the choice that carried the fragments keeps
    // its finish_reason and its whole delta (content, reasoning_content,
    // role), now carrying the flushed calls at once. Every other choice
    // keeps its own fields and loses the fragments it carried, so no
    // unrepaired fragment goes out and no choice keeps a second copy.
    const out = {};
    for (const k in ev) {
      if (k !== 'choices') out[k] = ev[k];
    }
    let carrier = 0;
    for (let i = 0; i < choices.length; i++) {
      const ch = choices[i];
      if (ch && ch.delta && Array.isArray(ch.delta.tool_calls)) { carrier = i; break; }
    }
    out.choices = choices.map((ch, i) => {
      const base = ch || {};
      const d = { ...(base.delta || {}) };
      delete d.tool_calls;
      if (i === carrier) d.tool_calls = calls;
      return { ...base, delta: d };
    });
    return out;
  } catch (_) {
    return ev; // fail-open
  }
}

// hasOwnFields tells whether an event carries fields of its own beyond its
// choices — usage, id, model — that a client reads. A chunk that carried
// only tool_calls still carries those.
function hasOwnFields(ev) {
  for (const k in ev) {
    if (k === 'choices') continue;
    const v = ev[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue;
    return true;
  }
  return false;
}

function holdFragment(ctx, tc) {
  if (!tc || typeof tc !== 'object') return;
  const st = ctx.state;
  if (!st.hold) { st.hold = {}; st.holdOrder = []; }
  // A fragment with no index and no id continues the last held call, if
  // one is open: a vendor that sends index only on the first fragment
  // would otherwise split one call in two.
  let idx;
  if (typeof tc.index === 'number') {
    idx = tc.index;
  } else if (!tc.id && st.holdOrder.length > 0) {
    idx = st.holdOrder[st.holdOrder.length - 1];
  } else {
    idx = st.holdOrder.length;
  }
  let h = st.hold[idx];
  if (!h) {
    h = { index: idx, id: '', name: '', frags: [] };
    st.hold[idx] = h;
    st.holdOrder.push(idx);
  }
  if (!h.id && typeof tc.id === 'string' && tc.id) h.id = tc.id;
  if (!h.name && tc.function && typeof tc.function.name === 'string' && tc.function.name) {
    h.name = tc.function.name;
  }
  const a = tc.function && tc.function.arguments;
  if (typeof a === 'string' && a.length > 0) h.frags.push(a);
}

// repairedArgs returns the arguments string to emit: the join when it
// parses, else the repair when the repair parses, else the join as it came.
function repairedArgs(args) {
  if (!args || !args.trim()) return '{}';
  if (parsesAsObject(args)) return args;
  const r = repairJsonLoose(args);
  if (parsesAsObject(r)) return r;
  return args;
}

function parsesAsObject(s) {
  try {
    const v = JSON.parse(s);
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  } catch (_) { return false; }
}

// repairJsonLoose rewrites only what it can prove is broken. One pass,
// outside strings:
//   - a bare KEY (a run in an object's key slot that a ':' follows) is
//     quoted;
//   - a bare VALUE (a run in a value slot) is quoted up to the next
//     structural character — internal spaces and colons belong to it (a
//     dropped-quote path like C:/x y, a glob, a shell command). A run that
//     is exactly true/false/null or a JSON number is a legitimate value and
//     is left as it came, so a value that only starts like one (npm test,
//     test.js, 2026-12-03) is still quoted. A `,` or closing bracket still
//     ends the value: the run cannot be told apart from the next member's,
//     so a command that needs one (ls a, b) stays broken;
//   - a ',' directly before } or ] is dropped (trailing comma);
//   - a raw control character inside a string is escaped (the same fix
//     pi-ai's own repairJson applies client-side);
//   - a backslash before an invalid escape inside a string is doubled,
//     the way pi-ai's repairJson does it (D:\Work -> D:\\Work).
// An empty run invents nothing, and whatever comes out is parsed before
// use: genuinely broken input stays broken and is handed over unchanged.
function repairJsonLoose(s) {
  let out = '';
  let i = 0;
  const n = s.length;
  let inStr = false;
  const stack = []; // '{' or '['
  const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  const structural = ',}][{';
  while (i < n) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') {
        // pi-ai's repairJson doubles a backslash before an invalid escape
        // (D:\Work -> D:\\Work). Keep valid escapes, including \uXXXX.
        const next = s[i + 1];
        const valid = next !== undefined &&
          (next === '"' || next === '\\' || next === '/' || next === 'b' ||
           next === 'f' || next === 'n' || next === 'r' || next === 't' ||
           (next === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))));
        out += valid ? '\\' + next : '\\\\';
        i += valid ? 2 : 1;  // consume the escaped char only when it was valid
        continue;
      }
      if (c === '"') { inStr = false; out += c; i++; continue; }
      const code = c.charCodeAt(0);
      if (code < 0x20) {
        out += '\\u' + ('000' + code.toString(16)).slice(-4);
        i++;
        continue;
      }
      out += c; i++;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '{' || c === '[') { stack.push(c); out += c; i++; continue; }
    if (c === '}' || c === ']') { stack.pop(); out += c; i++; continue; }
    if (c === ':') { out += c; i++; continue; }
    // Whitespace after ':' is a separator, not the start of the value.
    // Falling through would make the run begin at the space and wrap the
    // separator, the quotes and the value into one string.
    if (isWs(c)) { out += c; i++; continue; }
    if (c === ',') {
      let k = i + 1;
      while (k < n && isWs(s[k])) k++;
      if (k < n && (s[k] === '}' || s[k] === ']')) { i++; continue; } // trailing comma
      out += c;
      i++;
      continue;
    }
    // A bare run may begin here. Which slot it sits in decides where it
    // ends: a key slot (an object, right after { or ,) ends at whitespace
    // or ':'; a value slot (after :, or anywhere in an array) ends at
    // , } ] { [ and keeps its internal whitespace — a shell command or a
    // Windows path with spaces is the common dropped-quote case.
    let p = out.length;
    while (p > 0 && isWs(out[p - 1])) p--;
    const prev = p > 0 ? out[p - 1] : '';
    const top = stack.length > 0 ? stack[stack.length - 1] : '';
    const keySlot = top === '{' && (prev === '{' || prev === ',');
    const valueSlot = prev === ':' || prev === '[' || (prev === ',' && top === '[');
    if (keySlot || valueSlot) {
      // A quoted string is the only thing already valid in either slot.
      // In a value slot a run that is exactly a JSON literal or number is
      // also legitimate; everything else is a bare key or a dropped-quote
      // value. Both are decided after the run is scanned, so a value that
      // merely starts with t/f/n/-/a digit is still repaired.
      if (s[i] !== '"') {
        let j = i;
        while (j < n && structural.indexOf(s[j]) < 0 &&
               !(keySlot && (isWs(s[j]) || s[j] === ':'))) j++;
        if (keySlot) {
          let k = j;
          while (k < n && isWs(s[k])) k++;
          if (k < n && s[k] === ':') {
            out += JSON.stringify(s.slice(i, j)); // bare key
            i = j;
            continue;
          }
        }
        let e = j;
        while (e > i && isWs(s[e - 1])) e--;
        const run = s.slice(i, e);
        if (run) {
          // A run that is exactly a JSON literal or number is a legal
          // value: keep it verbatim; anything else is a dropped-quote
          // value and gets quoted.
          const literal = run === 'true' || run === 'false' || run === 'null' ||
            /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(run);
          out += literal ? run : JSON.stringify(run);
          out += s.slice(e, j);
          i = j;
          continue;
        }
      }
    }
    out += c; i++;
  }
  return out;
}
