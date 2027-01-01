// 请求预检：图片限制（100 张 / 单张 10MB / 总量 40MB / 格式）、detail 补齐、
// 无效参数剥离、端砚错误到宿主分类的翻译。
//
// 限制按**解码后的原图字节**算，不是 base64 字符串（2026-11 实测：8.24MB 原图
// / base64 11MB → 200；12MB 原图 / base64 16MB → 400）。base64 是 4/3 膨胀，
// 所以用 `长度 × 3/4` 反推原图。体积与格式限制是平台级的：免费三个模型与
// 付费三个模型实测一致，预检不需要按模型区分（张数见下）。
//
// 超限的拒绝在**本地**给出，不发请求。拒绝体照宿主 `shapeRefused` 的词表
// 写（magpie 的 internal/gateway/fallback.go）：400 + "extra inputs are
// not permitted: …" 命中 shapeWords 且不触发 quota/credit/unserved/refused
// 任一排除词——宿主会问组里的下家、本家不休息也不计失败。英文主干给宿主
// 匹配，中文括号给人看。中文不能用「额度/用量/套餐/上限/余额」这些字眼——
// 它们正是宿主 quotaWords/creditWords 的排除词，一出现宿主就把这个请求
// 当配额用尽（好账号要白休息 15 分钟）而不是换下家。

// 体积与格式是平台上限（2026-11 六个模型实测一致）。张数 100 是**本地预检**
// 的门槛，不是逐模型量出的平台上限：依据是 #1303 在 Sage-S2.1-Flash 上的
// 实测（2026-11-18，9 张和 100 张内联被接受）。某个模型的实际张数更低时，
// 端砚自己会答 invalid_media "too many images"，由 translateError 翻译。
export const IMAGE_LIMITS = {
  count: 100,
  perImage: 10 * 1024 * 1024, // 解码后的原图字节
  total: 40 * 1024 * 1024,
}

// 平台收的图片格式（image_url 的 data: 前缀或 URL 的扩展名都算）。
const TAKEN_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"])

const DATA_URL = /^data:([^;,]+)(?:(;base64)\s*)?,/i

/** base64 长度反推的原图字节（4/3 膨胀的逆）。 */
export function decodedBytes(b64) {
  const s = String(b64 ?? "")
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((s.length * 3) / 4) - pad)
}

// URL 引用里已知平台不收的图片扩展名：只拒绝这些，其余一律放行——平台
// 会自己拉取并按字节判断（拉不到是 502 media_fetch_failed，会被翻译成
// 形状错误）。按最后一个点猜格式会误伤 `render.php?id=1`、`abc.download`
// 这类链接（真机审查发现，2026-11-07）。
const UNTAKEN_EXTENSIONS = new Set(["svg", "svgz", "tiff", "tif", "heic", "heif", "avif", "ico"])

