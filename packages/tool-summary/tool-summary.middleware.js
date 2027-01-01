// Restore a missing toolSummary on OpenAI Chat tool calls when the caller's
// schema requires it (e.g. Antigravity's run_command) and an upstream relay drops it.

function requiresSummary(params) {
  return Boolean(
    params && typeof params === "object" && !Array.isArray(params) &&
    params.properties && typeof params.properties === "object" &&
    Object.prototype.hasOwnProperty.call(params.properties, "toolSummary") &&
    Array.isArray(params.required) && params.required.indexOf("toolSummary") !== -1
  );
}

function fallback(name) {
  return name === "run_command" || (typeof name === "string" && name.endsWith("_run_command"))
    ? "Run command"
    : (name || "Tool call");
}

function parseObj(s) {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (_) {
    return null;
  }
}

export function onRequest(body, ctx) {
  if (ctx?.options?.mode === "off" || !Array.isArray(body?.tools) || !ctx?.state) return;
  const req = {};
  let any = false;
  for (const t of body.tools) {
    const fn = t?.function;
    if (typeof fn?.name === "string" && fn.name && requiresSummary(fn.parameters)) {
      req[fn.name] = true;
      any = true;
    }
  }
  if (any) ctx.state.requiredTools = req;
}

export function onResponse(body, ctx) {
  const req = ctx?.state?.requiredTools;
  if (ctx?.options?.mode === "off" || !req || !Array.isArray(body?.choices)) return;
  let changed = false;
  for (const ch of body.choices) {
    for (const tc of ch?.message?.tool_calls || []) {
      const fn = tc?.function;
      if (!fn || !Object.prototype.hasOwnProperty.call(req, fn.name)) continue;
      const raw = typeof fn.arguments === "string" ? fn.arguments.trim() : "";
      const obj = raw === "" ? {} : parseObj(raw);
      if (obj && !Object.prototype.hasOwnProperty.call(obj, "toolSummary")) {
        obj.toolSummary = fallback(fn.name);
        fn.arguments = JSON.stringify(obj);
        changed = true;
      }
    }
  }
  return changed ? body : undefined;
}

export function onEvent(ev, ctx) {
  const req = ctx?.state?.requiredTools;
  if (ctx?.options?.mode === "off" || !req || !Array.isArray(ev?.choices)) return;
  const store = (ctx.state.calls ||= {});
  let changed = false;

  for (const ch of ev.choices) {
    if (!ch || typeof ch !== "object") continue;
    const ck = typeof ch.index === "number" ? "c" + ch.index : "c";
    for (const tc of ch.delta?.tool_calls || []) {
      if (!tc || typeof tc !== "object") continue;
      const idx = typeof tc.index === "number" ? tc.index : 0;
      const st = (store[ck + "|" + idx] ||= { index: idx, name: "", args: "", done: false });
      const fn = tc.function;
      if (typeof fn?.name === "string" && fn.name) st.name = fn.name;
      if (typeof fn?.arguments === "string") {
        st.args += fn.arguments;
        const trimmed = st.args.trim();
        if (!st.done && Object.prototype.hasOwnProperty.call(req, st.name) && trimmed.startsWith("{") && trimmed.endsWith("}")) {
          const obj = parseObj(trimmed);
          if (obj) {
            st.done = true;
            if (!Object.prototype.hasOwnProperty.call(obj, "toolSummary")) {
              const at = fn.arguments.lastIndexOf("}");
              if (at !== -1) {
                const extra = (Object.keys(obj).length ? "," : "") + '"toolSummary":' + JSON.stringify(fallback(st.name));
                fn.arguments = fn.arguments.slice(0, at) + extra + fn.arguments.slice(at);
                changed = true;
              }
            }
          }
        }
      }
    }
    if (typeof ch.finish_reason === "string" && ch.finish_reason !== "") {
      for (const k of Object.keys(store)) {
        if (!k.startsWith(ck + "|")) continue;
        const st = store[k];
        if (!st.done && Object.prototype.hasOwnProperty.call(req, st.name) && st.args.trim() === "") {
          const patch = JSON.stringify({ toolSummary: fallback(st.name) });
          ch.delta ||= {};
          ch.delta.tool_calls ||= [];
          ch.delta.tool_calls.push({ index: st.index, function: { arguments: patch } });
          changed = true;
        }
        delete store[k];
      }
    }
  }
  return changed ? ev : undefined;
}
