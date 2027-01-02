// src/body-shrink.mjs —— 把 OpenAI 聊天请求体压到 Meoo 网关的 1 MiB 硬上限内
//
// 为什么需要它：Meoo 的 OpenAI 兼容网关对单个请求体有 1 MiB 硬上限。长会话
// 带上历史图片、大段工具输出或大 schema（例如 Playwright MCP）后，序列化轻轻
// 松松超过这个数，上游直接 413 —— 而 magpie 只会看到「请求失败」，用户很难
// 把原因和请求体大小联系起来。
//
// 设计要点：
//   · 只动 messages，不动 tools / 其它字段 —— 工具定义丢了 function calling 就废；
//   · 破坏性从小到大逐级尝试，每步达标就停；
//   · 按 UTF-8 字节精确裁剪，不切开码点（中文 3 字节、emoji 4 字节）；
//   · 保留开头的 system 与最后一条用户消息，assistant 的 tool_calls 与 tool
//     结果成对删除，不留下没有主人的 tool 消息。
//
// 思路与分级策略来自 Fish-under-sea/opencode-meoo-auth（MIT，见 NOTICE.md），
// 这里按本仓库的模块边界重写：纯函数，不接管 fetch。

/** 安全水位：网关硬上限 1 MiB，留 12% 余量给 headers 与 JSON 边界差异。 */
export const MAX_BODY_BYTES = 900 * 1024

const MAX_MESSAGE_BYTES = 48 * 1024
const TRUNC_NOTE = "\n…[本条消息过长，已截断（Meoo 网关单请求上限）]…\n"
const IMAGE_OMIT_NOTE = "[图片已省略：Meoo 网关请求体上限]"
const HISTORY_NOTE = "[更早的对话因 Meoo 网关请求体上限被省略]"
const utf8 = new TextEncoder()

const byteLen = (s) => utf8.encode(typeof s === "string" ? s : String(s ?? "")).length

function bytesOf(v) {
  return byteLen(JSON.stringify(v ?? null))
}

/** 一个码点的 UTF-8 字节数（不真正编码，省掉逐字符分配）。 */
const cpBytes = (cp) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4)

/** 按 UTF-8 字节精确切前缀/后缀，不切开码点。 */
function sliceBytes(text, maxBytes, fromEnd = false) {
  const s = typeof text === "string" ? text : String(text ?? "")
  if (maxBytes <= 0 || !s) return ""
  if (byteLen(s) <= maxBytes) return s
  const chars = Array.from(s)
  let bytes = 0
  let n = 0
  if (fromEnd) {
    for (let i = chars.length - 1; i >= 0; i--) {
      const b = cpBytes(chars[i].codePointAt(0) ?? 0)
      if (bytes + b > maxBytes) break
      bytes += b
      n++
    }
    return chars.slice(chars.length - n).join("")
  }
  for (let i = 0; i < chars.length; i++) {
    const b = cpBytes(chars[i].codePointAt(0) ?? 0)
    if (bytes + b > maxBytes) break
    bytes += b
    n++
  }
  return chars.slice(0, n).join("")
}

/** 掐头去尾：保留 60% 头 + 40% 尾，中间放省略标记，结果不超过 limit 字节。 */
function headTailBytes(text, limit) {
  const s = typeof text === "string" ? text : String(text ?? "")
  if (byteLen(s) <= limit) return s
  const room = Math.max(0, limit - byteLen(TRUNC_NOTE))
  if (room <= 0) return sliceBytes(s, limit)
  const head = Math.floor(room * 0.6)
  const tail = room - head
  return sliceBytes(s, head) + TRUNC_NOTE + (tail > 0 ? sliceBytes(s, tail, true) : "")
}

const imagePart = (p) => p && typeof p === "object" && (p.type === "image_url" || p.type === "image")

function stripImages(content) {
  if (!Array.isArray(content)) return content
  const parts = content.filter((p) => !imagePart(p))
  if (parts.length === content.length) return content
  if (!parts.length) return [{ type: "text", text: IMAGE_OMIT_NOTE }]
  return parts
}

function elideContent(content, limit) {
  if (typeof content === "string") return headTailBytes(content, limit)
  if (Array.isArray(content)) {
    return content.map((p) => (p && typeof p === "object" && typeof p.text === "string" ? { ...p, text: headTailBytes(p.text, limit) } : p))
  }
  return content
}

/** 单条消息超 MAX_MESSAGE_BYTES 就掐头去尾，短消息原样返回。 */
function elideMessage(message) {
  const content = message?.content
  if (typeof content === "string") {
    return byteLen(content) > MAX_MESSAGE_BYTES ? { ...message, content: headTailBytes(content, MAX_MESSAGE_BYTES) } : message
  }
  if (Array.isArray(content)) {
    let changed = false
    const parts = content.map((p) => {
      if (p && typeof p === "object" && typeof p.text === "string" && byteLen(p.text) > MAX_MESSAGE_BYTES) {
        changed = true
        return { ...p, text: headTailBytes(p.text, MAX_MESSAGE_BYTES) }
      }
      return p
    })
    return changed ? { ...message, content: parts } : message
  }
  return message
}