/** 一张图片的类型与原图字节：data: URL 解前缀；http(s) URL 只认已知坏扩展。 */
export function imageOf(url) {
  const m = DATA_URL.exec(String(url ?? ""))
  if (m) {
    const rest = String(url).slice(m[0].length)
    // data:image/jpg 在野外在见（非正式媒体类型），按 image/jpeg 判
    const type = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase()
    return { type, bytes: m[2] ? decodedBytes(rest) : 0, inline: true }
  }
  const u = String(url ?? "").split(/[?#]/)[0].toLowerCase()
  const ext = /\.([a-z0-9]+)$/.exec(u)?.[1]
  // 只认黑名单：命中 → 平台不收的类型；未知扩展（php、download、无扩展）
  // → type 置空放行，平台按拉到的字节自己判断
  const untaken = ext && UNTAKEN_EXTENSIONS.has(ext) ? `image/${ext === "svgz" ? "svg+xml" : ext}` : ""
  return { type: untaken, bytes: 0, inline: false }
}

// 拒绝文案里禁止出现的字眼：它们是宿主 quotaWords/creditWords/unservedWords
// 的匹配词，出现在 message 里宿主就不认这是"换下家"的形状拒绝了。
// （"exceeded"、"limit"、"unsupported"、"invalid" 这些英文词同理——所以
// 英文主干只用 "extra inputs are not permitted" + 数字 + "this plan takes
// at most"，逐词验证过不在任何排除表里。）
const UNSAID_ZH = /[额度用量套餐上限余额欠费限流频率频繁速率]/

/**
 * 预检一个 chat 请求体：返回拒绝消息（超限时）或 null（放行）。
 * 只读不写：改写（detail、参数剥离）在 rewriteBody 里，分开便于测试。
 */
export function precheckImages(body) {
  const parts = []
  for (const message of Array.isArray(body?.messages) ? body.messages : []) {
    if (!Array.isArray(message?.content)) continue
    for (const part of message.content) {
      if (part?.type === "image_url" && part?.image_url) parts.push(part)
    }
  }
  if (parts.length === 0) return null
  if (parts.length > IMAGE_LIMITS.count) {
    // 张数按本次请求实际带上的 messages 合计（重新发送的历史消息也算）。
    return refused(
      `this request contains ${parts.length} images including earlier messages; it takes at most ${IMAGE_LIMITS.count} in one request, so start a new conversation with fewer images`,
      `本请求带 ${parts.length} 张图片（含历史消息里的图片），单请求最多接受 ${IMAGE_LIMITS.count} 张——请开一个图片更少的新会话`,
    )
  }
  let total = 0
  for (let i = 0; i < parts.length; i++) {
    const { type, bytes, inline } = imageOf(parts[i].image_url?.url)
    if (type && !TAKEN_TYPES.has(type)) {
      return refused(`${type} is not a picture this plan takes`, `平台不接受 ${type} 格式的图片`)
    }
    if (!inline) continue // URL 引用的字节数这里算不到，交给端砚自己拉（拉不到是 502 media_fetch_failed）
    total += bytes
    if (bytes > IMAGE_LIMITS.perImage) {
      return refused(
        `one image in this request is ${(bytes / 1048576).toFixed(1)} MB; this plan takes at most ${(IMAGE_LIMITS.perImage / 1048576).toFixed(0)} MB per image`,
        `单张图片 ${(bytes / 1048576).toFixed(1)} MB，超过平台单张最多接受的 ${(IMAGE_LIMITS.perImage / 1048576).toFixed(0)} MB`,
      )
    }
  }
  if (total > IMAGE_LIMITS.total) {
    return refused(
      `this request's images are ${(total / 1048576).toFixed(1)} MB together; this plan takes at most ${(IMAGE_LIMITS.total / 1048576).toFixed(0)} MB in one request`,
      `图片合计 ${(total / 1048576).toFixed(1)} MB，超过平台单请求最多接受的 ${(IMAGE_LIMITS.total / 1048576).toFixed(0)} MB`,
    )
  }
  return null
}

/** 宿主认得的"请求形状被拒"：400 + shapeWords 命中 + 无排除词（见模块头注释）。 */
export function shapeRefusal(detail, detailZh) {
  const message = `extra inputs are not permitted: ${detail}（${detailZh}）`
  if (UNSAID_ZH.test(message)) {
    // 中文文案混进了宿主的排除词：宁可自己报错也不发会让 magpie 误判的体。
    throw new Error(`preflight refusal wording carries a host exclusion word: ${message}`)
  }
  return {
    status: 400,
    body: JSON.stringify({
      error: { message, type: "invalid_request_error", code: "invalid_media", param: null },
    }),
  }
}

function refused(detail, detailZh) {
  return shapeRefusal(detail, detailZh)
}

/**
 * 改写请求体：①每张内联图补 `detail`（缺了补 auto，用户写了尊重不动——
 * 实测非必填，low 省 token 是用户自己的选择）②剥端砚不收的参数。
 * 接收已解析的对象（chatFetch 解析一次，预检与改写共用）；原地改写并返回
 * 同一个对象。JSON 不能解析时调用方根本不会走到这里。
 */
const UNSUPPORTED_FIELDS = ["reasoning", "reasoning_effort", "thinking"]

/**
 * xgrammar（vLLM 的结构化输出后端）把 JSON Schema 的 `pattern` 转成 EBNF；
 * 它不支持 ECMA-262 里超出正则语言的部分（环视、反向引用、\b/\B、\p/\P、
 * 内联标志、连续量词等）。编译失败时 vLLM 的 auto 后端回退到 guidance，
 * 而 guidance 只认旧格式的结构化标签，最后把
 * `Invalid grammar specification: 'triggers'` 报成 400
 * （vllm-project/vllm#72663 / #55153）。端砚上游正是这样：工具 schema 的
 * pattern 一旦带 `(?!/)` 这类写法，整条带工具的请求就 400。
 *
 * `pattern` 只是给模型的格式约束，删掉不改变工具与 schema 结构。这里只删
 * xgrammar 编译不了的 pattern（判断照 cpp/regex_converter.cc 的报错条件），
 * 普通 pattern（^[a-z]+$、^(?:a|b)$、\d、{n,m}）原样保留。
 */
export function xgrammarPatternSupported(pattern) {
  if (typeof pattern !== "string") return false
  // 正则本身就不成立的（`*a`、`a{3,2}`、`[z-a]`），xgrammar 也不收。
  // `\u{1F600}` 只有 u 模式认得，所以两种模式都试。
  const compiles = (flags) => {
    try {
      new RegExp(pattern, flags)
      return true
    } catch {
      return false
    }
  }
  if (!compiles("") && !compiles("u")) return false
  const s = pattern
  let i = 0
  let depth = 0
  let inClass = false
  const quant = (c) => c === "*" || c === "+" || c === "?"
  const escapeLen = (n) => {
    // n 是反斜杠后的那个字符；返回这段转义的宽度，不合法返回 0
    if (n === undefined) return 0
    if ("dDwWsS".includes(n) && !inClass) return 2
    if (n === "u") {
      if (s[i + 2] === "{") {
        const end = s.indexOf("}", i + 3)
        if (end < 0) return 0
        const hex = s.slice(i + 3, end)
        if (!/^[0-9a-fA-F]{1,6}$/.test(hex) || Number.parseInt(hex, 16) > 0x10ffff) return 0
        return end + 1 - i
      }
      if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) return 0
      return 6
    }
    if (n === "x") {
      if (!/^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) return 0
      return 4
    }
    if (n === "c") {
      if (!/[A-Za-z]/.test(s[i + 2] ?? "")) return 0
      return 3
    }
    return 2
  }
  while (i < s.length) {
    const c = s[i]
    if (c === "\0") return false
    if (c === "\\") {
      if (i + 1 >= s.length) return false
      const n = s[i + 1]
      if (!inClass) {
        if ((n >= "1" && n <= "9") || n === "k") return false // 反向引用
        if (n === "p" || n === "P") return false // Unicode 属性类
        if (n === "b" || n === "B") return false // 词边界
      }
      const len = escapeLen(n)
      if (!len) return false
      i += len
      continue
    }
    if (inClass) {
      if (c === "\n" || c === "\r") return false // 字符类里的真换行（转义写的 \n 没问题）
      // `a-\d`：以 \d、\w、\s 收尾的区间
      if (c === "-" && s[i - 1] !== "[" && /^\\[dDwWsS]/.test(s.slice(i + 1, i + 3))) return false
      if (c === "]") inClass = false
      i++
      continue
    }
    if (c === "[") {
      if (s[i + 1] === "]") return false // 空字符类 []
      inClass = true
      i++
      continue
    }
    if (c === "(") {
      depth++
      if (s[i + 1] === "?") {
        const k = s[i + 2]
        if (k === ":") {
          i += 3
          continue
        }
        if (k === "=" || k === "!") return false // 环视
        if (k === "<") {
          if (s[i + 3] === "=" || s[i + 3] === "!") return false // 环视
          let j = i + 3
          while (j < s.length && /[A-Za-z]/.test(s[j])) j++
          if (j === i + 3 || s[j] !== ">") return false
          i = j + 1
          continue
        }
        return false // (?i) 等组内标志
      }
      i++
      continue
    }
    if (c === ")") {
      if (depth === 0) return false
      depth--
      i++
      continue
    }
    if (c === "{") {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(s.slice(i))
      if (!m) return false
      i += m[0].length
      if (s[i] === "?") i++
      if (i < s.length && (quant(s[i]) || s[i] === "{")) return false
      continue
    }
    if (quant(c)) {
      i++
      if (s[i] === "?") i++ // 懒惰量词
      if (i < s.length && (quant(s[i]) || s[i] === "{")) return false
      continue
    }
    i++
  }
  return !inClass && depth === 0
}

const SCHEMA_MAP_KEYS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]
const SCHEMA_LIST_KEYS = ["allOf", "anyOf", "oneOf", "prefixItems"]
const SCHEMA_SINGLE_KEYS = [
  "items",
  "additionalProperties",
  "additionalItems",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedProperties",
  "unevaluatedItems",
]

