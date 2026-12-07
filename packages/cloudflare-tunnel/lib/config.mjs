// cloudflared's configuration file, written from our state. Only the parts the
// plugin owns are emitted: the tunnel's credentials, its ingress rules and the
// origin defaults. `ingress validate` is the final judge of the result.
import { originToConfig } from "./schema.mjs"

function scalar(value) {
  if (value === null || value === undefined) return ""
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") return String(value)
  const s = String(value)
  if (s === "") return '""'
  // Quote anything YAML could misread: booleans, numbers, empty-ish, or text
  // with punctuation that starts another node.
  if (/^(?:true|false|yes|no|on|off|null|~|-?\d+(?:\.\d+)?)$/i.test(s) || /^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(s) || /[:#]\s|\s$|^$/.test(s)) {
    return JSON.stringify(s)
  }
  return s
}

function dumpValue(value, indent) {
  const pad = "  ".repeat(indent)
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]`
    return value
      .map((v) => {
        if (v !== null && typeof v === "object") {
          const inner = dumpValue(v, indent + 1)
          return `${pad}- ${inner.trimStart()}`
        }
        return `${pad}- ${scalar(v)}`
      })
      .join("\n")
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined)
    if (!keys.length) return `${pad}{}`
    return keys
      .map((k) => {
        const v = value[k]
        if (Array.isArray(v)) return `${pad}${k}:\n${dumpValue(v, indent + 1)}`
        if (v !== null && typeof v === "object") {
          const inner = dumpValue(v, indent + 1)
          return `${pad}${k}:\n${inner}`
        }
        return `${pad}${k}: ${scalar(v)}`
      })
      .join("\n")
  }
  return `${pad}${scalar(value)}`
}

export function toYaml(value) {
  return dumpValue(value, 0) + "\n"
}

// A local share (custom domain) becomes one ingress rule; the tunnel's own
// routes are the rest. The catch-all is always last and can be overridden by
// the user, but a config without one does not start.
export function buildIngress(tunnel, extraRules = []) {
  const rules = []
  for (const extra of Array.isArray(extraRules) ? extraRules : extraRules ? [extraRules] : []) {
    if (!extra || !extra.hostname) continue
    rules.push(extra)
  }
  for (const r of tunnel.routes || []) {
    if (r.enabled === false) continue
    const rule = { hostname: r.hostname }
    if (r.path) rule.path = r.path
    rule.service = r.service
    const origin = originToConfig(r.originRequest)
    if (Object.keys(origin).length) rule.originRequest = origin
    rules.push(rule)
  }
  const fallback = tunnel.catchAll || { service: "http_status:404" }
  // The user may have written their own catch-all; either way it goes last.
  rules.push(fallback)
  return rules
}

export function buildTunnelConfig({ tunnel, credentialsFile, ingress, originRequest }) {
  const doc = {
    tunnel: tunnel.id || tunnel.name,
    "credentials-file": credentialsFile
  }
  const origin = originToConfig(originRequest || tunnel.originRequest)
  if (Object.keys(origin).length) doc["originRequest"] = origin
  doc.ingress = ingress
  return toYaml(doc)
}