const blankContent = (content) => {
  if (typeof content === "string") return ""
  if (Array.isArray(content)) return content.map((p) => (p && typeof p === "object" && typeof p.text === "string" ? { ...p, text: "" } : p))
  return content
}

/**
 * 把一个 OpenAI 聊天请求体压到 limit 字节以内。只动 messages。
 *
 * @param {object} body 已 parse 的请求体
 * @param {number} [limit]
 * @returns {object} 原对象（已达标）或新的精简对象
 */
export function shrinkChatBody(body, limit = MAX_BODY_BYTES) {
  if (!body || typeof body !== "object") return body
  if (!Array.isArray(body.messages) || !body.messages.length) return body
  if (bytesOf(body) <= limit) return body

  const headCount = body.messages[0]?.role === "system" ? 1 : 0
  let messages = body.messages.slice()
  const size = (list) => bytesOf({ ...body, messages: list })

  // 1) 去掉除最后一条以外消息里的图片（历史 base64 图最占地方、也最不必要）
  messages = messages.map((m, i) => (i === messages.length - 1 ? m : { ...m, content: stripImages(m.content) }))
  if (size(messages) <= limit) return { ...body, messages }

  // 2) 单条超长的消息掐头去尾
  messages = messages.map(elideMessage)
  if (size(messages) <= limit) return { ...body, messages }

  // 3) 从最旧一端整条丢，保留开头的 system 与最后一条；带 tool_calls 的 assistant
  //    连同它的 tool 结果一起丢，避免留下没有主人的 tool 消息。
  const withNote = (list) => {
    if (headCount === 0 && list.length && list[0]?.role === "system" && list[0]?.content === HISTORY_NOTE) return list
    return [{ role: "system", content: HISTORY_NOTE }, ...list]
  }
  while (messages.length > headCount + 1 && size(messages) > limit) {
    let drop = headCount
    const dropped = messages[drop]
    // assistant + 紧随其后的 tool 消息成组删除
    if (dropped?.role === "assistant" && Array.isArray(dropped.tool_calls) && dropped.tool_calls.length) {
      const ids = new Set(dropped.tool_calls.map((t) => t?.id).filter(Boolean))
      let next = drop + 1
      while (next < messages.length && messages[next]?.role === "tool" && ids.has(messages[next]?.tool_call_id)) next++
      // 结果一直延伸到末尾：丢掉 assistant 会留下孤儿 tool，本轮停止，交给后面的兜底裁剪。
      if (next >= messages.length) break
      messages = [...messages.slice(0, drop), ...messages.slice(next)]
    } else {
      messages = [...messages.slice(0, drop), ...messages.slice(drop + 1)]
    }
  }
  if (messages.length < body.messages.length) messages = withNote(messages)
  if (size(messages) <= limit) return { ...body, messages }

  // 4) 连最后一条的图片也去掉（保留文字）
  messages = messages.map((m, i) => (i === messages.length - 1 ? { ...m, content: stripImages(m.content) } : m))
  if (size(messages) <= limit) return { ...body, messages }

  // 5) 兜底：按剩余字节预算精确截断所有文本，保证一定落在 limit 以内
  const empty = { ...body, messages: messages.map((m) => ({ ...m, content: blankContent(m.content) })) }
  const textBudget = Math.max(0, limit - bytesOf(empty))
  const nParts = messages.reduce((n, m) => n + (Array.isArray(m.content) ? Math.max(1, m.content.length) : 1), 0)
  const perPartBytes = Math.max(1, Math.floor(textBudget / Math.max(nParts, 1)))
  messages = messages.map((m) => ({ ...m, content: elideContent(m.content, perPartBytes) }))
  return { ...body, messages }
}

/**
 * 请求体字符串版本：超过 limit 才 parse + 精简 + 重新序列化；否则原样返回
 * （保持同一个字符串引用，调用方可用 `===` 判断有没有改动）。
 *
 * @param {string} bodyText
 * @param {number} [limit]
 * @returns {string}
 */
export function shrinkBodyText(bodyText, limit = MAX_BODY_BYTES) {
  if (typeof bodyText !== "string" || byteLen(bodyText) <= limit) return bodyText
  let parsed
  try {
    parsed = JSON.parse(bodyText)
  } catch {
    return bodyText // 坏 JSON 交给上游报错，不在这里替它修
  }
  const shrunk = shrinkChatBody(parsed, limit)
  if (shrunk === parsed) return bodyText
  return JSON.stringify(shrunk)
}

/** 是否模型转发请求（只对这条路径做瘦身）。 */
export function isChatCompletionUrl(url) {
  return typeof url === "string" && url.includes("/chat/completions")
}