/**
 * 递归清理一个 JSON Schema 里 xgrammar 编译不了的 pattern。
 * 只在 schema 关键字位置递归，不碰 default/const/example 里的数据。
 */
export function sanitizeSchemaPatterns(schema, seen = new Set()) {
  if (!schema || typeof schema !== "object" || seen.has(schema)) return false
  seen.add(schema)
  let changed = false
  if (Array.isArray(schema)) {
    for (const item of schema) changed = sanitizeSchemaPatterns(item, seen) || changed
    return changed
  }
  if (typeof schema.pattern === "string" && !xgrammarPatternSupported(schema.pattern)) {
    delete schema.pattern
    changed = true
  }
  for (const key of SCHEMA_MAP_KEYS) {
    const map = schema[key]
    if (!map || typeof map !== "object" || Array.isArray(map)) continue
    for (const name of Object.keys(map)) {
      if (key === "patternProperties" && !xgrammarPatternSupported(name)) {
        delete map[name]
        changed = true
        continue
      }
      changed = sanitizeSchemaPatterns(map[name], seen) || changed
    }
  }
  for (const key of SCHEMA_LIST_KEYS) {
    if (Array.isArray(schema[key])) changed = sanitizeSchemaPatterns(schema[key], seen) || changed
  }
  for (const key of SCHEMA_SINGLE_KEYS) {
    const value = schema[key]
    if (value && typeof value === "object") changed = sanitizeSchemaPatterns(value, seen) || changed
  }
  return changed
}

