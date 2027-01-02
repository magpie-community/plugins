// New API's 模型重定向 (a channel's model_mapping) as magpie gateway
// middleware: the model an agent asks for is sent as another, and the
// reply names the model the agent asked for again, so an agent that reads
// its model's name back (Claude Code does, for its context window) sees
// what it asked for.
//
//   {"mapping": {"fast": "deepseek-chat", "/^claude-(.*)$/": "glm-$1"}}
//
// Conditional rules run in order before the top-level mapping:
//
//   {"rules": [
//     {"conditions": [{"path": "protocol", "mode": "full", "value": "gemini"},
//                     {"path": "tools.*.googleSearch", "mode": "exists"}],
//      "mapping": {"/^gemini-4-.*$/": "gemini-2.5-flash"}}
//   ]}
//
// New API's own flat form, {"fast": "deepseek-chat"}, works too. A name
// maps on (a → b → c) until it maps to nothing more; a cycle stops where
// it would repeat. A key written /like this/ is a regular expression, and
// its value can use $1. "keep_upstream_name": true leaves the upstream
// model's name in replies.

export function onRequest(body, ctx) {
  // the gateway puts a Gemini request's model in its body too (the URL's
  // model, which it reads from there as for every other API)
  if (body.model === null || typeof body.model !== "string") return
  const o = ctx && ctx.options
  if (!o || typeof o !== "object") return
  const to = resolveTarget(body, ctx, o)
  if (to === body.model) return
  ctx.state.asked = body.model
  body.model = to
  return body
}

export function onEvent(ev, ctx) {
  const asked = ctx.state.asked
  if (!asked || ctx.options.keep_upstream_name) return
  if (ev.type === "message_start" && ev.message && typeof ev.message.model === "string") {
    ev.message.model = asked
    return ev
  }
  if (typeof ev.model === "string" && ev.model !== asked) {
    ev.model = asked
    return ev
  }
  if (ev.response && typeof ev.response.model === "string") {
    ev.response.model = asked
    return ev
  }
  // Gemini names it in modelVersion
  if (typeof ev.modelVersion === "string" && ev.modelVersion !== asked) {
    ev.modelVersion = asked
    return ev
  }
}

export function onResponse(body, ctx) {
  const asked = ctx.state.asked
  if (!asked || ctx.options.keep_upstream_name || ctx.status >= 400) return
  if (typeof body.model === "string") {
    body.model = asked
    return body
  }
  if (body.response && typeof body.response.model === "string") {
    body.response.model = asked
    return body
  }
  if (typeof body.modelVersion === "string" && body.modelVersion !== asked) {
    body.modelVersion = asked
    return body
  }
}

function resolveTarget(body, ctx, o) {
  const list = Array.isArray(o.rules) ? o.rules : []
  if (list.length) {
    const req = {
      model: ctx.model,
      original_model: ctx.model,
      upstream_model: ctx.model,
      request_path: ctx.path,
      protocol: ctx.protocol,
      agent: ctx.agent,
      stream: ctx.stream,
    }
    for (const rule of list) {
      if (!isObj(rule)) continue
      if (!when(body, req, rule.conditions, rule.logic || "AND")) continue
      const to = map(body.model, compileMapping(rule.mapping))
      if (to !== body.model) return to
    }
  }
  return map(body.model, fallbackMapping(o))
}

// fallbackMapping compiles top-level mapping, or New API's flat form when
// mapping is absent.
function fallbackMapping(o) {
  if (!isObj(o)) return { exact: {}, patterns: [] }
  if (isObj(o.mapping)) return compileMapping(o.mapping, false)
  return compileMapping(o, true)
}

function compileMapping(m, flat = false) {
  if (!isObj(m)) return { exact: {}, patterns: [] }
  const exact = {}
  const patterns = []
  for (const k of Object.keys(m)) {
    const v = m[k]
    if (typeof v !== "string" || !v) continue
    if (flat && (k === "keep_upstream_name" || k === "rules")) continue
    const re = /^\/(.+)\/([a-z]*)$/.exec(k)
    if (re) {
      try {
        patterns.push([new RegExp(re[1], re[2].replace("g", "")), v])
      } catch {
        // A key that will not compile is left out rather than thrown, so one
        // bad entry in the mapping cannot turn off every mapping.
      }
    } else exact[k] = v
  }
  return { exact, patterns }
}

function map(name, r) {
  const seen = [name]
  let cur = name
  for (let i = 0; i < 16; i++) {
    let next = Object.prototype.hasOwnProperty.call(r.exact, cur) ? r.exact[cur] : undefined
    if (next === undefined) {
      for (const [re, to] of r.patterns) {
        if (re.test(cur)) {
          next = cur.replace(re, to)
          break
        }
      }
    }
    if (next === undefined || next === cur || seen.includes(next)) return cur
    seen.push(next)
    cur = next
  }
  return cur
}

