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
//     ctx.state (keyed by choice index and tool index; id/name kept from the
//     first fragment). Only the tool_calls are taken out of the delta; the
//     chunk's content, reasoning_content and role still go to the client,
//     and the chunk's own fields (usage, id, model) go with it;
//   - every other chunk passes through untouched;
//   - when a chunk carrying finish_reason arrives, that choice's held
//     fragments are joined and parsed. Valid JSON is emitted as it was
//     joined. Invalid JSON goes through a conservative repair (bare keys and
//     bare values get quoted, except values that are exactly a JSON literal
//     or number; trailing commas dropped; control chars and invalid escapes
//     inside strings fixed) and the repaired form is emitted with the
//     ORIGINAL finish_reason and the rest of its delta preserved. If even the
//     repaired form is not an object, the fragments are emitted as they
//     came — the client sees the same failure it would have seen without
//     this middleware, never a lie;
//   - a stream cut before finish_reason, or one that ends at [DONE] with no
//     finish_reason, leaves the fragments held: magpie has no end-of-stream
//     hook (the client loses a call it could not have parsed anyway).
//
// One emitted chunk carries each finished choice's held calls in that
// choice's delta.tool_calls array; clients merge fragments by index, so one
// whole-argument fragment per call is exactly what a well-behaved vendor
// would have sent. A fragment with no index and no id continues the last
// held call on its choice; a fragment that repeats a call's id continues
// that call even when it carries no index. A fragment with an explicit
// index that lands on a slot an index-less call was given, once that call is
// a complete object and the fragment does not repeat its id, is the vendor's
// own new call: it moves to a free slot, and the vendor's later pieces of that
// index follow it there (plugins#2299).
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
    const heldSlots = new Map(); // choiceKey -> Set(slot indexes taken over)
    const takenSlots = new Map();
    for (const ch of choices) {
      if (!ch || !ch.delta) continue;
      const calls = ch.delta.tool_calls;
      if (Array.isArray(calls)) {
        const taken = new Set();
        calls.forEach((tc, i) => {
          if (holdFragment(ctx, ch, tc)) { taken.add(i); holdSeen = true; }
        });
        if (taken.size) { heldSlots.set(choiceKey(ch), taken); takenSlots.set(choiceKey(ch), taken); }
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
        const taken = heldSlots.get(choiceKey(ch));
        if (!taken) return ch;              // nothing taken over on this choice
        const d = { ...ch.delta };
        const rest = d.tool_calls.filter((_v, i) => !taken.has(i));
        if (rest.length) d.tool_calls = rest;
        else delete d.tool_calls;
        if (Object.keys(d).length > 0) kept = true;
        return { ...ch, delta: d };
      });
      // An event that carried only fragments still carries its own fields
      // (usage among them), so it goes on with an empty delta.
      return kept || hasOwnFields(ev) ? out : null;
    }
    if (!finishSeen) return;                        // nothing of ours

    // The finish event: flush every held call, repaired, attached to the
    // choice whose stream carried it (matched by choiceKey), so two
    // choices with the same tool_calls.index never merge, and a choice
    // that did not finish keeps nothing.
    const heldBy = new Map(); // choiceKey -> [held, ...]
    for (const ck of ctx.state.holdOrder || []) {
      const key = ck.slice(0, ck.lastIndexOf('|'));
      const list = heldBy.get(key);
      if (list) list.push(ctx.state.hold[ck]);
      else heldBy.set(key, [ctx.state.hold[ck]]);
    }
    // Flush only the choices that finished in this event. Other choices'
    // held calls must survive to their own finish — clearing the whole
    // hold here would silently drop a call whose finish comes later.
    const finishing = new Set();
    for (const ch of choices) if (ch && typeof ch.finish_reason === 'string' && ch.finish_reason !== '') {
      finishing.add(choiceKey(ch));
    }
    for (const ck of ctx.state.holdOrder || []) {
      if (finishing.has(ck.slice(0, ck.lastIndexOf('|')))) delete ctx.state.hold[ck];
    }
    // A finished choice's moved indexes end with its calls: the vendor's next
    // index 0 on that choice is a new call at its own slot.
    for (const mk in ctx.state.moved || {}) {
      if (finishing.has(mk.slice(0, mk.lastIndexOf('|')))) delete ctx.state.moved[mk];
    }
    ctx.state.holdOrder = (ctx.state.holdOrder || []).filter((ck) => ctx.state.hold[ck]);
    const out = {};
    for (const k in ev) if (k !== 'choices') out[k] = ev[k];
    out.choices = choices.map((ch) => {
      if (!ch) return ch;
      const finished = typeof ch.finish_reason === 'string' && ch.finish_reason !== '';
      const key = choiceKey(ch);
      const taker = takenSlots.get(key); // indexes taken over in THIS event
      const list = heldBy.get(key);
      // The finish branch must keep elements this event did not take over:
      // an invalid element (null, 5, {}) arriving with finish_reason stays
      // in the delta; only the taken-over slots are replaced by the whole
      // repaired call.
      const rest = Array.isArray(ch.delta && ch.delta.tool_calls)
        ? ch.delta.tool_calls.filter((_v, i) => !(taker && taker.has(i)))
        : undefined;
      if (!list) {
        if (rest === undefined) return ch;           // nothing taken, nothing to strip
        const d = { ...(ch.delta || {}) };
        if (rest.length) d.tool_calls = rest;
        else delete d.tool_calls;
        return { ...ch, delta: d };
      }
      // a placeholder hold (index/type only, never completed) emits nothing —
      // fabricating an empty-name call would invent one the vendor never sent
      const calls = list.filter((h) => h.frags.length > 0 || h.id || h.name).map((h) => ({
        index: h.index,
        id: h.id,
        type: 'function',
        function: { name: h.name, arguments: repairedArgs(h.frags.join('')) },
      }));
      const d = { ...(ch.delta || {}) };
      if (rest === undefined) {
        d.tool_calls = finished ? calls : undefined;
        if (!finished) delete d.tool_calls;
      } else if (rest.length) {
        d.tool_calls = finished ? [...rest, ...calls] : rest;
      } else {
        d.tool_calls = finished ? calls : undefined;
      }
      if (d.tool_calls === undefined) delete d.tool_calls;
      return { ...ch, delta: d };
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

// choiceKey names the choice a fragment belongs to: its own index when it
// has one, one shared key when it does not (rare; a choice-less delta is
// not a well-formed completion chunk either way).
function choiceKey(ch) {
  return typeof ch.index === 'number' ? 'c' + ch.index : 'c';
}

// nextChoiceSlot returns a slot no open hold on this choice uses. The global
// hold count is not an allocator: it shrinks when other choices finish, and it
// can name a slot an explicit tool_calls.index already took on this choice
// (plugins#2212). One past the highest slot held here keeps every choice's
// allocation independent and never reuses a still-open slot.
function nextChoiceSlot(st, choice) {
  let next = 0;
  for (const k of st.holdOrder || []) {
    const key = String(k);
    if (key.slice(0, key.lastIndexOf('|')) !== choice) continue;
    const slot = Number(key.slice(key.indexOf('|') + 1));
    if (Number.isFinite(slot) && slot >= next) next = slot + 1;
  }
  return next;
}

// explicitSlot returns the slot a fragment with an explicit tool_calls.index
// is held in. The slot is the vendor's index unless that slot is held by a
// different call: one that came with no index and was given the slot here, or
// one whose own index was moved onto it. Then the vendor's call is moved to a
// free slot on its choice, and st.moved sends that index's later pieces after
// it (plugins#2299). Two pieces with the same explicit index are one call, as
// before: the vendor's own numbering is not second-guessed.
function explicitSlot(st, choice, tc) {
  const vendor = tc.index;
  const mk = choice + '|' + vendor;
  if (!st.moved) st.moved = {};
  if (Object.prototype.hasOwnProperty.call(st.moved, mk)) {
    const slot = st.moved[mk];
    if (st.hold[choice + '|' + slot]) return slot;
    delete st.moved[mk];
  }
  const h = st.hold[mk]; // the hold at slot `vendor` on this choice
  if (!h || h.vendor === vendor) return vendor;
  if (h.vendor === undefined) {
    // An index-less call holds the slot. A vendor that numbers only the later
    // pieces of a call continues it: the piece joins while the call is still
    // an incomplete object, or when it repeats the call's id and adds nothing.
    // Once the call is complete, a piece with another id (or none), a name or
    // argument text starts the vendor's own call (the same completeness rule
    // as a reused id below).
    const f = tc.function;
    const fragName = f && typeof f === 'object' && typeof f.name === 'string' ? f.name : '';
    const fragArgs = f && typeof f === 'object' && typeof f.arguments === 'string' ? f.arguments : '';
    const sameId = typeof tc.id === 'string' && tc.id !== '' && tc.id === h.id;
    const starts = !sameId || fragArgs.trim() !== '' || (fragName !== '' && h.name !== '');
    if (!(starts && completeObject(h.frags.join('')))) {
      h.vendor = vendor; // from here on it is the vendor's call `vendor`
      return vendor;
    }
  }
  const slot = nextChoiceSlot(st, choice);
  st.moved[mk] = slot;
  return slot;
}

// Returns true when this fragment was taken over (held); false for
// elements the middleware cannot process (null, numbers, ...) — those stay
// in the event untouched rather than being silently stripped with the
// fragments beside them.
// A fragment is takeable only if it can actually form a tool call:
// a fragment object must have an arguments string (even empty is a
// legal "empty arguments" call) or carry an id/type/name so a later
// fragment can supply arguments. {} and {function:{arguments:42}} are
// NOT takeable — fabricating them would invent calls that never existed.
function holdFragment(ctx, ch, tc) {
  if (!tc || typeof tc !== 'object') return false;
  const f = tc.function;
  const args = f && typeof f === 'object' ? f.arguments : undefined;
  if (typeof args !== 'string') {
    // no arguments yet: takeable when it carries any identity a later
    // fragment can bind to — id, function name, tool index or type.
    // The first delta of a call is often just {index,type,id} (OpenAI)
    // or even {index}; refusing it would leak a raw head the client
    // then joins with the rebuilt call. {} and {function:{arguments:42}}
    // carry no identity and stay unholdable.
    if (!tc.id && !(f && typeof f.name === 'string' && f.name) &&
        typeof tc.index !== 'number' && typeof tc.type !== 'string') return false;
  }
  const st = ctx.state;
  if (!st.hold) { st.hold = {}; st.holdOrder = []; }
  // The hold is keyed by the choice that produced the fragment AND the
  // tool_calls index. Vendors number tool_calls per response, so two
  // choices emitting tool_calls.index 0 are two different calls; keying
  // by the tool index alone would merge or overwrite them. The choice key
  // is the choice's own index (stable across events even when a vendor
  // sends one choice per event); a choice with no index shares one key.
  // A fragment with no index and no id continues the last held call on
  // this choice, if one is open: a vendor that sends index only on the
  // first fragment would otherwise split one call in two. A fragment that
  // repeats a call's id and carries no index continues that call too.
  let idx;
  if (typeof tc.index === 'number') {
    idx = explicitSlot(st, choiceKey(ch), tc);
  } else if (!tc.id) {
    // A fragment with no index and no id continues the last held call ON THIS
    // CHOICE, not the last one globally: holdOrder mixes choices, and taking
    // the array's last entry would continue a different choice's call (with
    // a different tool index) when choices interleave. Find this choice's
    // own last key walking backwards.
    const key0 = choiceKey(ch);
    let lastKey = '';
    for (let i = st.holdOrder.length - 1; i >= 0; i--) {
      const k = String(st.holdOrder[i]);
      if (k.slice(0, k.lastIndexOf('|')) === key0) { lastKey = k; break; }
    }
    const lastIdx = lastKey.slice(lastKey.indexOf('|') + 1);
    idx = lastIdx !== '' ? Number(lastIdx) : nextChoiceSlot(st, key0);
  } else {
    // A fragment with an id but no index. The same call may be streaming its
    // arguments in pieces and repeat its id on every piece (a vendor that
    // sends index once, or not at all): look for an open hold on THIS choice
    // that already carries this id and continue that call. An id we have
    // not seen starts a new call, so two parallel calls that arrive without
    // an index stay apart.
    const key0 = choiceKey(ch);
    let sameId = '';
    for (let i = st.holdOrder.length - 1; i >= 0; i--) {
      const k = String(st.holdOrder[i]);
      if (k.slice(0, k.lastIndexOf('|')) !== key0) continue;
      const h = st.hold[k];
      if (!h || !h.id || h.id !== tc.id) continue;
      // Some relays reuse one id for several calls. A hold whose joined
      // arguments are already a complete object is closed: a piece carrying a
      // non-whitespace argument run — or a named piece — can never extend that
      // object into valid JSON, so it starts a new call. An unnamed piece with
      // no arguments (or only whitespace) still joins; a normal continuation
      // of an incomplete object joins because the hold is not complete yet.
      // Complete here uses the same repair the emitter applies, so a call
      // whose arguments are only valid after repair still counts as complete.
      const fragName = f && typeof f.name === 'string' ? f.name : '';
      const fragArgs = f && typeof f.arguments === 'string' ? f.arguments : '';
      if (((fragName && h.name) || fragArgs.trim()) && completeObject(h.frags.join(''))) break;
      sameId = k;
      break;
    }
    idx = sameId !== '' ? Number(sameId.slice(sameId.indexOf('|') + 1)) : nextChoiceSlot(st, key0);
  }
  const key = choiceKey(ch) + '|' + idx;
  let h = st.hold[key];
  if (!h) {
    // vendor is the tool_calls.index the vendor gave this call, undefined
    // for a call that came without one and was given a slot here.
    h = { index: idx, id: '', name: '', frags: [], vendor: typeof tc.index === 'number' ? tc.index : undefined };
    st.hold[key] = h;
    st.holdOrder.push(key);
  }
  if (!h.id && typeof tc.id === 'string' && tc.id) h.id = tc.id;
  if (!h.name && tc.function && typeof tc.function.name === 'string' && tc.function.name) {
    h.name = tc.function.name;
  }
  const a = tc.function && tc.function.arguments;
  if (typeof a === 'string' && a.length > 0) h.frags.push(a);
  return true;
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

// completeObject tells whether a joined arguments run already is a complete
// JSON object under the same repair repairedArgs would apply at emission. It
// is used only where "is this call finished?" decides whether a repeated-id
// piece starts a new call. A run that repairJsonLoose cannot close (an
// unterminated string or brace, a bare prefix) stays incomplete; an object
// whose bare keys/values are fixable counts as complete, because the emitter
// would send exactly that repaired object.
function completeObject(s) {
  if (!s || !s.trim()) return false;
  return parsesAsObject(s) || parsesAsObject(repairJsonLoose(s));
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