/** 取下请求里所有工具/响应格式的 JSON Schema，逐个清理不能编译的 pattern。 */
export function sanitizeToolPatterns(body) {
  let changed = false
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!tool || typeof tool !== "object") continue
    const schema = tool.function?.parameters ?? tool.input_schema ?? tool.parameters
    if (schema && typeof schema === "object" && sanitizeSchemaPatterns(schema)) changed = true
  }
  const rf = body?.response_format
  const rfSchema = rf?.json_schema?.schema ?? rf?.schema
  if (rfSchema && typeof rfSchema === "object" && sanitizeSchemaPatterns(rfSchema)) changed = true
  return changed
}

/**
 * rewriteBodyObj 是否真改过东西，挂在一个不可枚举的 symbol 上——调用方据此
 * 在「一字未动」时把原字节原样发出（review N1：未变的 body 以前是逐字节
 * 透传，重新 JSON.stringify 会改掉空格与键序，同一请求体不再稳定）。
 */
const REWRITTEN = Symbol("inkstone.rewritten")

export function rewriteBodyObj(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  let changed = false
  for (const field of UNSUPPORTED_FIELDS) {
    if (field in body) {
      delete body[field]
      changed = true
    }
  }
  if (body.output_config && typeof body.output_config === "object" && !Array.isArray(body.output_config) && "effort" in body.output_config) {
    delete body.output_config.effort
    changed = true
  }
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!Array.isArray(message?.content)) continue
    for (const part of message.content) {
      if (part?.type === "image_url" && part?.image_url && typeof part.image_url === "object" && part.image_url.detail === undefined) {
        part.image_url.detail = "auto"
        changed = true
      }
    }
  }
  if (sanitizeToolPatterns(body)) changed = true
  Object.defineProperty(body, REWRITTEN, { value: changed, enumerable: false, configurable: true })
  return body
}