const MODES = new Set(["full", "prefix", "suffix", "contains", "gt", "gte", "lt", "lte", "exists"])

// conditions are a rule's, or null when any of them can't be read: such a
// rule never holds, since dropping the bad one would let the rule take
// requests it was written to leave alone.
function conditions(c) {
  if (c === undefined || c === null) return []
  if (isObj(c)) return Object.keys(c).map((k) => ({ path: k, mode: "full", value: c[k] }))
  if (!Array.isArray(c)) return null
  return c.every((x) => isObj(x) && MODES.has(modeOf(x))) ? c : null
}

function modeOf(c) {
  return String(c.mode || "full").toLowerCase()
}

// when says whether a rule's conditions hold: all of them by default (AND),
// or any with logic "OR". No conditions always hold.
function when(body, req, raw, logic) {
  const cs = conditions(raw)
  if (!cs) return false
  if (!cs.length) return true
  const hit = (c) => {
    const path = String(c.path ?? "")
    const mode = modeOf(c)
    if (mode === "exists") {
      const present = existsAt(body, path) || existsAt(req, path)
      return c.invert ? !present : present
    }
    let v = lookup(body, path)
    if (v === undefined) v = lookup(req, path)
    if (v === undefined) return !!c.pass_missing_key
    const r = compare(v, c.value, mode)
    return c.invert ? !r : r
  }
  return String(logic).toUpperCase() === "OR" ? cs.some(hit) : cs.every(hit)
}

function existsAt(root, path) {
  const keys = split(path)
  if (!keys.length) return false
  const ps = resolve(root, keys)
  return ps.some((p) => getAt(root, p) !== undefined)
}

function lookup(root, path) {
  const keys = split(path)
  if (!keys.length) return undefined
  const ps = resolve(root, keys)
  return ps.length === 1 ? getAt(root, ps[0]) : undefined
}

function compare(v, t, mode) {
  const s = (x) => (typeof x === "string" ? x : JSON.stringify(x))
  switch (mode) {
    case "full":
      if (v === null || t === null || typeof v !== typeof t) return v === t
      return typeof v === "object" ? JSON.stringify(v) === JSON.stringify(t) : v === t
    case "prefix": {
      if (t === undefined) return false
      const sv = s(v), st = s(t)
      return typeof sv === "string" && typeof st === "string" && sv.startsWith(st)
    }
    case "suffix": {
      if (t === undefined) return false
      const sv = s(v), st = s(t)
      return typeof sv === "string" && typeof st === "string" && sv.endsWith(st)
    }
    case "contains": {
      if (t === undefined) return false
      const sv = s(v), st = s(t)
      return typeof sv === "string" && typeof st === "string" && sv.includes(st)
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      if (typeof v !== "number" || typeof t !== "number") return false
      return mode === "gt" ? v > t : mode === "gte" ? v >= t : mode === "lt" ? v < t : v <= t
  }
  return false
}

// split is a gjson path's keys: "a.b\.c.0" is a, b.c, 0
function split(path) {
  path = String(path ?? "")
  if (!path) return []
  const out = []
  let cur = ""
  for (let i = 0; i < path.length; i++) {
    const c = path[i]
    if (c === "\\" && i + 1 < path.length) cur += path[++i]
    else if (c === ".") {
      out.push(cur)
      cur = ""
    } else cur += c
  }
  out.push(cur)
  return out
}

// resolve is the concrete paths keys stand for in root: "*" is each key or
// index there, "-1" an array's last.
function resolve(root, keys) {
  let paths = [[]]
  for (const k of keys) {
    const next = []
    for (const p of paths) {
      const node = getAt(root, p)
      if (k === "*") {
        if (Array.isArray(node)) node.forEach((_, i) => next.push(p.concat(i)))
        else if (isObj(node)) Object.keys(node).sort().forEach((key) => next.push(p.concat(key)))
      } else if (Array.isArray(node)) {
        let i = /^-?\d+$/.test(k) ? Number(k) : NaN
        if (i < 0) i += node.length
        if (i >= 0 && i < node.length) next.push(p.concat(i))
      } else if (node === undefined || isObj(node)) next.push(p.concat(k))
    }
    paths = next
  }
  return paths
}

function getAt(root, p) {
  let n = root
  for (const k of p) {
    if (n === null || typeof n !== "object") return undefined
    if (!Object.prototype.hasOwnProperty.call(n, k)) return undefined
    n = n[k]
  }
  return n
}

function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}
