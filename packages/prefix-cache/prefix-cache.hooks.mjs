// Magpie Responses hook. Only routing keys and digests survive the request.
const ttl = 15 * 60_000
const capacity = 4096

function touch(map, id, value) {
  map.delete(id)
  if (map.size >= capacity) map.delete(map.keys().next().value)
  map.set(id, value)
}

function fingerprint(text) {
  return `${Bun.hash.xxHash3(text)}:${Bun.hash.wyhash(text)}`
}

// Ignore only top-level transport metadata. Tool call IDs and payloads are semantic.
function encode(item) {
  const { id, status, ...rest } = item
  if (typeof rest.role === 'string' && Object.keys(rest).length === 2) {
    const content = rest.content
    if (typeof content === 'string') return JSON.stringify(rest.role) + ':' + content
    if (Array.isArray(content) && content.length === 1) {
      const block = content[0]
      if (typeof block?.text === 'string' && typeof block.type === 'string' && Object.keys(block).length === 2) {
        return JSON.stringify([rest.role, block.type]) + ':' + block.text
      }
    }
  }
  return JSON.stringify(rest)
}

// Codex can send project instructions as a user message before the real task.
function isTask(item) {
  if (item.role !== 'user') return false
  const text = typeof item.content === 'string' ? item.content : item.content?.[0]?.text
  return !/^(?:# [^\n]{1,128} instructions for |<environment_context>|<subagent_notification>)/i.test(text?.slice?.(0, 160) ?? '')
}

function anchors(body, scope, hash) {
  const parts = [], exact = [], history = []
  let user = false, reply = false, chars = 0, config
  let longUser = false, shortReply = false, size = 0
  for (const item of body.input) {
    if (!item || typeof item !== 'object') break
    const part = encode(item)
    parts.push(`${part.length}:`, part)
    size += part.length
    const answer = item.role === 'assistant' || item.type === 'function_call' || item.type === 'custom_tool_call'
    const task = isTask(item)
    if (task) user = true
    if (user && answer) reply = true
    if (task || (user && answer)) chars += part.length
    const deep = reply && chars >= 512 && size >= 16384
    if (!reply && !longUser && chars >= 2048) longUser = true
    else if (reply && !shortReply && chars >= 512) shortReply = true
    else if (!deep) continue
    config ??= hash(JSON.stringify([body.instructions, body.tools]))
    const digest = hash(parts.join(''))
    exact.unshift(`${scope}:full:${config}:${digest}`)
    // A changed MCP configuration can still use a route with matching dialogue.
    if (reply) history.unshift(`${scope}:history:${digest}`)
    if (deep) break
  }
  return [...exact, ...history]
}

export function createHook(hash = fingerprint, clock = Date.now) {
  const sessions = new Map(), prefixes = new Map()
  return function onRequest(body, ctx) {
    const key = body?.prompt_cache_key
    if (ctx.protocol !== 'responses' || typeof key !== 'string' || !key || key.length > 128 || !body.model) return
    const now = clock()
    const caller = ctx.caller
    const identity = caller && typeof caller === 'object' ? Object.keys(caller).sort().map(k => [k, caller[k]]) : caller
    const scope = JSON.stringify([ctx.origin, identity, ctx.agent, body.model])
    const session = scope + ':' + key
    let binding = sessions.get(session)
    const first = !binding || binding.until <= now
    if (first) binding = { key, indexes: [], until: 0 }

    // Only the first request can choose a route. Short starts can later publish
    // their own prefix for future forks, but never switch their existing key.
    if (!binding.indexes.length && !body.previous_response_id && Array.isArray(body.input)) {
      binding.indexes = anchors(body, scope, hash)
      if (first) {
        for (const index of binding.indexes) {
          const candidate = prefixes.get(index)
          if (candidate && candidate.until > now) {
            binding.key = candidate.key
            break
          }
        }
      }
    }
    binding.until = now + ttl
    touch(sessions, session, binding)
    for (const index of binding.indexes) {
      const owner = prefixes.get(index)
      if (!owner || owner.until <= now || owner.key === binding.key) touch(prefixes, index, binding)
    }
    if (binding.key !== key) return { ...body, prompt_cache_key: binding.key }
  }
}

export const onRequest = createHook()