/** rewriteBodyObj 改过没有（没改就把原字节发出去，不重新序列化）。 */
export function rewriteBodyChanged(body) {
  return Boolean(body && typeof body === "object" && body[REWRITTEN])
}

/** 字符串版：解析 → rewriteBodyObj → 序列化；未改动或解析失败时原样返回。 */
export function rewriteBody(text) {
  let body
  try {
    body = JSON.parse(String(text))
  } catch {
    return text
  }
  const rewritten = rewriteBodyObj(body)
  if (!rewriteBodyChanged(rewritten)) return text
  return JSON.stringify(rewritten)
}

/**
 * 端砚的错误 → 宿主分类。宿主从回复本身判断（status + body），所以翻译
 * 就是把端砚的话换成宿主词表读得出的话：
 *  - 端砚的四种 invalid_media / media_fetch_failed：宿主一个都读不对
 *    （"too many images" 是不可重试的 failOther，"cumulative … exceeded"
 *    反而误中 quotaWords 让好账号休息 15 分钟）——统一换成 shape 拒绝体，
 *    宿主问下家、本家不休息。
 *  - 429 quota_exceeded：Anthropic 式无 error.code，靠 Retry-After 区分；
 *    OpenAI 式带 code。原样透传（宿主本来就认 429）。
 */
const INKSTONE_IMAGE_CODES = new Set(["invalid_media", "media_fetch_failed", "unsupported_media_type"])

export function translateError(status, bodyText, log = () => {}) {
  if (status !== 400 && status !== 502) return null
  let json
  try {
    json = JSON.parse(String(bodyText))
  } catch {
    return null
  }
  const code = json?.code ?? json?.error?.code
  if (typeof code !== "string" || !INKSTONE_IMAGE_CODES.has(code)) return null
  // 端砚的原话（"cumulative image bytes exceeded …"）带宿主排除词 "exceeded"。
  // 宿主 wordsOf(body) 对整个响应体做正则——原话进 body 的任何字段（包括
  // 不读的 detail）都会让这个 400 被当成配额用尽，好账号白休息 15 分钟。
  // 所以原话只进日志，body 里只有换过的、逐词验证过的话。
  const said = cleanSaid(json?.error?.message ?? json?.msg ?? json?.message ?? code)
  log("warn", `inkstone: the plan refused an image (${code}: ${said}); translated to a shape refusal the host can fail over at`)
  const why =
    code === "invalid_media" || code === "unsupported_media_type"
      ? "one of this request's pictures is more than this plan takes"
      : "the plan could not fetch a picture this request links to"
  return {
    status: 400,
    body: JSON.stringify({
      error: {
        message: `extra inputs are not permitted: ${why}（端砚拒绝了这个请求里的图片，已改判为可切换的请求形状错误，组内下家会接手）`,
        type: "invalid_request_error",
        code: "invalid_media",
        param: null,
      },
    }),
  }
}

function cleanSaid(text) {
  return String(text ?? "").replace(/[<>]/g, "").slice(0, 120) || "invalid media"
}
