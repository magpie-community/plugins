import { createHash } from "node:crypto"
import { textOf } from "./tool-bridge.mjs"

export const SESSION_DEFAULTS = Object.freeze({
  ttlMs: 30 * 60 * 1000,
  max: 200,
})

const sha = (s) => createHash("sha256").update(s).digest("hex")
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim()

export function canonMessage(m) {
  if (!m) return ""
  if (m.role === "assistant") {
    const calls = (m.tool_calls || []).map((c) => `${c.id}:${c.function?.name ?? ""}`).join(",")
    return `assistant|${norm(textOf(m.content))}|${calls}`
  }
  if (m.role === "tool") return `tool|${m.tool_call_id ?? ""}|${norm(textOf(m.content))}`
  if (m.role === "function") return `function|${m.name ?? ""}|${norm(textOf(m.content))}`
  return `${m.role}|${norm(textOf(m.content))}`
}

export function replyMessage(text, calls) {
  return {
    role: "assistant",
    content: text,
    tool_calls: (calls || []).map((c) => ({ id: c.id, function: { name: c.name } })),
  }
}

export function sessionScope(license, systemText, tools) {
  return sha(`${sha(`comate-license:${license}`)}|${sha(norm(systemText))}|${sha(JSON.stringify(tools ?? []))}`)
}

export function chainHashes(scope, messages) {
  const hashes = [scope]
  for (const m of messages) {
    hashes.push(sha(`${hashes[hashes.length - 1]}\n${canonMessage(m)}`))
  }
  return hashes
}

export function extendHash(prevHash, message) {
  return sha(`${prevHash}\n${canonMessage(message)}`)
}

export function createSessionStore({
  ttlMs = SESSION_DEFAULTS.ttlMs,
  max = SESSION_DEFAULTS.max,
  now = () => Date.now(),
} = {}) {
  const map = new Map()
  const live = (key) => {
    const v = map.get(key)
    if (!v) return undefined
    if (now() - v.at > ttlMs) {
      map.delete(key)
      return undefined
    }
    return v
  }
  return {
    has: (key) => Boolean(live(key)),
    take(key) {
      const v = live(key)
      if (!v) return undefined
      map.delete(key)
      return v.entry
    },
    set(key, entry) {
      map.delete(key)
      map.set(key, { entry, at: now() })
      while (map.size > max) map.delete(map.keys().next().value)
    },
    get size() {
      return map.size
    },
    clear: () => map.clear(),
  }
}

export function findContinuation(store, hashes, convo) {
  for (let i = convo.length - 1; i >= 1; i--) {
    if (convo[i - 1]?.role !== "assistant") continue
    if (!store.has(hashes[i])) continue
    const delta = convo.slice(i)
    if (!delta.length || delta.some((m) => m.role !== "user" && m.role !== "tool" && m.role !== "function")) {
      return undefined
    }
    const entry = store.take(hashes[i])
    return entry ? { index: i, entry, delta } : undefined
  }
  return undefined
}

export function buildDelta(delta, pendingNative = {}, callNames = {}, carryResults = []) {
  const toolUseResults = [...(carryResults ?? [])]
  const lines = []
  let userText = ""
  for (const m of delta) {
    const text = textOf(m.content)
    if (m.role === "tool" && pendingNative[m.tool_call_id]) {
      const pending = pendingNative[m.tool_call_id]
      toolUseResults.push({
        id: m.tool_call_id,
        name: pending.name,
        success: true,
        params: pending.params ?? {},
        message: text,
      })
    } else if (m.role === "tool" || m.role === "function") {
      lines.push(
        `<tool_result id="${m.tool_call_id ?? ""}" name="${m.name || callNames[m.tool_call_id] || ""}">\n${text}\n</tool_result>`,
      )
    } else if (m.role === "user") {
      userText += (userText ? "\n\n" : "") + text
    }
  }
  if (!lines.length && !userText) {
    return { query: "", toolUseResults, isUserQuery: false }
  }
  const query = [
    lines.join("\n"),
    userText || (lines.length ? "Continue: use the tool results above to proceed." : ""),
  ]
    .filter(Boolean)
    .join("\n\n")
  return { query, toolUseResults, isUserQuery: true }
}
